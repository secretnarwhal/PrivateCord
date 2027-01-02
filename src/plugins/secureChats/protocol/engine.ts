/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Connects the protocol to a chat app: loads what was missed, saves, posts and asks for what is missing

import { fromBase64, getTime, isEqual, toBase64, toHex, toSnowflake } from "./bytes";
import { Random } from "./crypto";
import { createDevicesMessage, Entry, EntryKind, isPairOf, MAX_ENTRIES, openDevicesMessage, Transfer } from "./devices";
import { accept, confirmByUse, createState, decline, DmEvent, DmState, findKey, getEntries, getLockKey, getOutbox, getRecentKeys, getRequests, getSendKey, handle, handleDeleted, handleDeviceKeys, Offer, offerReply, restoreBackup, rotate, ROTATE_AFTER_MESSAGES, ROTATE_AFTER_MS, shareKeys, shouldRotate, start, verify } from "./dm";
import { addGroupKeys, addId, addSharedKeys, Change, checkProof, COPY_WAIT_MS, createGroup, createGroupKey, createHistory, createJoin, createPair, getAllowed, getProvenInit, getReplaced, GroupChat, GroupKey, handleGroupKey, handleGroupShare, handleUnknownKey, hasJoinKey, MAX_MEMBERS, openGroupKey, openHistory, openLinkedKey, Pair, readGroupKey, readHistory, readJoin, readPair, shareGroupKey, updateLacking, upgradeGroup } from "./group";
import { Chat, createInit, hashInit, isFresh, NO_KEY_ID } from "./handshake";
import { createRequest, decryptText, encryptText, hexToBytes, isHidden, MessageKey, parse, readFileHeader, readRequest, readText, startFile, toText, Type, Wanted } from "./messages";

/** Messages can arrive in another order than that of their ids */
const SETTLE_MS = 1000;
const REQUEST_DELAY_MS = 10_000;
/** Others give a copy of the group key by themselves */
const GROUP_REQUEST_DELAY_MS = 30_000;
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
/** Exchanges with members that somebody else let in, at the same time */
const MAX_INTRODUCTIONS = 3;
/** If the answer never came */
const RESTART_MS = 24 * 60 * 60 * 1000;
const MAX_JOINS = 3;
const MAX_PROOFS = 8;
/** Two members can let the same person in at the same time. After this, the private key of the wish to join is deleted */
const JOIN_MS = 10 * 60 * 1000;
/** Chats that this device doesn't know yet are checked for what came while Discord was closed */
const MAX_NEW_CHATS = 25;
const NEW_CHAT_MS = 30 * 24 * 60 * 60 * 1000;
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
    /** All DMs and group DMs, the ones that were used last first */
    getChannelIds(): string[];
    /** Whether the user turned encryption off in this chat */
    isOff(channelId: string): boolean;
    /** Whether the user has to agree before a first secure chat with this person */
    mustAsk(channelId: string, partnerId: string): boolean;
    /** For plugins that also have passwords */
    getPasswordKey?(channelId: string, partnerId: string): Promise<Uint8Array | undefined>;
    /** memberId is who it is about in a group */
    onEvent(channelId: string, event: EngineEvent, memberId?: string): void;
    onError(error: unknown): void;
}

export type EngineEvent = DmEvent
    | "failed"
    /** From now on nothing may be sent unencrypted here. Encryption that was off before has to be on again */
    | "secured"
    /** Somebody else encrypted this group */
    | "group-secured"
    /** Somebody wants to join a group that the user can read */
    | "wants-in"
    /** Somebody let the user into a group */
    | "let-in";

export interface Account {
    linkKey?: Uint8Array;
    /** Everything up to this message was checked in chats without a record */
    checked?: string;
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
    /** Group keys made here that didn't show up in the chat */
    unseenKeys: number;
    /** Waits for other members that could give away copies of the group key */
    isSharing: boolean;
}

/**
 * Nothing can be sent with any of these texts. "no-members": nobody else was let in yet.
 * "not-let-in": somebody has to let the user in. "no-copy": others were asked for the newest key
 */
export type SendKey = MessageKey | "blocked" | "no-members" | "not-let-in" | "no-copy" | undefined;

export type MemberState =
    | "verified" | "in"
    /** Wants to join */
    | "asks"
    /** Wants to join, but not with the key that they had before */
    | "asks-again"
    | "ignored"
    /** The user let them in or removed them, and that isn't in the chat yet */
    | "joining" | "leaving"
    /** Uses this plugin, but didn't ask */
    | "plugin"
    | "none";

export interface Member {
    id: string;
    state: MemberState;
    /** The keys of the user and this member. partnerId is set if they are only for this group */
    exchange?: { channelId: string; partnerId?: string; dm: DmState; };
    /** There is a key with them, or they sent one, so they can be let in now */
    canLetIn: boolean;
    /** What they sent when they asked, see letIn */
    wish?: string;
    /** They were let in, but weren't online since then */
    isWaiting: boolean;
}

export interface GroupView {
    /** "out": somebody has to let the user in. "removed": and it was somebody's decision. "no-copy": the newest key is on its way. "lost": the user is in, but not with this device */
    state: "none" | "in" | "out" | "removed" | "no-copy" | "lost";
    /** The user's wish to join is in the chat */
    hasAsked: boolean;
    /** Who started another secure chat in this group, which the user can't read */
    otherId?: string;
    members: Member[];
}

export type ReadResult =
    | { kind: "text"; text: string; time: number; epoch: number; keyId: string; isOutdated: boolean; isWrongTime: boolean; isCopy: boolean; sharedBy?: string; }
    | { kind: "missing" | "invalid" | "newer" | "hidden"; };

export const ACCOUNT = "account";

const isAfter = (a: string, b: string | undefined) => b === undefined || BigInt(a) > BigInt(b);
const lastOf = <T>(record: Record<string, T>, count: number) => Object.fromEntries(Object.entries(record).slice(-count));
const has = (record: object) => Object.keys(record).length > 0;
const inOrder = <T>(items: T[], action: (item: T) => unknown): Promise<unknown> =>
    items.reduce<Promise<unknown>>((done, item) => done.then(() => action(item)), Promise.resolve());

export function createEngine(platform: Platform, userId: string, account: Account, saved: Record<string, ChatRecord>) {
    const { random, now } = platform;
    const records: Record<string, ChatRecord> = Object.fromEntries(Object.entries(saved).map(([id, record]) =>
        [id, record.group ? { ...record, group: upgradeGroup(record.group) } : record]));
    /** The last message of each chat that came while this was running */
    const live = new Map<string, string>();
    const runtimes = new Map<string, Runtime>();
    const listeners = new Set<() => void>();
    const nonces = new Map<string, string>();
    let { linkKey, checked } = account;
    let isStopped = false;

    const getRuntime = (channelId: string): Runtime => {
        let runtime = runtimes.get(channelId);
        if (!runtime) runtimes.set(channelId, runtime = { queue: Promise.resolve(), isSynced: false, isScheduled: false, isSyncing: false, isChecking: false, failures: 0, posts: new Map(), inFlight: new Map(), unseenKeys: 0, isSharing: false });
        return runtime;
    };
    const getRecord = (channelId: string): ChatRecord => records[channelId] ?? { posted: {}, requests: {} };
    const getGroup = (channelId: string) => getRecord(channelId).group ?? createGroup();
    const getPair = (channelId: string, memberId: string): Pair => getGroup(channelId).pairs[memberId] ?? { dm: createState(), proofs: {}, posted: {} };
    /** memberId is for the keys that two members of a group only use for that */
    const getState = (channelId: string, memberId?: string) => memberId ? getPair(channelId, memberId).dm : getRecord(channelId).dm ?? createState();

    const setRecord = (channelId: string, changes: Partial<ChatRecord>) => {
        records[channelId] = { ...getRecord(channelId), ...changes };
        listeners.forEach(listener => listener());
    };
    const setGroup = (channelId: string, changes: Partial<GroupChat>) => setRecord(channelId, { group: { ...getGroup(channelId), ...changes } });
    const setPair = (channelId: string, memberId: string, changes: Partial<Pair>) =>
        setGroup(channelId, { pairs: { ...getGroup(channelId).pairs, [memberId]: { ...getPair(channelId, memberId), ...changes } } });
    const setState = (channelId: string, dm: DmState, memberId?: string) => memberId ? setPair(channelId, memberId, { dm }) : setRecord(channelId, { dm });
    const isGroup = (channelId: string) => platform.getChannel(channelId)?.isGroup ?? records[channelId]?.group !== undefined;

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
    const getPairChat = (channelId: string, partnerId: string): Chat => ({ channelId, userId, partnerId, linkKey, isPair: true });

    const getGroupsWith = (partnerId: string) => Object.keys(records).filter(id => records[id].group && platform.getChannel(id)?.userIds.includes(partnerId));

    const onEvents = (channelId: string, partnerId: string, hadKey: boolean, events: DmEvent[]) => {
        events.forEach(event => platform.onEvent(channelId, event));
        const { unsafe, dm } = getRecord(channelId);
        const isSafeAgain = unsafe !== undefined && dm?.session !== undefined && !unsafe.includes(dm.session.keyId);
        if (isSafeAgain) setRecord(channelId, { unsafe: undefined });
        if (!events.includes("established") && !isSafeAgain) return;
        for (const id of getGroupsWith(partnerId)) {
            // Somebody else may have had the key before
            if (hadKey) setGroup(id, { isStale: true });
            scheduleSync(id);
        }
    };

    // Groups

    /** They got a key after they asked */
    const forgetAsked = (channelId: string, memberId: string) => {
        const { [memberId]: _, ...asked } = getGroup(channelId).asked;
        setGroup(channelId, { asked });
    };

    const onPairEvents = (channelId: string, memberId: string, hadKey: boolean, events: DmEvent[]) => {
        if (events.includes("warning")) platform.onEvent(channelId, "warning", memberId);
        const { unsafe, dm } = getPair(channelId, memberId);
        const isSafeAgain = unsafe !== undefined && dm.session !== undefined && !unsafe.includes(dm.session.keyId);
        if (isSafeAgain) setPair(channelId, memberId, { unsafe: undefined });
        if (events.includes("established")) forgetAsked(channelId, memberId);
        // Somebody else may have had the key before
        if (isSafeAgain || hadKey && events.includes("established")) setGroup(channelId, { isStale: true });
    };

    /** The 1:1 chat with a member, if it has a key. Then only that one counts, otherwise its warnings could be avoided in a group */
    const getSecureDm = (channelId: string, memberId: string) => {
        const id = platform.getDm(memberId);
        const dm = id ? records[id]?.dm : undefined;
        return dm?.session && getPair(channelId, memberId).replacesDm !== dm.session.keyId ? { id: id!, dm } : undefined;
    };

    const getMemberDm = (channelId: string, memberId: string) => getSecureDm(channelId, memberId)?.dm ?? getState(channelId, memberId);

    /** The key that group keys are locked with for a member */
    const getLock = (channelId: string, memberId: string): MessageKey | undefined => {
        const secure = getSecureDm(channelId, memberId);
        if (!secure) return getLockKey(getState(channelId, memberId));
        const key = getSendKey(secure.dm);
        return typeof key === "object" ? key : undefined;
    };

    const getLocks = (channelId: string, memberIds: string[]) => {
        const locks: Record<string, MessageKey> = {};
        for (const id of memberIds) {
            const key = id === userId ? undefined : getLock(channelId, id);
            if (key) locks[id] = key;
        }
        return locks;
    };

    const findDmKey = (channelId: string, time: number) => (memberId: string, keyId: string) => {
        const current = getLock(channelId, memberId);
        if (current?.keyId === keyId) return { key: current, isCurrent: true };
        const dmId = platform.getDm(memberId);
        const states = [dmId ? records[dmId]?.dm : undefined, getState(channelId, memberId)];
        // Not with one that was replaced before this, or that the user didn't accept: somebody else could have it
        const found = states.map(state => state && findKey(state, keyId, time)).find(it => it && !it.isOutdated);
        return found && { key: found.key, isCurrent: false };
    };

    const handleGroupKeyMessage = (channelId: string, { id, senderId }: RawMessage, type: number, bytes: Uint8Array, userIds: string[]) => {
        const message = readGroupKey(bytes, type, channelId, senderId);
        const { keyId, wraps } = message;
        const isShare = type === Type.GroupShare;
        const group = getGroup(channelId);
        const time = getTime(id);
        const made = group.made.find(session => session.keyId === keyId);
        if (made) getRuntime(channelId).unseenKeys = 0;

        const opened = made ? { session: made, isCurrent: true } : openLinkedKey(group, message) ?? openGroupKey(message, userId, findDmKey(channelId, time));
        const context = { userId, userIds, time, now: now() };
        const handled = (isShare ? handleGroupShare : handleGroupKey)(group, message, opened, context);
        const next = handled !== group || isShare ? updateLacking(handled, message, isShare) : group;
        if (next === group) return;
        setGroup(channelId, next);
        if (!next.current || next.current === group.current) return;
        if (group.join && group.joinedAt === undefined) {
            platform.onEvent(channelId, "let-in");
            // Then the private key of the wish can be deleted
            inBackground(platform.wait(JOIN_MS + SETTLE_MS).then(() => isStopped ? undefined : sync(channelId)));
        }

        // The message with the confirmation may have been deleted, but this shows that they have the key
        const lock = wraps.find(({ recipientId }) => recipientId === userId)?.dmKeyId;
        if (senderId !== userId && lock && opened?.isCurrent && group.pairs[senderId]) {
            const before = getState(channelId, senderId);
            const { state, events } = confirmByUse(before, getPairChat(channelId, senderId), lock, id, now(), random);
            if (state !== before) {
                setPair(channelId, senderId, { dm: state });
                onPairEvents(channelId, senderId, before.session !== undefined, events);
            }
        }

        // These needed a copy of the group key
        for (const [memberId, { waiting, dm }] of Object.entries(getGroup(channelId).pairs)) {
            if (!waiting) continue;
            setPair(channelId, memberId, { waiting: undefined });
            if (!dm.session && !dm.pending) handlePair(channelId, waiting, parse(waiting.text)!.bytes, userIds);
        }
    };

    const handlePair = (channelId: string, message: RawMessage, messageBytes: Uint8Array, userIds: string[]) => {
        const { id, senderId, text } = message;
        const isOwn = senderId === userId;
        const { partnerId, proof, type, bytes } = readPair(messageBytes, senderId);
        if (!isOwn && (partnerId !== userId || !userIds.includes(senderId))) return;
        const memberId = isOwn ? partnerId : senderId;
        const group = getGroup(channelId);
        if (group.importedUntil && !isAfter(id, group.importedUntil)) return;
        let pair = getPair(channelId, memberId);

        const init = isOwn ? undefined : getProvenInit(type, bytes);
        if (init) {
            // Only the 1:1 chat can change a key that was made there
            if (getSecureDm(channelId, memberId)) return;
            const proofKeyId = proof && checkProof(group, proof, senderId, partnerId, bytes);
            if (type === Type.Init) {
                if (!proofKeyId) {
                    if (proof && (group.next || !group.current)) setPair(channelId, memberId, { waiting: { id, senderId, text } });
                    return;
                }
                pair = { ...pair, proofs: lastOf({ ...pair.proofs, [init]: proofKeyId }, MAX_PROOFS), waiting: undefined };
            } else {
                const isJoining = group.joinedAt === undefined || getTime(id) - group.joinedAt < JOIN_MS;
                const pending = isJoining ? group.join?.pending.find(it => toHex(hashInit(it.init)) === init) : undefined;
                if (pair.proofs[init] ? !proofKeyId : !pending) return;
                // An own wish to join is for everybody, so each answer starts an exchange with its sender
                if (pending && pair.dm.session) {
                    const { state: dm, events } = offerReply(pair.dm, getPairChat(channelId, memberId), pending, bytes);
                    setPair(channelId, memberId, { dm });
                    return onPairEvents(channelId, memberId, true, events);
                }
                if (pending) pair = { ...pair, dm: { ...createState(), pending: { ...pending, isPosted: true } } };
            }
        }

        const { state: dm, events } = handle(pair.dm, getPairChat(channelId, memberId), { id, senderId, text: toText(bytes) }, now(), random);
        const isNeeded = isOwn && (type === Type.Init || type === Type.Reply);
        setPair(channelId, memberId, { ...pair, dm, posted: isNeeded ? lastOf({ ...pair.posted, [id]: toBase64(bytes) }, MAX_POSTED) : pair.posted });
        onPairEvents(channelId, memberId, pair.dm.session !== undefined, events);
    };

    const handleJoin = (channelId: string, { id, senderId }: RawMessage, bytes: Uint8Array, userIds: string[]) => {
        const group = getGroup(channelId);
        if (senderId === userId) {
            if (group.join && isEqual(group.join.bytes, bytes)) setGroup(channelId, { join: { ...group.join, messageId: id } });
            return;
        }
        const join = readJoin(bytes);
        const { init, hash } = join;
        if (!userIds.includes(senderId) || group.seenJoins.includes(hash)) return;
        setGroup(channelId, { seenJoins: [...group.seenJoins, hash].slice(-MAX_TRACKED * 2) });
        const hasKey = hasJoinKey(join, channelId, senderId, userId, getRecentKeys(getMemberDm(channelId, senderId)));
        const isIn = group.current?.allowedIds.includes(senderId);
        // Then they only miss a copy
        if (isIn && hasKey && !group.next) return setGroup(channelId, { lacking: addId(group.lacking, senderId) });
        const isIgnored = group.asked[senderId]?.isIgnored;
        setGroup(channelId, { asked: { ...group.asked, [senderId]: { init, hash, messageId: id, hasKey, isIgnored } } });
        if (group.current && !group.next && !isIgnored) platform.onEvent(channelId, "wants-in", senderId);
    };

    const handleHistory = (channelId: string, { id, senderId }: RawMessage, bytes: Uint8Array) => {
        const history = readHistory(bytes);
        const group = getGroup(channelId);
        const { recipientId, dmKeyId } = history;
        if (senderId === userId) {
            const change = group.changes[recipientId];
            if (change) setGroup(channelId, { changes: { ...group.changes, [recipientId]: { ...change, isShared: true } } });
        } else if (recipientId === userId && group.current?.allowedIds.includes(senderId)) {
            const found = findDmKey(channelId, getTime(id))(senderId, dmKeyId);
            if (found?.isCurrent) setGroup(channelId, addSharedKeys(group, openHistory(history, channelId, senderId, found.key)));
        }
    };

    const addLinkedKeys = (channelId: string, entries: Entry[]) => {
        const own = entries.find(({ kind }) => kind === EntryKind.Group);
        const group = addGroupKeys(getGroup(channelId), ...entries.filter(({ kind }) => kind !== EntryKind.Group).map(toGroupKey));
        setGroup(channelId, group);
        const { current, next, linked } = group;
        if (!own || current && !next || linked?.keyId === own.keyId || next && next.keyId !== own.keyId) return;
        setGroup(channelId, { linked: { keyId: own.keyId, key: own.secret } });
        if (!next?.head || !next.creatorId) return;
        const { keyId, head, creatorId } = next;
        const opened = openLinkedKey(getGroup(channelId), { keyId, head, creatorId, channelId });
        const userIds = [...platform.getChannel(channelId)?.userIds ?? [], userId];
        setGroup(channelId, handleGroupShare(getGroup(channelId), { keyId, senderId: userId }, opened, { userId, userIds, time: next.time, now: now() }));
    };

    const handleGroupMessage = (channelId: string, message: RawMessage, userIds: string[]): void => {
        const { id, senderId, text } = message;
        const parsed = parse(text);
        if (!parsed) return;
        const { type, bytes } = parsed;
        const isOwn = senderId === userId;
        const isKnown = getRecord(channelId).group !== undefined;
        if (isKnown && !isOwn && userIds.includes(senderId)) setGroup(channelId, { withPlugin: addId(getGroup(channelId).withPlugin, senderId) });

        if (type === Type.GroupKey || type === Type.GroupShare) {
            handleGroupKeyMessage(channelId, message, type, bytes, userIds);
        } else if (type === Type.Pair) {
            handlePair(channelId, message, bytes, userIds);
        } else if (type === Type.Join) {
            if (isKnown) handleJoin(channelId, message, bytes, userIds);
        } else if (type === Type.GroupHistory) {
            if (isKnown) handleHistory(channelId, message, bytes);
        } else if (type === Type.Text) {
            if (!isKnown || isOwn) return;
            const group = getGroup(channelId);
            const message = readText(bytes);
            setGroup(channelId, handleUnknownKey(group, message, senderId, getTime(id), now()));
            if (!group.asked[senderId] || message.keyId !== group.current?.keyId) return;
            decryptText(bytes, group.current, { channelId, senderId }, id);
            forgetAsked(channelId, senderId);
        } else if (type === Type.Devices && isOwn && linkKey) {
            addLinkedKeys(channelId, openDevicesMessage(bytes, linkKey, userId, channelId));
        } else if (type === Type.Request) {
            const { wanted, id: wantedId } = readRequest(bytes);
            const { current, next, lacking } = getGroup(channelId);
            const { keyId, allowedIds } = next ?? current ?? {};
            if (wanted === Wanted.GroupKey && !isOwn && keyId === toHex(wantedId) && allowedIds?.includes(senderId)) setGroup(channelId, { lacking: addId(lacking, senderId) });
            if (wanted === Wanted.DeviceKey && isOwn) inBackground(enqueue(channelId, () => answerDevice(channelId, toHex(wantedId))));
        }
    };

    const toGroupKey = ({ epoch, keyId, secret, until, isShared }: Entry): GroupKey => ({ epoch, keyId, secret, until, ...isShared ? { sharedBy: "0" } : {} });

    const countAnswer = (channelId: string, name: string, since: string) => {
        const { requests } = getRecord(channelId);
        const count = requests[name]?.count ?? 0;
        if (count >= MAX_REQUESTS) return false;
        setRecord(channelId, { requests: lastOf({ ...requests, [name]: { since, count: count + 1, time: now() } }, MAX_TRACKED) });
        return true;
    };

    const getCopies = (channelId: string) => {
        const { current, next, lacking } = getGroup(channelId);
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        return current && !next ? getLocks(channelId, lacking.filter(id => userIds.includes(id))) : {};
    };

    /** Gives copies to those whose key the sender of the group key didn't know. Members wait for each other, so that only one does it */
    const shareCopies = (channelId: string) => {
        const runtime = getRuntime(channelId);
        const { current } = getGroup(channelId);
        if (!current || runtime.isSharing || !has(getCopies(channelId))) return;
        runtime.isSharing = true;
        const sharing = platform.wait(current.allowedIds.indexOf(userId) * SHARE_DELAY_MS + SETTLE_MS).then(() => {
            runtime.isSharing = false;
            return Promise.all(getGroup(channelId).lacking.map(syncDm));
        }).then(() => enqueue(channelId, () => syncNow(channelId).then(() => {
            const { current, lacking } = getGroup(channelId);
            const wanted = getCopies(channelId);
            const copies = Object.fromEntries(Object.entries(wanted).filter(([id]) => countAnswer(channelId, `share ${current!.keyId} ${id}`, "0")));
            setGroup(channelId, { lacking: lacking.filter(id => !wanted[id]) });
            if (!has(copies)) return;
            return save(channelId).then(() => post(channelId, shareGroupKey(channelId, userId, current!, copies)));
        })));
        inBackground(sharing);
    };

    /** A linked device asked. It gets the key in one message, and who was let in in another one */
    const answerDevice = (channelId: string, keyId: string) => {
        const { current, next } = getGroup(channelId);
        if (next || current?.keyId !== keyId || !countAnswer(channelId, `device ${keyId}`, "0")) return;
        return save(channelId).then(() => postGroupKeys(channelId)).then(() => post(channelId, shareGroupKey(channelId, userId, current, {})));
    };

    const noteActive = (channelId: string, { id, senderId }: RawMessage) => {
        if (records[channelId]?.group?.pairs[senderId]) setPair(channelId, senderId, { active: id });
    };

    /** Asks to be let in. That has a public key, so whoever lets the user in can lock the group key for them right away */
    const makeJoin = (channelId: string, isWish: boolean) => {
        const { next, current, keys, join, wantsIn, other } = getGroup(channelId);
        const keyId = next?.keyId ?? current?.keyId ?? keys.at(-1)?.keyId ?? NO_KEY_ID;
        const { text: _, ...pending } = createInit({ channelId, userId, partnerId: "0" }, undefined, random);
        setGroup(channelId, {
            wantsIn: isWish ? [...next?.allowedIds ?? [], ...other?.allowedIds ?? []] : wantsIn,
            joinedAt: undefined,
            join: { pending: [...join?.pending ?? [], pending].slice(-MAX_JOINS), count: isWish ? 1 : (join?.count ?? 0) + 1, bytes: createJoin(channelId, userId, keyId, pending.init, getLocks(channelId, platform.getChannel(channelId)?.userIds ?? [])), keyId }
        });
    };

    /** Somebody who was removed doesn't ask by themselves, and neither does a device whose user is already in with another one */
    const shouldJoin = (channelId: string) => {
        const { isSecure, current, next, join } = getGroup(channelId);
        if (!isSecure || !next || platform.isOff(channelId) || join && join.count >= MAX_JOINS) return false;
        const isIn = next.allowedIds?.includes(userId);
        // No exchange with whoever made it was ever finished, and nobody else gave away a copy
        if (isIn && current && now() - next.since > COPY_WAIT_MS && !getMemberDm(channelId, next.creatorId!).session) return join?.keyId !== next.keyId;
        // They used a key that this device lost
        if (join) return isIn === true && next.isLocked === true && join.keyId !== next.keyId;
        if (current || isIn) return false;
        const isDeviceAsked = (getRecord(channelId).requests[createRequest(Wanted.DeviceKey, hexToBytes(next.keyId))]?.count ?? 0) > 1;
        return next.allowedIds !== undefined || !linkKey || isDeviceAsked;
    };

    const tidyGroup = (channelId: string, memberIds: string[]) => {
        const { group } = getRecord(channelId);
        if (!group) return;
        const { current, gone, asked, changes, join, joinedAt } = group;
        const keep = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => memberIds.includes(id)));
        const left = (current?.allowedIds ?? []).filter(id => id !== userId && !memberIds.includes(id));
        setGroup(channelId, {
            gone: left.reduce(addId, gone),
            asked: keep(asked),
            changes: keep(changes),
            join: joinedAt !== undefined && now() - joinedAt > JOIN_MS ? undefined : join
        });
        if (shouldJoin(channelId)) makeJoin(channelId, false);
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
                    noteActive(channelId, message);
                }
                // Those that should be there by now were deleted
                runtime.inFlight.forEach((time, text) => { if (time !== undefined && startedAt - time >= SETTLE_MS) runtime.inFlight.delete(text); });
                settleUnknownKey(channelId);
                if (channel.isGroup) tidyGroup(channelId, channel.userIds);
                runtime.isSynced = true;
                const { dm, group } = getRecord(channelId);
                if (!dm && !group) {
                    // Nothing happened here yet, so there is nothing to remember
                    delete records[channelId];
                    return;
                }
                if (group?.isSecure && !wasSecure && group.current?.creatorId !== userId) platform.onEvent(channelId, "group-secured");
                return save(channelId).then(() => flush(channelId)).then(() => applyChanges(channelId)).then(() => {
                    shareCopies(channelId);
                    return ask(channelId);
                });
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
        if (!isGroup(channelId)) return setRecord(channelId, { dm: { ...dm ?? createState(), isSecure: true } });
        setGroup(channelId, { isSecure: true, next: group?.next ?? { epoch: 0, keyId: unknownKeyId, time: now(), since: now() } });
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

    const isUnsafe = ({ dm, unsafe }: Pick<ChatRecord, "dm" | "unsafe">) =>
        unsafe !== undefined && dm?.session !== undefined && unsafe.includes(dm.session.keyId) && !dm.pending && !dm.ready && !dm.offer && !dm.approval;

    /** The texts of hidden messages that have to be in the chat */
    const getTexts = (channelId: string): string[] => {
        const { dm, group } = getRecord(channelId);
        if (dm) return getOutbox(dm).map(toText);
        if (!group) return [];
        const { join, pairs } = group;
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        return [
            ...join && !join.messageId ? [toText(join.bytes)] : [],
            ...Object.entries(pairs).filter(([memberId]) => userIds.includes(memberId)).flatMap(([memberId, pair]) => getOutbox(pair.dm).flatMap(bytes => toPairText(group, memberId, pair, bytes)))
        ];
    };

    const flush = (channelId: string): Promise<unknown> => {
        const runtime = getRuntime(channelId);
        const record = getRecord(channelId);
        if (isUnsafe(record)) return rotateNow(channelId);
        const memberId = Object.entries(record.group?.pairs ?? {}).find(([, pair]) => isUnsafe(pair))?.[0];
        if (memberId) return rotateNow(channelId, memberId);
        return inOrder(getTexts(channelId), text => post(channelId, text)).then(() => { runtime.failures = 0; }, error => {
            platform.onError(error);
            if (!runtime.failures) platform.onEvent(channelId, "failed");
            retryLater(channelId);
        });
    };

    const changeDm = (channelId: string, change: (state: DmState, chat: Chat) => DmState, memberId?: string) => {
        const channel = platform.getChannel(channelId);
        if (!channel || channel.isGroup !== (memberId !== undefined)) return Promise.reject(new Error("Not a DM"));
        return (memberId ? Promise.resolve(getPairChat(channelId, memberId)) : getChat(channelId, channel.userIds[0])).then(chat => {
            const before = getState(channelId, memberId);
            const dm = change(before, chat);
            if (dm === before) return;
            setState(channelId, dm, memberId);
            if (dm.session !== before.session) (memberId ? onPairEvents : onEvents)(channelId, chat.partnerId, before.session !== undefined, ["established"]);
            return save(channelId).then(() => flush(channelId));
        });
    };

    const rotateNow = (channelId: string, memberId?: string) => changeDm(channelId, (state, chat) => rotate(state, chat, random), memberId);
    const rotateIfDue = (channelId: string, memberId?: string) => shouldRotate(getState(channelId, memberId), now()) ? rotateNow(channelId, memberId) : undefined;
    /** The chat has to be up to date before the user's decision counts */
    const decide = (channelId: string, change: (state: DmState, chat: Chat) => DmState, memberId?: string) =>
        enqueue(channelId, () => syncNow(channelId).then(() => changeDm(channelId, change, memberId)).then(() => applyChanges(channelId)));

    // Asking for what is missing

    interface Missing {
        text: string;
        /** Somebody who was active after something was posted should have answered it. Not for what several people or devices can answer */
        active?: { id: string | undefined; };
    }

    const getMissing = (channelId: string): Missing[] => {
        const { dm, group, requests, active, hasPlugin } = getRecord(channelId);
        const isForPartner = (text: string) => readRequest(fromBase64(text)).wanted !== Wanted.DeviceKey;
        if (dm) return getRequests(dm).map(text => ({ text, active: isForPartner(text) ? { id: hasPlugin ? active : undefined } : undefined }));
        if (!group?.isSecure) return [];

        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        const ofPairs = Object.entries(group.pairs).filter(([memberId]) => userIds.includes(memberId)).flatMap(([memberId, pair]) =>
            getRequests(pair.dm).map(text => ({ text: createPair(userId, memberId, fromBase64(text)), active: isForPartner(text) ? { id: pair.active } : undefined })));

        const { next, current, linked, keys, legacyIds } = group;
        const wanted = next?.keyId ?? (current || legacyIds ? undefined : linked?.keyId ?? keys.at(-1)?.keyId);
        if (!wanted || next?.allowedIds && !next.allowedIds.includes(userId)) return ofPairs;
        const fromDevice = createRequest(Wanted.DeviceKey, hexToBytes(wanted));
        const fromMember = createRequest(Wanted.GroupKey, hexToBytes(wanted));
        const isDeviceAsked = !linkKey || (requests[fromDevice]?.count ?? 0) > 0;
        return [
            ...ofPairs,
            ...linkKey ? [{ text: fromDevice }] : [],
            ...isDeviceAsked && has(getLocks(channelId, userIds)) ? [{ text: fromMember }] : []
        ];
    };

    const getDue = (channelId: string) => {
        const { requests } = getRecord(channelId);
        return getMissing(channelId).filter(({ text, active }) => {
            const request = requests[text];
            if (!request || request.count >= MAX_REQUESTS || now() - request.time < REQUEST_INTERVAL_MS) return false;
            return !active || active.id !== undefined && isAfter(active.id, request.since);
        }).map(({ text }) => text);
    };

    const ask = (channelId: string): Promise<unknown> | undefined => {
        const { requests, cursor } = getRecord(channelId);
        const missing = getMissing(channelId).map(({ text }) => text);
        const added = missing.filter(text => !requests[text]);
        if (added.length) {
            setRecord(channelId, { requests: lastOf({ ...requests, ...Object.fromEntries(added.map(text => [text, { since: cursor ?? "0", count: 0, time: 0 }])) }, MAX_TRACKED) });
        }
        const runtime = getRuntime(channelId);
        if (getDue(channelId).length && !runtime.isChecking) {
            runtime.isChecking = true;
            const { group } = getRecord(channelId);
            // Linked devices know right away what is missing
            const delay = group?.linked ? 0 : group?.next ? GROUP_REQUEST_DELAY_MS : REQUEST_DELAY_MS;
            inBackground(platform.wait(delay).then(() => enqueue(channelId, () => {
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
        const ids = isGroup(channelId)
            ? Object.values(getGroup(channelId).pairs).filter(({ dm, active }) => active && getRequests(dm).length).flatMap(({ posted }) => Object.keys(posted))
            : Object.keys(getRecord(channelId).posted);
        return Promise.all(ids.map(id => platform.exists(channelId, id))).then(exist => {
            const deleted = ids.filter((_, i) => !exist[i]);
            if (deleted.length) return repost(channelId, deleted);
            const { requests } = getRecord(channelId);
            setRecord(channelId, { requests: { ...requests, ...Object.fromEntries(due.map(text => [text, { ...requests[text], count: requests[text].count + 1, time: now() }])) } });
            return save(channelId).then(() => inOrder(due, text => post(channelId, text)));
        });
    };

    const repost = (channelId: string, ids: string[]) => {
        const change = <T extends { dm?: DmState; posted: Record<string, string>; }>({ dm, posted }: T) => ({
            posted: Object.fromEntries(Object.entries(posted).filter(([id]) => !ids.includes(id))),
            dm: dm && ids.reduce((state, id) => posted[id] ? handleDeleted(state, posted[id]) : state, dm)
        });
        const record = getRecord(channelId);
        if (record.group) {
            const { pairs, join } = record.group;
            setGroup(channelId, {
                pairs: Object.fromEntries(Object.entries(pairs).map(([memberId, pair]) => [memberId, { ...pair, ...change(pair), dm: change(pair).dm! }])),
                join: join?.messageId && ids.includes(join.messageId) && !getGroup(channelId).joinedAt ? { ...join, messageId: undefined } : join
            });
        } else {
            setRecord(channelId, change(record));
        }
        return save(channelId).then(() => flush(channelId));
    };

    const isPostedHere = (channelId: string, messageId: string) => {
        const { posted = {}, group } = records[channelId] ?? {};
        return messageId in posted || group !== undefined && (group.join?.messageId === messageId || Object.values(group.pairs).some(pair => messageId in pair.posted));
    };

    // Sending

    const count = (channelId: string, memberId?: string) => {
        const { group } = getRecord(channelId);
        if (group && !memberId) return setGroup(channelId, { messages: group.messages + 1 });
        const dm = getState(channelId, memberId);
        setState(channelId, { ...dm, messages: dm.messages + 1 }, memberId);
    };

    const countOwn = (channelId: string) => {
        count(channelId);
        inBackground(enqueue(channelId, () => save(channelId)));
    };

    const getDmSendKey = (channelId: string): SendKey => {
        const { dm } = getRecord(channelId);
        return dm && getSendKey(dm);
    };

    const toPairText = (group: GroupChat, memberId: string, { proofs }: Pair, bytes: Uint8Array): string[] => {
        const init = getProvenInit(bytes[6], bytes);
        const proofKeyId = init && proofs[init];
        if (!proofKeyId) return [createPair(userId, memberId, bytes)];
        // Somebody who was removed since then could have made it
        const key = group.proofKeys.includes(proofKeyId) ? group.keys.find(({ keyId }) => keyId === proofKeyId) : undefined;
        return key ? [createPair(userId, memberId, bytes, key)] : [];
    };

    const isInFlight = (channelId: string, type: number) =>
        Array.from(getRuntime(channelId).inFlight.keys()).some(text => parse(text)?.type === type);

    /** What the user decided that can be part of a new key now */
    const getReadyChanges = (channelId: string): [string, Change][] =>
        Object.entries(getGroup(channelId).changes).filter(([memberId, { keyId, isLetIn }]) => !keyId && (!isLetIn || getLock(channelId, memberId)));

    const getNewList = (channelId: string, userIds: string[]) => {
        const allowed = getAllowed(getGroup(channelId), userId, [...userIds, userId], now());
        return allowed && getReadyChanges(channelId).reduce((ids, [memberId, { isLetIn }]) => isLetIn ? addId(ids, memberId) : ids.filter(id => id !== memberId), allowed);
    };

    const makeGroupKey = (channelId: string, allowedIds: string[], replaces = getReplaced(getGroup(channelId))): Promise<unknown> => {
        const { userIds } = platform.getChannel(channelId)!;
        if (userIds.length >= MAX_MEMBERS) return Promise.reject(new Error("Too many members"));
        const runtime = getRuntime(channelId);
        if (runtime.unseenKeys >= MAX_UNSEEN_POSTS) return Promise.reject(new Error("The new group key isn't in the chat"));
        runtime.unseenKeys++;

        const locks = getLocks(channelId, allowedIds);
        const { session, text } = createGroupKey({ channelId, userId, memberIds: userIds, allowedIds, dmKeys: locks, replaces }, random);
        const ofPairs: string[] = [];
        for (const memberId of Object.keys(locks)) {
            const dmId = getSecureDm(channelId, memberId)?.id;
            count(dmId ?? channelId, dmId ? undefined : memberId);
            if (dmId) inBackground(enqueue(dmId, () => rotateIfDue(dmId) ?? save(dmId)));
            else ofPairs.push(memberId);
        }
        setGroup(channelId, { made: [...getGroup(channelId).made, session].slice(-MAX_REQUESTS) });
        return save(channelId).then(() => post(channelId, text)).then(() => {
            const due = ofPairs.filter(memberId => shouldRotate(getState(channelId, memberId), now()));
            if (due.length) inBackground(enqueue(channelId, () => inOrder(due, memberId => rotateIfDue(channelId, memberId))));
        });
    };

    const settle = (channelId: string) => platform.wait(SETTLE_MS).then(() => syncNow(channelId));

    const prepareGroup = (channelId: string, attempts = 3): Promise<SendKey> => {
        const { userIds } = platform.getChannel(channelId)!;
        return Promise.all(userIds.map(syncDm)).then((): SendKey | Promise<SendKey> => {
            const group = getGroup(channelId);
            const { current, next, isStale, since, messages, gone } = group;
            const allowed = getNewList(channelId, userIds);
            if (!allowed) return (next ? next.allowedIds?.includes(userId) ?? current !== undefined : group.linked !== undefined) ? "no-copy" : "not-let-in";
            if (allowed.length === 1) return "no-members";
            const isDue = now() - since >= ROTATE_AFTER_MS || messages >= ROTATE_AFTER_MESSAGES;
            const isSame = current?.allowedIds.every(id => allowed.includes(id)) && current.memberIds.length === userIds.length + 1 && userIds.every(id => current.memberIds.includes(id));
            if (current && !next && !isStale && !isDue && isSame && !gone.length && !getReadyChanges(channelId).length) return current;
            if (!attempts) throw new Error("The new group key isn't in the chat");
            return (isInFlight(channelId, Type.GroupKey) ? Promise.resolve() : makeGroupKey(channelId, allowed))
                .then(() => settle(channelId))
                .then(() => prepareGroup(channelId, attempts - 1));
        });
    };

    /** The first key of a group, or a new start for somebody who can't read the newest one. Those the user has a key with are in */
    const startGroup = (channelId: string, wasSecure: boolean): Promise<unknown> => {
        const { userIds } = platform.getChannel(channelId)!;
        return Promise.all(userIds.map(syncDm)).then((): Promise<unknown> => {
            const { current, next, legacyIds } = getGroup(channelId);
            if (next ? false : current || legacyIds) return prepareGroup(channelId);
            // Somebody else was faster, so now this is about joining them
            if (!wasSecure && isSecure(channelId)) return Promise.resolve();
            getRuntime(channelId).unseenKeys = 0;
            return makeGroupKey(channelId, [userId, ...Object.keys(getLocks(channelId, userIds))], next?.head && next).then(() => settle(channelId)).then(() => {
                if (!getRecord(channelId).group?.isSecure) throw new Error("The group key isn't in the chat");
            });
        });
    };

    /** Members that somebody else let in, and that the user has no key with yet */
    const getStrangers = (channelId: string): string[] => {
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        const { current, next, pairs, proofKeys } = getGroup(channelId);
        if (!current || next) return [];
        const isBusy = (memberId: string) => {
            const { dm, proofs, waiting, startedAt = 0 } = pairs[memberId] ?? {};
            const init = dm?.pending && isFresh(dm.pending.base) ? proofs[toHex(hashInit(dm.pending.init))] : undefined;
            return waiting || dm?.offer || dm?.ready || init && proofKeys.includes(init) && now() - startedAt < RESTART_MS;
        };
        const strangers = current.allowedIds.filter(id => userIds.includes(id) && !getLock(channelId, id) && !getSecureDm(channelId, id));
        const free = strangers.filter(id => !isBusy(id));
        return free.slice(0, Math.max(MAX_INTRODUCTIONS - strangers.length + free.length, 0));
    };

    const introduce = (channelId: string) => {
        const { keyId } = getGroup(channelId).current ?? {};
        const strangers = getStrangers(channelId);
        if (!keyId || !strangers.length) return;
        for (const memberId of strangers) {
            const { proofs, dm: before } = getPair(channelId, memberId);
            const dm = start(before, getPairChat(channelId, memberId), random);
            setPair(channelId, memberId, { dm, startedAt: now(), proofs: lastOf({ ...proofs, [toHex(hashInit(dm.pending!.init))]: keyId }, MAX_PROOFS) });
        }
        return save(channelId).then(() => flush(channelId));
    };

    const shareHistory = (channelId: string): Promise<unknown> | undefined => {
        const { current, next, changes, keys } = getGroup(channelId);
        if (!current || next || isInFlight(channelId, Type.GroupHistory)) return;
        const found = Object.entries(changes).find(([memberId, { keyId, withHistory, isShared }]) => keyId === current.keyId && withHistory && !isShared && getLock(channelId, memberId));
        if (!found) return;
        const [memberId, change] = found;
        const older = keys.filter(({ until }) => until);
        if (!older.length || !countAnswer(channelId, `history ${memberId} ${current.keyId}`, "0")) {
            setGroup(channelId, { changes: { ...changes, [memberId]: { ...change, isShared: true } } });
            return save(channelId).then(() => shareHistory(channelId));
        }
        return save(channelId).then(() => post(channelId, createHistory(channelId, userId, memberId, getLock(channelId, memberId)!, older, random)));
    };

    /** Makes what the user decided about members part of the chat, also if somebody else made a key that doesn't know about it */
    const applyChanges = (channelId: string): Promise<unknown> | undefined => {
        const channel = platform.getChannel(channelId);
        if (!channel?.isGroup || !has(records[channelId]?.group?.changes ?? {}) || isInFlight(channelId, Type.GroupKey)) return;
        const allowed = getNewList(channelId, channel.userIds);
        const isOpen = getReadyChanges(channelId).length > 0;
        if (isOpen && (!allowed || getRuntime(channelId).unseenKeys >= MAX_UNSEEN_POSTS)) return;
        return Promise.resolve(isOpen ? makeGroupKey(channelId, allowed!) : shareHistory(channelId)).catch(error => {
            platform.onError(error);
            retryLater(channelId);
        });
    };

    const decideMember = (channelId: string, memberId: string, getChange: () => Change) => {
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        return Promise.all(userIds.map(syncDm)).then(() => enqueue(channelId, () => syncNow(channelId).then(() => {
            const { current, next } = getGroup(channelId);
            if (!current || next) throw new Error("The user isn't in this group");
            const change = getChange();
            getRuntime(channelId).unseenKeys = 0;
            setGroup(channelId, { changes: { ...getGroup(channelId).changes, [memberId]: change } });
            return save(channelId).then(() => flush(channelId)).then(() => applyChanges(channelId));
        })));
    };

    /**
     * Nobody has to be online for this: the wish to join has a public key, and the answer to it is enough to lock the group key.
     * wish is the one that the user saw, because another one could come from somebody else
     */
    const letIn = (channelId: string, memberId: string, withHistory: boolean, wish = getGroup(channelId).asked[memberId]?.hash) => decideMember(channelId, memberId, () => {
        const { asked: { [memberId]: asked } } = getGroup(channelId);
        if (asked?.hash !== wish) throw new Error("They asked again in the meantime");
        if (asked && !asked.hasKey) {
            const chat = getPairChat(channelId, memberId);
            let { state } = handle(getState(channelId, memberId), chat, { id: asked.messageId, senderId: memberId, text: toText(asked.init) }, now(), random);
            if (state.offer?.kind === "new" && state.offer.hash === asked.hash) state = accept(state, chat, state.offer, now(), random);
            setPair(channelId, memberId, { dm: state, replacesDm: getSecureDm(channelId, memberId)?.dm.session!.keyId });
        } else if (!getLock(channelId, memberId)) {
            throw new Error("There is no key with this member");
        }
        return { isLetIn: true, withHistory };
    });

    // What the user sees

    const getExchange = (channelId: string, memberId: string): Member["exchange"] => {
        const secure = getSecureDm(channelId, memberId);
        if (secure) return { channelId: secure.id, dm: secure.dm };
        const pair = getRecord(channelId).group?.pairs[memberId];
        return pair && { channelId, partnerId: memberId, dm: pair.dm };
    };

    const getMemberState = (channelId: string, memberId: string): MemberState => {
        const { current, next, changes, asked, withPlugin, legacyIds = [] } = getGroup(channelId);
        const change = changes[memberId];
        const isIn = (next?.allowedIds ?? current?.allowedIds ?? legacyIds).includes(memberId);
        const dmId = platform.getDm(memberId);
        if (change && !change.keyId) return change.isLetIn ? "joining" : "leaving";
        if (asked[memberId] && !asked[memberId].isIgnored) return !asked[memberId].hasKey && (isIn || getMemberDm(channelId, memberId).session) ? "asks-again" : "asks";
        if (isIn) return getLock(channelId, memberId) && getExchange(channelId, memberId)?.dm.isVerified ? "verified" : "in";
        if (asked[memberId]) return "ignored";
        return withPlugin.includes(memberId) || getLock(channelId, memberId) || dmId && records[dmId]?.hasPlugin ? "plugin" : "none";
    };

    /** They didn't confirm the answer to their wish to join yet */
    const isWaiting = (channelId: string, memberId: string) => {
        const { session, replies = {} } = getExchange(channelId, memberId)?.dm ?? {};
        return !session && Object.values(replies).some(({ isMine, isPosted, isDeclined, isReplaced }) => isMine && isPosted && !isDeclined && !isReplaced);
    };

    const getGroupState = (channelId: string): GroupView["state"] => {
        const { isSecure, current, next, linked, legacyIds } = getGroup(channelId);
        if (!isSecure) return "none";
        if (!next) return current || legacyIds ? "in" : linked ? "no-copy" : "lost";
        if (!next.allowedIds) return current ? "no-copy" : "out";
        if (!next.allowedIds.includes(userId)) return current ? "removed" : "out";
        return current || has(getLocks(channelId, next.allowedIds)) ? "no-copy" : "lost";
    };

    const getGroupView = (channelId: string): GroupView => {
        const { join, joinedAt, asked, current, next, other } = getGroup(channelId);
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        return {
            state: getGroupState(channelId),
            hasAsked: join !== undefined && joinedAt === undefined,
            otherId: other && userIds.includes(other.id) ? other.id : undefined,
            members: userIds.map(id => ({
                id,
                state: getMemberState(channelId, id),
                exchange: getExchange(channelId, id),
                canLetIn: current !== undefined && !next && (asked[id]?.hasKey === false || getLock(channelId, id) !== undefined),
                wish: asked[id]?.hash,
                isWaiting: isWaiting(channelId, id)
            }))
        };
    };

    const getAttention = (channelId: string) => {
        const { dm, group } = getRecord(channelId);
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        const canAnswer = group?.current !== undefined && !group.next;
        return {
            count: canAnswer ? userIds.filter(id => group.asked[id] && !group.asked[id].isIgnored && !(group.changes[id] && !group.changes[id].keyId)).length : 0,
            hasWarning: dm?.offer !== undefined || group?.isSecure === true && userIds.some(id => getExchange(channelId, id)?.dm.offer !== undefined)
        };
    };

    /** Finds what came in chats that this device doesn't know yet, for example a group that was encrypted while Discord was closed */
    const checkNewChats = (): Promise<unknown> => {
        const oldest = toSnowflake(now() - NEW_CHAT_MS);
        const since = checked && isAfter(checked, oldest) ? checked : oldest;
        const found = platform.getChannelIds().flatMap(id => {
            const last = platform.getChannel(id)?.lastMessageId;
            return last && !records[id] && isAfter(last, since) && live.get(id) !== last ? [{ id, last }] : [];
        }).slice(0, MAX_NEW_CHATS);
        if (!found.length || isStopped) return Promise.resolve();
        const newest = found.reduce((id, { last }) => isAfter(last, id) ? last : id, since);
        return inOrder(found, ({ id }) => sync(id).then(() => platform.wait(SETTLE_MS))).then(() => {
            if (isStopped) return;
            checked = newest;
            return saveAccount();
        });
    };

    /** Whether somebody writes with a key that this device should have */
    const isNewKey = ({ dm, group }: ChatRecord, text: string) => {
        const message = parse(text);
        if (message?.type !== Type.Text) return false;
        const { keyId, epoch } = readText(message.bytes);
        if (dm) return Object.values(dm.replies).some(({ session }) => session.keyId === keyId);
        return group?.current !== undefined && epoch > group.current.epoch && !group.seen.includes(keyId);
    };

    /** The key to send with. It makes sure that the chat is up to date, and starts a new exchange if it is time for one */
    const prepareSend = (channelId: string): Promise<SendKey> => {
        const runtime = getRuntime(channelId);
        const channel = platform.getChannel(channelId);
        if (!channel) return isSecure(channelId) ? Promise.reject(new Error("This chat isn't loaded")) : Promise.resolve(undefined);
        if (!records[channelId] && !runtime.isScheduled && !runtime.isSyncing) return Promise.resolve(undefined);
        return enqueue(channelId, () => (runtime.isSynced && !runtime.isScheduled ? Promise.resolve() : syncNow(channelId)).then((): SendKey | Promise<SendKey> => {
            if (channel.isGroup) {
                runtime.unseenKeys = 0;
                return getRecord(channelId).group?.isSecure ? prepareGroup(channelId) : undefined;
            }
            return getDmSendKey(channelId);
        }).then(key => {
            if (isStopped) throw new Error("Stopped");
            if (typeof key !== "object") return key;
            const isDue = !channel.isGroup && shouldRotate(getState(channelId), now());
            // The message doesn't have to wait for this
            if (isDue) inBackground(enqueue(channelId, () => rotateIfDue(channelId)));
            if (channel.isGroup && getStrangers(channelId).length) inBackground(enqueue(channelId, () => introduce(channelId)));
            return key;
        }));
    };

    // Reading messages

    const getKey = (channelId: string, keyId: string, time: number) => {
        const { dm, group } = getRecord(channelId);
        if (dm) return findKey(dm, keyId, time);
        const key = group?.keys.find(it => it.keyId === keyId);
        return key && { key, sharedBy: key.sharedBy, isOutdated: key.until > 0 && time > key.until + WRONG_TIME_MS };
    };

    /** time is when it was sent or last edited. Returns undefined if the text isn't a message of this version */
    const read = (channelId: string, { id, senderId, text }: RawMessage, time: number): ReadResult | undefined => {
        const message = parse(text);
        if (!message) return;
        if (message.type >= 0x10) return { kind: "hidden" };
        if (message.type !== Type.Text) return { kind: "newer" };
        try {
            const { keyId, epoch, sealed } = readText(message.bytes);
            const found: { key: MessageKey; isOutdated: boolean; sharedBy?: string; } | undefined = getKey(channelId, keyId, time);
            if (!found) return { kind: "missing" };
            const result = decryptText(message.bytes, found.key, { channelId, senderId }, id);

            const nonce = toHex(sealed.slice(0, 12));
            const first = nonces.get(nonce);
            // Own messages have another id until they are sent
            const isCopy = senderId !== userId && first !== undefined && isAfter(id, first);
            if (!first || isAfter(first, id)) nonces.set(nonce, id);
            if (nonces.size > MAX_NONCES) nonces.delete(nonces.keys().next().value!);
            return { kind: "text", ...result, epoch, keyId, isOutdated: found.isOutdated, isWrongTime: Math.abs(time - result.time) > WRONG_TIME_MS, isCopy, sharedBy: found.sharedBy };
        } catch {
            return { kind: "invalid" };
        }
    };

    /** What is needed to decrypt a file, or "missing". Returns undefined if it isn't of this version */
    const openFile = (channelId: string, senderId: string, head: Uint8Array, time: number) => {
        const header = readFileHeader(head);
        if (!header) return;
        const found: { key: MessageKey; isOutdated: boolean; sharedBy?: string; } | undefined = getKey(channelId, header.keyId, time);
        return found ? { ...startFile(found.key, { channelId, senderId }), epoch: header.epoch, isOutdated: found.isOutdated, sharedBy: found.sharedBy } : "missing";
    };

    // Own devices

    const saveAccount = () => platform.save(ACCOUNT, { linkKey, checked });
    const setLinkKey = (key: Uint8Array) => {
        linkKey = key;
        return saveAccount();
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
            if (!group?.isSecure) return [];
            const pairs = Object.entries(group.pairs).filter(([, pair]) => pair.dm.isSecure).map(([partnerId, pair]) => ({ channelId, partnerId, entries: getEntries(pair.dm) }));
            return [{ channelId, partnerId: "0", entries: getGroupEntries(group) }, ...pairs];
        })
    });

    const toEntry = ({ epoch, keyId, secret, until, sharedBy }: GroupKey): Entry =>
        ({ kind: EntryKind.ReadOnly, isVerified: false, isShared: sharedBy !== undefined, epoch, keyId, previous: NO_KEY_ID, until: until || now(), secret });

    const getGroupEntries = ({ keys, current, next }: GroupChat): Entry[] => [
        ...keys.map(toEntry),
        ...current && !next ? [{ kind: EntryKind.Group, isVerified: false, epoch: current.epoch, keyId: current.keyId, previous: NO_KEY_ID, until: 0, secret: current.key }] : []
    ];

    const postGroupKeys = (channelId: string) => {
        const { group } = getRecord(channelId);
        if (!group?.keys.length || !linkKey) return;
        return post(channelId, createDevicesMessage(linkKey, userId, channelId, getGroupEntries(group).slice(-MAX_ENTRIES), random));
    };

    /** Takes the keys of QR codes or a backup. The user has to agree to this first */
    const importTransfer = (transfer: Transfer) => {
        if (transfer.userId !== userId) return Promise.reject(new Error("These keys are from another account"));
        const isBackup = !transfer.linkKey;
        const known = new Set(transfer.chats.flatMap(({ channelId, entries }) => entries.map(({ keyId }) => `${channelId} ${keyId}`)));
        return (transfer.linkKey ? setLinkKey(transfer.linkKey) : Promise.resolve()).then(() => Promise.all(transfer.chats.map(chat => enqueue(chat.channelId, () => {
            const { channelId, partnerId, entries } = chat;
            // What came before is part of the transfer. The other device's clock can be ahead, and then messages would be skipped
            const { lastMessageId } = platform.getChannel(channelId) ?? {};
            const until = toSnowflake(Math.min(transfer.time, now()));
            const cursor = lastMessageId && isAfter(until, lastMessageId) ? lastMessageId : until;
            const isNew = !records[channelId];
            if (isNew) setRecord(channelId, { cursor });
            if (partnerId === "0") {
                // Who wants to join isn't part of it
                if (isNew && !isBackup) setRecord(channelId, { cursor: toSnowflake(getTime(cursor) - CATCH_UP_MS), group: { ...createGroup(), importedUntil: cursor } });
                // An old backup would bring back an old key
                addLinkedKeys(channelId, isBackup ? entries.filter(({ kind }) => kind !== EntryKind.Group) : entries);
            } else {
                const memberId = isPairOf(transfer, chat) ? partnerId : undefined;
                const before = getState(channelId, memberId);
                const { state, events } = (isBackup ? restoreBackup : handleDeviceKeys)(before, entries, transfer.time, now());
                setState(channelId, state, memberId);
                (memberId ? onPairEvents : onEvents)(channelId, partnerId, before.session !== undefined, events);
            }
            return save(channelId);
        })))).then(() => {
            const isMissing = (channelId: string, keys: { keyId: string; }[]) => !isBackup && keys.some(({ keyId }) => !known.has(`${channelId} ${keyId}`));
            for (const [channelId, { dm, group }] of Object.entries(records)) {
                const share = (memberId?: string) => inBackground(enqueue(channelId, () => changeDm(channelId, (state, chat) => shareKeys(state, chat, random), memberId)));
                if (dm && isMissing(channelId, getEntries(dm))) share();
                if (group && isMissing(channelId, group.keys)) inBackground(enqueue(channelId, () => postGroupKeys(channelId)));
                Object.entries(group?.pairs ?? {}).filter(([, pair]) => isMissing(channelId, getEntries(pair.dm))).forEach(([memberId]) => share(memberId));
            }
            // A key from a backup is replaced right away
            Array.from(new Set(transfer.chats.map(({ channelId }) => channelId))).forEach(channelId => inBackground(sync(channelId).then(() => {
                const memberIds = isGroup(channelId) ? Object.keys(getGroup(channelId).pairs) : [undefined];
                return inOrder(memberIds.filter(memberId => getState(channelId, memberId).isRestored), memberId => enqueue(channelId, () => rotateIfDue(channelId, memberId)));
            })));
        });
    };

    /** Other devices can read everything until all keys were replaced */
    const unlinkDevices = () => setLinkKey(random(32)).then(() => Promise.all(Object.keys(records).map(channelId => enqueue(channelId, () => {
        const { dm, group } = getRecord(channelId);
        const getUnsafe = ({ session, replies, ready }: DmState) =>
            session && [session, ...Object.values(replies).map(reply => reply.session), ...ready ? [ready.session] : []].map(({ keyId }) => keyId);
        if (dm?.session) setRecord(channelId, { unsafe: getUnsafe(dm) });
        if (group) {
            setGroup(channelId, { isStale: true });
            Object.entries(group.pairs).forEach(([memberId, pair]) => setPair(channelId, memberId, { unsafe: getUnsafe(pair.dm) }));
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
            // Somebody started while Discord was closed, and this chat wasn't checked because that was long ago
            if (!records[channelId] && !getRuntime(channelId).isSynced && messages.some(({ text }) => isHidden(text))) scheduleSync(channelId);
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
            live.set(channelId, id);
            if (!message && !record) return;
            if (record && senderId !== userId) {
                setRecord(channelId, { active: id });
                noteActive(channelId, { id, senderId, text });
                if (!message || message.type < 0x10) count(channelId);
                if (runtime.isSynced) inBackground(Promise.resolve(ask(channelId)));
            }
            if (message && (message.type >= 0x10 || record && isNewKey(record, text))) {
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
            if (isPostedHere(channelId, messageId)) inBackground(enqueue(channelId, () => repost(channelId, [messageId])));
        },

        /** Call this after each connection, because messages could have been missed */
        onConnected() {
            runtimes.forEach(runtime => {
                runtime.isSynced = false;
                runtime.failures = 0;
                runtime.posts.clear();
                runtime.unseenKeys = 0;
            });
            const changed = Object.keys(records).filter(channelId => {
                const { lastMessageId } = platform.getChannel(channelId) ?? {};
                const { unsafe, group } = records[channelId];
                const isOpen = group !== undefined && (group.next !== undefined || Object.values(group.pairs).some(pair => pair.unsafe) || Object.values(group.changes).some(change => !change.keyId));
                if (unsafe || isOpen || getTexts(channelId).length) return true;
                return lastMessageId !== undefined && isAfter(lastMessageId, records[channelId].cursor);
            });
            return inOrder(changed, channelId => sync(channelId).catch(platform.onError)).then(() => { inBackground(checkNewChats()); });
        },

        start(channelId: string): Promise<unknown> {
            if (!platform.getChannel(channelId)?.isGroup) return decide(channelId, (state, chat) => state.ready ? state : start(state, chat, random));
            const wasSecure = isSecure(channelId);
            return enqueue(channelId, () => syncNow(channelId).then(() => startGroup(channelId, wasSecure)));
        },
        /** memberId is for the keys that are only for this group, see Member.exchange */
        accept: (channelId: string, offer: Offer, memberId?: string) => decide(channelId, (state, chat) => accept(state, chat, offer, now(), random), memberId),
        /** offer is what the user saw, if there was one */
        decline: (channelId: string, offer: Offer | undefined, memberId?: string) => decide(channelId, state => state.offer === offer ? decline(state) : state, memberId),
        verify: (channelId: string, keyId: string, memberId?: string) => decide(channelId, (state, chat) => {
            const next = verify(state, keyId);
            return next === state ? state : shareKeys(next, chat, random);
        }, memberId),

        getGroupView,
        /** How many people wait for the user's answer in this chat, and whether there is a warning */
        getAttention,
        letIn,
        ignore: (channelId: string, memberId: string) => enqueue(channelId, () => {
            const { asked } = getGroup(channelId);
            if (!asked[memberId]) return;
            setGroup(channelId, { asked: { ...asked, [memberId]: { ...asked[memberId], isIgnored: true } } });
            return save(channelId);
        }),
        /** They keep what they could read before */
        removeMember: (channelId: string, memberId: string) => decideMember(channelId, memberId, () => ({ isLetIn: false })),
        /** Only needed if this device was removed or lost its keys. Otherwise this happens by itself */
        askToJoin: (channelId: string) => enqueue(channelId, () => syncNow(channelId).then(() => {
            makeJoin(channelId, true);
            return save(channelId).then(() => flush(channelId));
        })),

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
