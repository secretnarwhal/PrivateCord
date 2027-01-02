/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Connects the protocol to a chat app: loads what was missed, saves, posts and asks for what is missing

import { fromBase64, getTime, toBase64, toHex, toSnowflake } from "./bytes";
import { Random } from "./crypto";
import { createDevicesMessage, Entry, EntryKind, MAX_ENTRIES, openDevicesMessage, Transfer } from "./devices";
import { accept, confirmByUse, createState, decline, DmEvent, DmState, findKey, getEntries, getOutbox, getRequests, getSendKey, handle, handleDeleted, handleDeviceKeys, Offer, restoreBackup, rotate, ROTATE_AFTER_MESSAGES, ROTATE_AFTER_MS, shareKeys, shouldRotate, start, verify } from "./dm";
import { createGroupKey, getGroupSendKey, GroupSession, GroupState, handleGroupKey, MAX_MEMBERS, openGroupKey, readGroupKey, shareGroupKey } from "./group";
import { Chat, NO_KEY_ID } from "./handshake";
import { createRequest, decryptText, encryptText, isHidden, MessageKey, parse, readFileHeader, readRequest, readText, startFile, toText, Type, Wanted } from "./messages";

/** Messages can arrive in another order than that of their ids */
const SETTLE_MS = 1000;
const REQUEST_DELAY_MS = 10_000;
const REQUEST_INTERVAL_MS = 60_000;
const SHARE_DELAY_MS = 3000;
const MAX_REQUESTS = 3;
const MAX_POSTED = 10;
const MAX_TRACKED = 50;
const MAX_NONCES = 1000;
const PAGE = 100;
const RETRY_MS = 15_000;
const MAX_RETRIES = 8;
/** How often something is posted without ever being in the chat after that */
const MAX_UNSEEN_POSTS = 3;
/** Old keys in QR codes. More would take too long to scan */
const MAX_QR_KEYS = 400;
/** A linked device that has no key yet finds one in the messages of this time, because keys are replaced every week */
const CATCH_UP_MS = ROTATE_AFTER_MS + 24 * 60 * 60 * 1000;
export const WRONG_TIME_MS = 10 * 60 * 1000;

export interface RawMessage {
    id: string;
    senderId: string;
    text: string;
}

export interface Channel {
    isGroup: boolean;
    /** Without the user */
    userIds: string[];
    lastMessageId?: string;
}

export interface Platform {
    random: Random;
    now(): number;
    wait(ms: number): Promise<unknown>;
    save(name: string, value: ChatRecord | Account): Promise<unknown>;
    post(channelId: string, text: string): Promise<unknown>;
    /** The oldest messages after an id, or the newest ones without one */
    fetch(channelId: string, after: string | undefined, limit: number): Promise<RawMessage[]>;
    exists(channelId: string, messageId: string): Promise<boolean>;
    /** Returns undefined for everything that isn't a DM or group DM */
    getChannel(channelId: string): Channel | undefined;
    getDm(userId: string): string | undefined;
    /** Whether the user has to agree before a first secure chat with this person */
    mustAsk(channelId: string, partnerId: string): boolean;
    /** For plugins that also have passwords */
    getPasswordKey?(channelId: string, partnerId: string): Promise<Uint8Array | undefined>;
    onEvent(channelId: string, event: EngineEvent): void;
    onError(error: unknown): void;
}

export type EngineEvent = DmEvent
    | "failed"
    /** From now on nothing may be sent unencrypted here. Encryption that was off before has to be on again */
    | "secured"
    /** Somebody else encrypted this group */
    | "group-secured";

export interface Account {
    linkKey?: Uint8Array;
}

export interface GroupKey extends MessageKey {
    /** When it was replaced, 0 for the current one */
    until: number;
}

export interface GroupChat {
    state?: GroupState;
    keys: GroupKey[];
    /** Made here, but not in the chat yet */
    made: GroupSession[];
    isSecure: boolean;
    /** Somebody who shouldn't have the current key could have it */
    isStale: boolean;
    since: number;
    messages: number;
}

export interface ChatRecord {
    dm?: DmState;
    group?: GroupChat;
    /** Everything up to this message was handled */
    cursor?: string;
    /** Own messages that the partner needs, by id */
    posted: Record<string, string>;
    requests: Record<string, { since: string; count: number; time: number; }>;
    /** The last message of somebody else */
    active?: string;
    hasPlugin?: boolean;
    /** Keys that an unlinked device has */
    unsafe?: string[];
    /** When this device learned that the chat is encrypted */
    secureSince?: number;
    /** Somebody wrote with this key, and it isn't known yet whether this device just missed it */
    unknownKeyId?: string;
}

interface Runtime {
    queue: Promise<unknown>;
    isSynced: boolean;
    isScheduled: boolean;
    isSyncing: boolean;
    isChecking: boolean;
    /** How often loading or posting failed since it last worked */
    failures: number;
    /** When each was posted, undefined until then. They are removed once they are in the chat */
    inFlight: Map<string, number | undefined>;
    /** How often each was posted since it was last in the chat */
    posts: Map<string, number>;
    lastSeen?: string;
}

export type SendKey = MessageKey | "blocked" | "no-members" | undefined;

export type ReadResult =
    | { kind: "text"; text: string; time: number; epoch: number; keyId: string; isOutdated: boolean; isWrongTime: boolean; isCopy: boolean; }
    | { kind: "missing" | "invalid" | "newer" | "hidden"; };

export const ACCOUNT = "account";

const isAfter = (a: string, b: string | undefined) => b === undefined || BigInt(a) > BigInt(b);
const lastOf = <T>(record: Record<string, T>, count: number) => Object.fromEntries(Object.entries(record).slice(-count));
const createGroup = (): GroupChat => ({ keys: [], made: [], isSecure: false, isStale: false, since: 0, messages: 0 });

export function createEngine(platform: Platform, userId: string, account: Account, saved: Record<string, ChatRecord>) {
    const { random, now } = platform;
    const records: Record<string, ChatRecord> = { ...saved };
    const runtimes = new Map<string, Runtime>();
    const listeners = new Set<() => void>();
    const nonces = new Map<string, string>();
    let { linkKey } = account;
    let isStopped = false;

    const getRuntime = (channelId: string): Runtime => {
        let runtime = runtimes.get(channelId);
        if (!runtime) runtimes.set(channelId, runtime = { queue: Promise.resolve(), isSynced: false, isScheduled: false, isSyncing: false, isChecking: false, failures: 0, posts: new Map(), inFlight: new Map() });
        return runtime;
    };
    const getRecord = (channelId: string): ChatRecord => records[channelId] ?? { posted: {}, requests: {} };
    const getState = (channelId: string) => getRecord(channelId).dm ?? createState();

    const setRecord = (channelId: string, changes: Partial<ChatRecord>) => {
        records[channelId] = { ...getRecord(channelId), ...changes };
        listeners.forEach(listener => listener());
    };
    // Another engine can have the same keys after this one was stopped
    const save = (channelId: string): Promise<unknown> => {
        if (isStopped) return Promise.reject(new Error("Stopped"));
        if (isSecure(channelId) && !getRecord(channelId).secureSince) {
            setRecord(channelId, { secureSince: now() });
            platform.onEvent(channelId, "secured");
        }
        return platform.save(channelId, getRecord(channelId));
    };

    const isSecure = (channelId: string) => {
        const { dm, group } = getRecord(channelId);
        return dm?.isSecure || group?.isSecure || false;
    };

    /** Runs one after the other for each chat */
    const enqueue = <T>(channelId: string, task: () => T | Promise<T>): Promise<T> => {
        const runtime = getRuntime(channelId);
        const result = runtime.queue.then(task);
        runtime.queue = result.catch(() => { });
        return result;
    };
    const inBackground = (promise: Promise<unknown>) => { promise.catch(error => { if (!isStopped) platform.onError(error); }); };

    const getChat = (channelId: string, partnerId: string): Promise<Chat> =>
        (platform.getPasswordKey?.(channelId, partnerId) ?? Promise.resolve(undefined)).then(passwordKey =>
            ({ channelId, userId, partnerId, linkKey, passwordKey, mustAsk: platform.mustAsk(channelId, partnerId) }));

    const getGroupsWith = (partnerId: string) => Object.keys(records).filter(id => records[id].group && platform.getChannel(id)?.userIds.includes(partnerId));

    const onEvents = (channelId: string, partnerId: string, hadKey: boolean, events: DmEvent[]) => {
        events.forEach(event => platform.onEvent(channelId, event));
        const { unsafe, dm } = getRecord(channelId);
        const isSafeAgain = unsafe !== undefined && dm?.session !== undefined && !unsafe.includes(dm.session.keyId);
        if (isSafeAgain) setRecord(channelId, { unsafe: undefined });
        if (!events.includes("established") && !isSafeAgain) return;
        for (const id of getGroupsWith(partnerId)) {
            // Somebody else may have had the key before
            if (hadKey) setRecord(id, { group: { ...records[id].group!, isStale: true } });
            scheduleSync(id);
        }
    };

    // Groups

    const findDmKey = (time: number) => (partnerId: string, keyId: string) => {
        const channelId = platform.getDm(partnerId);
        const state = channelId && records[channelId]?.dm;
        const found = state && findKey(state, keyId, time);
        if (!found) return;
        const current = getSendKey(state);
        return { key: found.key, isCurrent: typeof current === "object" && current.keyId === keyId };
    };

    const addGroupKeys = (group: GroupChat, ...keys: GroupKey[]): GroupChat => {
        const missing = keys.filter(({ keyId }, i) => !group.keys.some(key => key.keyId === keyId) && keys.findIndex(key => key.keyId === keyId) === i);
        return { ...group, keys: [...group.keys, ...missing], isSecure: true };
    };

    const handleGroupMessage = (channelId: string, { id, senderId, text }: RawMessage, userIds: string[]): void => {
        const message = parse(text);
        if (!message) return;
        const { type, bytes } = message;
        let group = getRecord(channelId).group ?? createGroup();

        if (type === Type.GroupKey || type === Type.GroupShare) {
            const isShare = type === Type.GroupShare;
            const key = readGroupKey(bytes, type, channelId, senderId);
            const session = group.made.find(({ keyId }) => keyId === key.keyId) ?? openGroupKey(key, userId, findDmKey(getTime(id)));
            const state = handleGroupKey(group.state, key, session, isShare, userIds);
            if (state?.keyId !== group.state?.keyId) {
                group = {
                    ...group,
                    keys: group.keys.map(it => it.until ? it : { ...it, until: getTime(id) }),
                    since: now(),
                    messages: 0,
                    isStale: false
                };
            }
            // Somebody encrypts this group, even if there is no copy for this device
            group = { ...group, state, isSecure: group.isSecure || state !== undefined, made: group.made.filter(({ keyId }) => keyId !== key.keyId) };
            if (session && userIds.includes(senderId)) {
                const { epoch, keyId, secret } = session;
                group = addGroupKeys(group, { epoch, keyId, secret, until: state?.keyId === keyId ? 0 : getTime(id) });
            }
            setRecord(channelId, { group });
        } else if (type === Type.Devices && senderId === userId && linkKey) {
            const entries = openDevicesMessage(bytes, linkKey, userId, channelId);
            setRecord(channelId, { group: addGroupKeys(group, ...entries.map(toGroupKey)) });
        } else if (type === Type.Request && senderId !== userId) {
            const { wanted, id: wantedId } = readRequest(bytes);
            if (wanted === Wanted.GroupKey) inBackground(shareLater(channelId, senderId, toHex(wantedId), id));
        }
    };

    const toGroupKey = ({ epoch, keyId, secret, until }: Entry): GroupKey => ({ epoch, keyId, secret, until });

    const getDmKeys = (userIds: string[]) => {
        const dmKeys: Record<string, MessageKey> = {};
        for (const id of userIds) {
            const channelId = platform.getDm(id);
            const key = channelId && getSendKey(getState(channelId));
            if (typeof key === "object") dmKeys[id] = key;
        }
        return dmKeys;
    };

    /** Members wait for each other, so that only one answers */
    const shareLater = (channelId: string, recipientId: string, keyId: string, requestId: string) => {
        const session = getRecord(channelId).group?.state?.session;
        if (session?.keyId !== keyId || !session.memberIds.includes(recipientId) || now() - getTime(requestId) > REQUEST_INTERVAL_MS) return Promise.resolve();
        const name = `share ${keyId} ${recipientId}`;
        return platform.wait(session.memberIds.indexOf(userId) * SHARE_DELAY_MS).then(() => syncDm(recipientId)).then(() => enqueue(channelId, () => syncNow(channelId).then(() => {
            const { group, requests } = getRecord(channelId);
            const current = group?.state?.session;
            const { [recipientId]: key } = getDmKeys([recipientId]);
            const count = requests[name]?.count ?? 0;
            if (!current || current.keyId !== keyId || current.readerIds.includes(recipientId) && count > 0 || !key || count >= MAX_REQUESTS) return;
            if (!platform.getChannel(channelId)?.userIds.includes(recipientId)) return;
            setRecord(channelId, { requests: lastOf({ ...requests, [name]: { since: requestId, count: count + 1, time: now() } }, MAX_TRACKED) });
            return save(channelId).then(() => post(channelId, shareGroupKey(channelId, userId, current, { [recipientId]: key })));
        })));
    };

    const syncDm = (partnerId: string): Promise<unknown> => {
        const channelId = platform.getDm(partnerId);
        if (!channelId || !records[channelId]?.dm || getRuntime(channelId).isSynced) return Promise.resolve();
        return enqueue(channelId, () => syncNow(channelId));
    };

    // Reading the chat

    const handleDmMessage = (channelId: string, chat: Chat, message: RawMessage) => {
        const { id, senderId, text } = message;
        const parsed = parse(text);
        if (!parsed) return;
        const state = getState(channelId);
        const isOwn = senderId === userId;
        if (!isOwn && senderId !== chat.partnerId) return;
        if (!isOwn) setRecord(channelId, { hasPlugin: true });

        if (parsed.type === Type.Text) {
            if (isOwn) return;
            const { keyId } = readText(parsed.bytes);
            const found = findKey(state, keyId, getTime(id));
            if (!found) return;
            decryptText(parsed.bytes, found.key, { channelId, senderId }, id);
            const result = confirmByUse(state, chat, keyId, id, now(), random);
            if (result.state === state) return;
            setRecord(channelId, { dm: result.state });
            onEvents(channelId, chat.partnerId, state.session !== undefined, result.events);
            return;
        }
        if (parsed.type < 0x10) return;

        const { state: dm, events } = handle(state, chat, message, now(), random);
        const { posted } = getRecord(channelId);
        const isNeeded = isOwn && (parsed.type === Type.Init || parsed.type === Type.Reply);
        setRecord(channelId, { dm, posted: isNeeded ? lastOf({ ...posted, [id]: toBase64(parsed.bytes) }, MAX_POSTED) : posted });
        onEvents(channelId, chat.partnerId, state.session !== undefined, events);
    };

    const fetchAll = (channelId: string, after: string | undefined, found: RawMessage[] = []): Promise<RawMessage[]> =>
        platform.fetch(channelId, after, PAGE).then(page => {
            const sorted = page.filter(({ id }) => isAfter(id, after)).sort((a, b) => isAfter(a.id, b.id) ? 1 : -1);
            const all = [...found, ...sorted];
            return after === undefined || page.length < PAGE || !sorted.length ? all : fetchAll(channelId, sorted.at(-1)!.id, all);
        });

    /** Only call this inside of enqueue */
    const syncNow = (channelId: string): Promise<unknown> => {
        const channel = platform.getChannel(channelId);
        if (isStopped) return Promise.reject(new Error("Stopped"));
        if (!channel) return Promise.resolve();
        const runtime = getRuntime(channelId);
        runtime.isScheduled = false;
        runtime.isSyncing = true;
        // Until this worked, the cursor may not move past what is loaded here
        runtime.isSynced = false;
        const wasSecure = isSecure(channelId);
        const startedAt = now();

        return fetchAll(channelId, getRecord(channelId).cursor).then(messages => {
            // Group keys are locked with the keys of 1:1 chats, so those have to be up to date
            const senders = channel.isGroup ? Array.from(new Set(messages.filter(({ text }) => isHidden(text)).map(({ senderId }) => senderId))) : [];
            return Promise.all(senders.map(syncDm)).then(() => channel.isGroup ? undefined : getChat(channelId, channel.userIds[0])).then(chat => {
                if (isStopped) throw new Error("Stopped");
                for (const message of messages) {
                    const plain = toPlain(message.text);
                    runtime.inFlight.delete(plain);
                    runtime.posts.delete(plain);
                    try {
                        if (chat) handleDmMessage(channelId, chat, message);
                        else handleGroupMessage(channelId, message, [...channel.userIds, userId]);
                    } catch {
                        // Invalid messages change nothing
                    }
                    setRecord(channelId, { cursor: message.id, ...(message.senderId === userId ? {} : { active: message.id }) });
                }
                // Those that should be there by now were deleted
                runtime.inFlight.forEach((time, text) => { if (time !== undefined && startedAt - time >= SETTLE_MS) runtime.inFlight.delete(text); });
                settleUnknownKey(channelId);
                runtime.isSynced = true;
                const { dm, group } = getRecord(channelId);
                if (!dm && !group) {
                    // Nothing happened here yet, so there is nothing to remember
                    delete records[channelId];
                    return;
                }
                if (group?.isSecure && !wasSecure) platform.onEvent(channelId, "group-secured");
                return save(channelId).then(() => flush(channelId)).then(() => ask(channelId));
            });
        }).then(result => {
            runtime.isSyncing = false;
            return result;
        }, error => {
            runtime.isSyncing = false;
            // Something important could be in what wasn't loaded
            runtime.isSynced = false;
            retryLater(channelId);
            throw error;
        });
    };

    /** If the key wasn't in the chat either, only another device of the user can have it */
    const settleUnknownKey = (channelId: string) => {
        const { unknownKeyId, dm, group } = getRecord(channelId);
        if (!unknownKeyId) return;
        setRecord(channelId, { unknownKeyId: undefined });
        if (isSecure(channelId) || getKey(channelId, unknownKeyId, now())) return;
        setRecord(channelId, platform.getChannel(channelId)?.isGroup
            ? { group: { ...group ?? createGroup(), isSecure: true } }
            : { dm: { ...dm ?? createState(), isSecure: true } });
    };

    const retryLater = (channelId: string) => {
        const runtime = getRuntime(channelId);
        if (runtime.failures < MAX_RETRIES) scheduleSync(channelId, RETRY_MS * 2 ** Math.min(runtime.failures++, 5));
    };

    const sync = (channelId: string) => {
        // Messages that are sent in the meantime have to wait for this
        if (!isStopped) getRuntime(channelId).isScheduled = true;
        return enqueue(channelId, () => syncNow(channelId));
    };

    const scheduleSync = (channelId: string, delay = SETTLE_MS) => {
        const runtime = getRuntime(channelId);
        if (runtime.isScheduled || isStopped) return;
        runtime.isScheduled = true;
        inBackground(platform.wait(delay).then(() => runtime.isScheduled ? sync(channelId) : undefined));
    };

    // Posting

    const toPlain = (text: string) => {
        const message = parse(text);
        return message ? toBase64(message.bytes) : text;
    };

    /** The state has to be saved before this */
    const post = (channelId: string, text: string): Promise<unknown> => {
        const { inFlight, posts } = getRuntime(channelId);
        const count = posts.get(text) ?? 0;
        if (isStopped || inFlight.has(text) || count >= MAX_UNSEEN_POSTS) return Promise.resolve();
        inFlight.set(text, undefined);
        return platform.post(channelId, text).then(() => {
            inFlight.set(text, now());
            posts.set(text, count + 1);
            scheduleSync(channelId);
        }, error => {
            inFlight.delete(text);
            throw error;
        });
    };

    const flush = (channelId: string): Promise<unknown> => {
        const { dm, unsafe } = getRecord(channelId);
        const runtime = getRuntime(channelId);
        if (!dm) {
            runtime.failures = 0;
            return Promise.resolve();
        }
        if (unsafe && dm.session && unsafe.includes(dm.session.keyId) && !dm.pending && !dm.ready && !dm.offer && !dm.approval) return rotateNow(channelId);
        return getOutbox(dm).reduce<Promise<unknown>>((done, bytes) => done.then(() => post(channelId, toText(bytes))), Promise.resolve()).then(() => { runtime.failures = 0; }, error => {
            platform.onError(error);
            if (!runtime.failures) platform.onEvent(channelId, "failed");
            retryLater(channelId);
        });
    };

    const changeDm = (channelId: string, change: (state: DmState, chat: Chat) => DmState) => {
        const channel = platform.getChannel(channelId);
        if (!channel || channel.isGroup) return Promise.reject(new Error("Not a DM"));
        return getChat(channelId, channel.userIds[0]).then(chat => {
            const before = getState(channelId);
            const dm = change(before, chat);
            if (dm === before) return;
            setRecord(channelId, { dm });
            if (dm.session !== before.session) onEvents(channelId, chat.partnerId, before.session !== undefined, ["established"]);
            return save(channelId).then(() => flush(channelId));
        });
    };

    const rotateNow = (channelId: string) => changeDm(channelId, (state, chat) => rotate(state, chat, random));
    /** The chat has to be up to date before the user's decision counts */
    const decide = (channelId: string, change: (state: DmState, chat: Chat) => DmState) =>
        enqueue(channelId, () => syncNow(channelId).then(() => changeDm(channelId, change)));

    // Asking for what is missing

    const getMissing = (channelId: string): string[] => {
        const { dm, group } = getRecord(channelId);
        if (dm) return getRequests(dm);
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        const { state } = group ?? {};
        const isMissing = state && state.keyId && !state.session?.canSend && state.memberIds.includes(userId) && Object.keys(getDmKeys(userIds)).length > 0;
        return isMissing ? [createRequest(Wanted.GroupKey, new Uint8Array(state.keyId.match(/../g)!.map(byte => parseInt(byte, 16))))] : [];
    };

    /** Somebody who was active after something was posted should have answered it */
    const getDue = (channelId: string) => {
        const { requests, active, hasPlugin, dm } = getRecord(channelId);
        return getMissing(channelId).filter(text => {
            const request = requests[text];
            const isForPartner = dm !== undefined && readRequest(fromBase64(text)).wanted !== Wanted.DeviceKey;
            if (!request || request.count >= MAX_REQUESTS || now() - request.time < REQUEST_INTERVAL_MS) return false;
            return !isForPartner || hasPlugin && active !== undefined && isAfter(active, request.since);
        });
    };

    const ask = (channelId: string): Promise<unknown> | undefined => {
        const { requests, cursor } = getRecord(channelId);
        const missing = getMissing(channelId);
        const added = missing.filter(text => !requests[text]);
        if (added.length) {
            setRecord(channelId, { requests: lastOf({ ...requests, ...Object.fromEntries(added.map(text => [text, { since: cursor ?? "0", count: 0, time: 0 }])) }, MAX_TRACKED) });
        }
        const runtime = getRuntime(channelId);
        if (getDue(channelId).length && !runtime.isChecking) {
            runtime.isChecking = true;
            inBackground(platform.wait(REQUEST_DELAY_MS).then(() => enqueue(channelId, () => {
                return syncNow(channelId).then(() => askNow(channelId));
            })).then(() => { runtime.isChecking = false; }, error => {
                runtime.isChecking = false;
                throw error;
            }));
        }
        return added.length ? save(channelId) : undefined;
    };

    const askNow = (channelId: string) => {
        const due = getDue(channelId);
        if (!due.length || isStopped) return;
        // If the partner never got it, it has to be posted again instead
        const ids = Object.keys(getRecord(channelId).posted);
        return Promise.all(ids.map(id => platform.exists(channelId, id))).then(exist => {
            const deleted = ids.filter((_, i) => !exist[i]);
            if (deleted.length) return repost(channelId, deleted);
            const { requests } = getRecord(channelId);
            setRecord(channelId, { requests: { ...requests, ...Object.fromEntries(due.map(text => [text, { ...requests[text], count: requests[text].count + 1, time: now() }])) } });
            return save(channelId).then(() => due.reduce<Promise<unknown>>((done, text) => done.then(() => post(channelId, text)), Promise.resolve()));
        });
    };

    const repost = (channelId: string, ids: string[]) => {
        const { posted, dm } = getRecord(channelId);
        const kept = Object.fromEntries(Object.entries(posted).filter(([id]) => !ids.includes(id)));
        setRecord(channelId, { posted: kept, dm: dm && ids.reduce((state, id) => handleDeleted(state, posted[id]), dm) });
        return save(channelId).then(() => flush(channelId));
    };

    // Sending

    const count = (channelId: string) => {
        const { dm, group } = getRecord(channelId);
        if (dm) setRecord(channelId, { dm: { ...dm, messages: dm.messages + 1 } });
        else if (group) setRecord(channelId, { group: { ...group, messages: group.messages + 1 } });
    };

    const countOwn = (channelId: string) => {
        count(channelId);
        inBackground(enqueue(channelId, () => save(channelId)));
    };

    const getDmSendKey = (channelId: string): SendKey => {
        const { dm } = getRecord(channelId);
        return dm && getSendKey(dm);
    };

    const getReadyGroupKey = (channelId: string, userIds: string[]) => {
        const group = getRecord(channelId).group!;
        const isDue = now() - group.since >= ROTATE_AFTER_MS || group.messages >= ROTATE_AFTER_MESSAGES;
        return group.isStale || isDue ? undefined : getGroupSendKey(group.state, [...userIds, userId]);
    };

    const prepareGroup = (channelId: string, attempts = 3): Promise<SendKey> => {
        const { userIds } = platform.getChannel(channelId)!;
        const ready = getReadyGroupKey(channelId, userIds);
        if (ready) return Promise.resolve(ready);
        if (!attempts) return Promise.reject(new Error("The new group key isn't in the chat"));
        if (userIds.length >= MAX_MEMBERS) return Promise.reject(new Error("Too many members"));

        return Promise.all(userIds.map(syncDm)).then(() => {
            const dmKeys = getDmKeys(userIds);
            const members = Object.keys(dmKeys);
            if (!members.length) return "no-members";
            members.map(id => platform.getDm(id)!).forEach(dm => {
                count(dm);
                inBackground(enqueue(dm, () => shouldRotate(getState(dm), now()) ? rotateNow(dm) : save(dm)));
            });

            const group = getRecord(channelId).group!;
            const { session, text } = createGroupKey(channelId, userId, userIds, dmKeys, group.state, random);
            setRecord(channelId, { group: { ...group, made: [...group.made, session].slice(-MAX_REQUESTS) } });
            return save(channelId)
                .then(() => post(channelId, text))
                .then(() => platform.wait(SETTLE_MS))
                .then(() => syncNow(channelId))
                .then(() => prepareGroup(channelId, attempts - 1));
        });
    };

    /** The key to send with. It makes sure that the chat is up to date, and starts a new exchange if it is time for one */
    const prepareSend = (channelId: string): Promise<SendKey> => {
        const runtime = getRuntime(channelId);
        const channel = platform.getChannel(channelId);
        if (!channel) return isSecure(channelId) ? Promise.reject(new Error("This chat isn't loaded")) : Promise.resolve(undefined);
        if (!records[channelId] && !runtime.isScheduled && !runtime.isSyncing) return Promise.resolve(undefined);
        return enqueue(channelId, () => (runtime.isSynced && !runtime.isScheduled ? Promise.resolve() : syncNow(channelId)).then((): SendKey | Promise<SendKey> => {
            if (channel.isGroup) return getRecord(channelId).group?.isSecure ? prepareGroup(channelId) : undefined;
            return getDmSendKey(channelId);
        }).then(key => {
            if (isStopped) throw new Error("Stopped");
            if (typeof key !== "object") return key;
            const isDue = !channel.isGroup && shouldRotate(getState(channelId), now());
            // The message doesn't have to wait for this
            if (isDue) inBackground(enqueue(channelId, () => shouldRotate(getState(channelId), now()) ? rotateNow(channelId) : undefined));
            return key;
        }));
    };

    // Reading messages

    const getKey = (channelId: string, keyId: string, time: number) => {
        const { dm, group } = getRecord(channelId);
        if (dm) return findKey(dm, keyId, time);
        const key = group?.keys.find(it => it.keyId === keyId);
        return key && { key, isOutdated: key.until > 0 && time > key.until + WRONG_TIME_MS };
    };

    /** time is when it was sent or last edited. Returns undefined if the text isn't a message of this version */
    const read = (channelId: string, { id, senderId, text }: RawMessage, time: number): ReadResult | undefined => {
        const message = parse(text);
        if (!message) return;
        if (message.type >= 0x10) return { kind: "hidden" };
        if (message.type !== Type.Text) return { kind: "newer" };
        try {
            const { keyId, epoch, sealed } = readText(message.bytes);
            const found = getKey(channelId, keyId, time);
            if (!found) return { kind: "missing" };
            const result = decryptText(message.bytes, found.key, { channelId, senderId }, id);

            const nonce = toHex(sealed.slice(0, 12));
            const first = nonces.get(nonce);
            // Own messages have another id until they are sent
            const isCopy = senderId !== userId && first !== undefined && isAfter(id, first);
            if (!first || isAfter(first, id)) nonces.set(nonce, id);
            if (nonces.size > MAX_NONCES) nonces.delete(nonces.keys().next().value!);
            return { kind: "text", ...result, epoch, keyId, isOutdated: found.isOutdated, isWrongTime: Math.abs(time - result.time) > WRONG_TIME_MS, isCopy };
        } catch {
            return { kind: "invalid" };
        }
    };

    /** What is needed to decrypt a file, or "missing". Returns undefined if it isn't of this version */
    const openFile = (channelId: string, senderId: string, head: Uint8Array, time: number) => {
        const header = readFileHeader(head);
        if (!header) return;
        const found = getKey(channelId, header.keyId, time);
        return found ? { ...startFile(found.key, { channelId, senderId }), epoch: header.epoch, isOutdated: found.isOutdated } : "missing";
    };

    // Own devices

    const setLinkKey = (key: Uint8Array) => {
        linkKey = key;
        return platform.save(ACCOUNT, { linkKey });
    };

    /** Without some old keys if it is for QR codes, because those have to be scanned quickly */
    const getTransfer = (isForQr = false): Transfer => {
        const transfer = getFullTransfer();
        if (!isForQr) return transfer;
        const count = Math.max(Math.floor(MAX_QR_KEYS / transfer.chats.length), 1);
        return { ...transfer, chats: transfer.chats.map(chat => ({ ...chat, entries: chat.entries.slice(-count) })) };
    };

    const getFullTransfer = (): Transfer => ({
        linkKey,
        userId,
        time: now(),
        passwords: [],
        chats: Object.entries(records).flatMap(([channelId, { dm, group }]) => {
            if (dm?.isSecure) return [{ channelId, partnerId: platform.getChannel(channelId)?.userIds[0] ?? "0", entries: getEntries(dm) }].filter(({ partnerId }) => partnerId !== "0");
            return group?.isSecure ? [{ channelId, partnerId: "0", entries: group.keys.map(key => toEntry(key)) }] : [];
        })
    });

    const toEntry = ({ epoch, keyId, secret, until }: GroupKey): Entry => ({ kind: EntryKind.ReadOnly, isVerified: false, epoch, keyId, previous: NO_KEY_ID, until: until || now(), secret });

    const postGroupKeys = (channelId: string) => {
        const { group } = getRecord(channelId);
        if (!group?.keys.length || !linkKey) return;
        return post(channelId, createDevicesMessage(linkKey, userId, channelId, group.keys.slice(-MAX_ENTRIES).map(toEntry), random));
    };

    /** Takes the keys of QR codes or a backup. The user has to agree to this first */
    const importTransfer = (transfer: Transfer) => {
        if (transfer.userId !== userId) return Promise.reject(new Error("These keys are from another account"));
        const isBackup = !transfer.linkKey;
        const knownBy = new Map(transfer.chats.map(({ channelId, entries }) => [channelId, new Set(entries.map(({ keyId }) => keyId))]));
        return (transfer.linkKey ? setLinkKey(transfer.linkKey) : Promise.resolve()).then(() => Promise.all(transfer.chats.map(({ channelId, partnerId, entries }) => enqueue(channelId, () => {
            // What came before is part of the transfer. The other device's clock can be ahead, and then messages would be skipped
            const { lastMessageId } = platform.getChannel(channelId) ?? {};
            const until = toSnowflake(Math.min(transfer.time, now()));
            if (!records[channelId]) setRecord(channelId, { cursor: lastMessageId && isAfter(until, lastMessageId) ? lastMessageId : until });
            if (partnerId === "0") {
                setRecord(channelId, { group: { ...addGroupKeys(getRecord(channelId).group ?? createGroup(), ...entries.map(toGroupKey)), isStale: true } });
            } else {
                const before = getState(channelId);
                const { state, events } = (isBackup ? restoreBackup : handleDeviceKeys)(before, entries, transfer.time, now());
                setRecord(channelId, { dm: state });
                onEvents(channelId, partnerId, before.session !== undefined, events);
            }
            return save(channelId);
        })))).then(() => {
            const others = isBackup ? [] : Object.keys(records).filter(channelId => {
                const { dm, group } = records[channelId];
                const keyIds = [...dm ? getEntries(dm) : [], ...group?.keys ?? []].map(({ keyId }) => keyId);
                return keyIds.some(keyId => !knownBy.get(channelId)?.has(keyId));
            });
            others.forEach(channelId => inBackground(enqueue(channelId, () => records[channelId].dm
                ? changeDm(channelId, (state, chat) => shareKeys(state, chat, random))
                : postGroupKeys(channelId))));
            transfer.chats.filter(({ partnerId }) => partnerId !== "0").forEach(({ channelId }) => inBackground(sync(channelId).then(() => {
                if (getState(channelId).isRestored) return enqueue(channelId, () => shouldRotate(getState(channelId), now()) ? rotateNow(channelId) : undefined);
            })));
        });
    };

    /** Other devices can read everything until all keys were replaced */
    const unlinkDevices = () => setLinkKey(random(32)).then(() => Promise.all(Object.keys(records).map(channelId => enqueue(channelId, () => {
        const { dm, group } = getRecord(channelId);
        if (group) setRecord(channelId, { group: { ...group, isStale: true } });
        if (dm?.session) {
            const keys = [dm.session, ...Object.values(dm.replies).map(({ session }) => session), ...dm.ready ? [dm.ready.session] : []];
            setRecord(channelId, { unsafe: keys.map(({ keyId }) => keyId) });
        }
        return save(channelId).then(() => flush(channelId));
    }))));

    return {
        userId,
        read,
        openFile,
        prepareSend,
        sync,
        getTransfer,
        importTransfer,
        unlinkDevices,
        getRecord: (channelId: string): ChatRecord | undefined => records[channelId],
        getRecords: () => records,
        hasLinkKey: () => linkKey !== undefined,

        /** Encrypts for a key from prepareSend */
        encrypt(channelId: string, text: string, key: MessageKey, editedId?: string) {
            countOwn(channelId);
            return encryptText(text, now(), key, { channelId, senderId: userId }, random, editedId);
        },
        startFile(channelId: string, key: MessageKey) {
            countOwn(channelId);
            return startFile(key, { channelId, senderId: userId });
        },

        /** What is in a text that this device encrypted, and its key. It can only be sent again if prepareSend returns the same one */
        reopen(channelId: string, text: string, editedId = "0") {
            const result = read(channelId, { id: editedId, senderId: userId, text }, now());
            if (result?.kind !== "text") return;
            return { text: result.text, keyId: result.keyId };
        },

        /** Whether nothing may be sent in this chat without a key */
        isSecure,

        /** Whether an unencrypted message of this time should have been encrypted */
        isUnexpectedlyPlain(channelId: string, time: number) {
            const { secureSince } = getRecord(channelId);
            return isSecure(channelId) && secureSince !== undefined && time > secureSince;
        },

        /** Call this with everything that is shown. Somebody who writes encrypted here has a key that this device may have missed */
        onShown(channelId: string, messages: RawMessage[]) {
            const channel = platform.getChannel(channelId);
            if (!channel || isSecure(channelId)) return;
            const keyIds = messages.flatMap(({ text }) => {
                const message = parse(text);
                try {
                    return message?.type === Type.Text ? [readText(message.bytes).keyId] : [];
                } catch {
                    return [];
                }
            });
            const unknownKeyId = keyIds.find(keyId => !getKey(channelId, keyId, now()));
            if (!unknownKeyId) return;
            const { lastMessageId = messages[0].id } = channel;
            if (!records[channelId] && linkKey) setRecord(channelId, { cursor: toSnowflake(getTime(lastMessageId) - CATCH_UP_MS) });
            // The start of the secure chat may just not be loaded yet
            setRecord(channelId, { unknownKeyId });
            scheduleSync(channelId);
        },

        /** Messages that are sent now. Those that were missed are loaded with sync */
        onMessage(channelId: string, { id, senderId, text }: RawMessage) {
            const record = records[channelId];
            const runtime = getRuntime(channelId);
            const message = parse(text);
            if (!message && !record) return;
            if (record && senderId !== userId) {
                setRecord(channelId, { active: id });
                if (!message || message.type < 0x10) count(channelId);
                if (runtime.isSynced) inBackground(Promise.resolve(ask(channelId)));
            }
            if (message && (message.type >= 0x10 || record?.dm && Object.values(record.dm.replies).some(({ session }) => message.type === Type.Text && session.keyId === readText(message.bytes).keyId))) {
                return scheduleSync(channelId);
            }
            // Later there is less to load
            if (!record || !runtime.isSynced || runtime.isScheduled) return;
            if (runtime.lastSeen && getTime(id) - getTime(runtime.lastSeen) < REQUEST_INTERVAL_MS) return;
            if (runtime.lastSeen && isAfter(runtime.lastSeen, record.cursor)) setRecord(channelId, { cursor: runtime.lastSeen });
            runtime.lastSeen = id;
            inBackground(enqueue(channelId, () => records[channelId] ? save(channelId) : undefined));
        },

        onDeleted(channelId: string, messageId: string) {
            if (records[channelId]?.posted[messageId]) inBackground(enqueue(channelId, () => repost(channelId, [messageId])));
        },

        /** Call this after each connection, because messages could have been missed */
        onConnected() {
            runtimes.forEach(runtime => {
                runtime.isSynced = false;
                runtime.failures = 0;
                runtime.posts.clear();
            });
            const changed = Object.keys(records).filter(channelId => {
                const { lastMessageId } = platform.getChannel(channelId) ?? {};
                const { dm, unsafe } = records[channelId];
                if (unsafe || dm && getOutbox(dm).length) return true;
                return lastMessageId !== undefined && isAfter(lastMessageId, records[channelId].cursor);
            });
            return changed.reduce<Promise<unknown>>((done, channelId) => done.then(() => sync(channelId)).catch(platform.onError), Promise.resolve());
        },

        start(channelId: string): Promise<unknown> {
            if (!platform.getChannel(channelId)?.isGroup) return decide(channelId, (state, chat) => state.ready ? state : start(state, chat, random));
            return enqueue(channelId, () => syncNow(channelId).then(() => {
                const before = getRecord(channelId).group ?? createGroup();
                setRecord(channelId, { group: { ...before, isSecure: true } });
                return prepareGroup(channelId).then(key => {
                    if (typeof key === "object" || before.isSecure) return key;
                    setRecord(channelId, { group: before });
                    return key;
                });
            }));
        },
        accept: (channelId: string, offer: Offer) => decide(channelId, (state, chat) => accept(state, chat, offer, now(), random)),
        /** offer is what the user saw, if there was one */
        decline: (channelId: string, offer: Offer | undefined) => decide(channelId, state => state.offer === offer ? decline(state) : state),
        verify: (channelId: string, keyId: string) => decide(channelId, (state, chat) => {
            const next = verify(state, keyId);
            return next === state ? state : shareKeys(next, chat, random);
        }),

        /** Makes sure that there is a key for the user's devices */
        prepareLink: () => linkKey ? Promise.resolve() : setLinkKey(random(32)),

        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        stop() {
            isStopped = true;
            listeners.clear();
        }
    };
}

export type Engine = ReturnType<typeof createEngine>;
