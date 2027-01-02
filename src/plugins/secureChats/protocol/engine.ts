/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Connects the protocol to a chat app: loads what was missed, saves, posts and asks for what is missing

import { fromBase64, getTime, isEqual, toBase64, toHex, toSnowflake } from "./bytes";
import { Random } from "./crypto";
import { createDevicesMessage, Entry, EntryKind, isPairOf, MAX_ENTRIES, openDevicesMessage, Transfer } from "./devices";
import { accept, confirmByUse, createState, decline, DmEvent, DmState, findKey, getEntries, getLockKey, getNextKeys, getOutbox, getRequests, getSendKey, handle, handleDeleted, handleDeviceKeys, Offer, offerDevice, offerPrevious, offerReply, restoreBackup, rotate, ROTATE_AFTER_MESSAGES, ROTATE_AFTER_MS, shareKeys, shouldRotate, start, verify } from "./dm";
import { addGroupKeys, addId, addSharedKeys, canFollow, Change, checkProof, chooseChat, COPY_WAIT_MS, createGroup, createGroupKey, createHistory, createJoin, createPair, findChat, getAllowed, getList, getProvenInit, getReplaced, GroupChat, GroupKey, handleGroupKey, handleGroupShare, handleMoved, handleUnknownKey, hasJoinKey, isActive, isReader, isReplaced, MAX_MEMBERS, mustChoose, openGroupKey, openHistory, openLinkedKey, OtherChat, Pair, readGroupKey, readHistory, readJoin, readPair, shareGroupKey, stayInChat, stopReading, updateLacking, upgradeGroup } from "./group";
import { acceptReply, Chat, createInit, createReply, hashInit, isFresh, NO_KEY_ID, readInit, readReply } from "./handshake";
import { createRequest, decryptText, encryptText, hexToBytes, isHidden, MessageKey, parse, readFileHeader, readRequest, readText, startFile, toText, Type, Wanted } from "./messages";
import { RawMessage } from "./raw";
import { shorten } from "./short";

export type { RawMessage };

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
/** Waiting for a copy normally ends by itself. After this the user can ask to be let in again */
const ASK_AGAIN_MS = 60 * 60 * 1000;
/** If nobody let the user in until then, maybe nobody has the key anymore */
const NO_ANSWER_MS = 24 * 60 * 60 * 1000;
/** The private keys of a wish to join are deleted after this, if nobody let the user in */
const MAX_JOIN_MS = 30 * 24 * 60 * 60 * 1000;
/** Replies of one member to a wish to join */
const MAX_JOIN_ANSWERS = 3;
/** How far back a device looks for the start of a secure chat in a group that it doesn't know yet */
const MAX_START_MESSAGES = 1000;
/** Chats that this device doesn't know yet are checked for what came while Discord was closed */
const MAX_NEW_CHATS = 25;
const NEW_CHAT_MS = 30 * 24 * 60 * 60 * 1000;
/** Old keys in QR codes. More would take too long to scan */
const MAX_QR_KEYS = 400;
/** A linked device that has no key yet finds one in the messages of this time, because keys are replaced every week */
const CATCH_UP_MS = ROTATE_AFTER_MS + 24 * 60 * 60 * 1000;
/** When messages got a short form. Older versions skip those, so after an update this device reads everything since then again */
const SHORT_SINCE = toSnowflake(Date.UTC(2027, 0, 2));
export const WRONG_TIME_MS = 10 * 60 * 1000;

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
    /** The oldest messages after an id, or the newest ones without one. With before: the newest ones before that id */
    fetch(channelId: string, after: string | undefined, limit: number, before?: string): Promise<RawMessage[]>;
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
    /** Groups without a secure chat up to these messages */
    searched?: Record<string, string>;
}

export interface ChatRecord {
    dm?: DmState;
    /** Of a 1:1 chat. Discord doesn't know it anymore if the user closed the DM */
    partnerId?: string;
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
    /** Not in what older versions saved */
    readsShort?: boolean;
    /** Somebody wrote with this key, and it isn't known yet whether this device just missed it */
    unknownKeyId?: string;
}

/** What is done in a chat right now. part is from 0 to 1, and undefined if nobody knows how much there is */
export interface Progress {
    /** "older": messages that whoever let the user in shared */
    step: "reading" | "creating" | "checking" | "older";
    part?: number;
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
    /** Waits for other members that could make a key without somebody who left */
    isReplacing: boolean;
    /** Looks for a secure chat even if the last messages have nothing of one */
    isSearching: boolean;
    isSearched: boolean;
    /** It was only read because the user opened it, and there was nothing new. What may have to be posted waits until the user sends something */
    isUnfinished: boolean;
    /** The keys of the only secure chat in a group that is seen for the first time, see findChat */
    start?: string[];
    progress?: Progress;
}

/**
 * Nothing can be sent with any of these texts. "blocked": the user has to decide something first.
 * "not-let-in": somebody has to let the user in. "no-copy": others were asked for the newest key
 */
export type SendKey = MessageKey | "blocked" | "not-let-in" | "no-copy" | undefined;

export type MemberState =
    | "verified" | "in"
    /** Somebody says that they are in, but this device can't check that */
    | "listed"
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
    /** Whether this device can lock something for them. Somebody else can have let them in */
    isConnected: boolean;
    /** An unlinked device has the key with them. They get nothing before there is a new one, which needs both to be online */
    isUnsafe: boolean;
    /** The code of the exchange is that of the key that group keys are locked with for them. Otherwise comparing it says nothing */
    canCompare: boolean;
}

export interface GroupView {
    /**
     * "out": somebody has to let the user in. "removed": and it was somebody's decision. "no-copy": the newest key is on its way. "lost": the user is in, but not with this device.
     * "choose": the user is in, but one of the others may be what this chat became, so the user has to stay in this one or go there
     */
    state: "none" | "in" | "out" | "removed" | "no-copy" | "lost" | "choose";
    /** Whether the user can ask to be let in (again) */
    canAsk: boolean;
    /** The user's wish to join is in the chat */
    hasAsked: boolean;
    /** Whether it is clear which secure chat the user follows. Otherwise there are several or its start is missing, and the user has to choose one */
    hasChat: boolean;
    /** Whether the user can start another one instead of joining, because they are in none or nobody answers */
    canStart: boolean;
    /** Other secure chats in this group, see askToJoin. memberIds: who is in there, but only according to makerId */
    others: { id: string; makerId: string; memberIds: string[]; }[];
    /** Who can read the chat that the user follows, whatever else they asked for */
    memberIds: string[];
    members: Member[];
}

/** The user is alone in their chat, and others are in another one */
export const isSplit = ({ state, memberIds, others }: GroupView) => state === "in" && memberIds.length === 1 && others.length > 0;

export type ReadResult =
    | { kind: "text"; text: string; time: number; epoch: number; keyId: string; isOutdated: boolean; isWrongTime: boolean; isCopy: boolean; sharedBy?: string; }
    /** wait: this device is still looking for the key ("soon"), or somebody else has to be online to send it */
    | { kind: "missing"; wait?: "soon" | "others"; }
    | { kind: "invalid" | "newer" | "hidden"; };

export const ACCOUNT = "account";

/** The user let somebody in, but saw another wish to join than the newest one. That could come from somebody else */
export const ASKED_AGAIN = "They asked again in the meantime";

/** Hidden messages that were edited don't count, see RawMessage */
const parseRaw = ({ text, isEdited }: RawMessage) => {
    const message = parse(text);
    return isEdited && message && message.type >= 0x10 ? undefined : message;
};
const isAfter = (a: string, b: string | undefined) => b === undefined || BigInt(a) > BigInt(b);
const lastOf = <T>(record: Record<string, T>, count: number) => Object.fromEntries(Object.entries(record).slice(-count));
const has = (record: object) => Object.keys(record).length > 0;
const inOrder = <T>(items: T[], action: (item: T) => unknown): Promise<unknown> =>
    items.reduce<Promise<unknown>>((done, item) => done.then(() => action(item)), Promise.resolve());

export function createEngine(platform: Platform, userId: string, account: Account, saved: Record<string, ChatRecord>) {
    const { random, now } = platform;
    const records: Record<string, ChatRecord> = Object.fromEntries(Object.entries(saved).map(([id, old]) => {
        const isSkipped = !old.readsShort && old.cursor !== undefined && isAfter(old.cursor, SHORT_SINCE);
        const record = { ...old, readsShort: true, cursor: isSkipped ? SHORT_SINCE : old.cursor };
        if (!record.group) return [id, record];
        const group = upgradeGroup(record.group, userId);
        // Version 1.1 didn't notice who left and came back
        const cursor = record.cursor && group.legacyIds && toSnowflake(getTime(record.cursor) - CATCH_UP_MS);
        return [id, { ...record, group, cursor: cursor || record.cursor }];
    }));
    /** The last message of each chat that came while this was running */
    const live = new Map<string, string>();
    const runtimes = new Map<string, Runtime>();
    const listeners = new Set<() => void>();
    const nonces = new Map<string, string>();
    /** Shared keys that fit a message */
    const proven = new WeakSet<Uint8Array>();
    /** Keys of messages that weren't in a chat after all of it was read */
    const lost = new Set<string>();
    let { linkKey, checked, searched = {} } = account;
    let isStopped = false;
    let hasConnected = false;

    const getRuntime = (channelId: string): Runtime => {
        let runtime = runtimes.get(channelId);
        if (!runtime) runtimes.set(channelId, runtime = { queue: Promise.resolve(), isSynced: false, isScheduled: false, isSyncing: false, isChecking: false, failures: 0, posts: new Map(), inFlight: new Map(), unseenKeys: 0, isSharing: false, isReplacing: false, isSearching: false, isSearched: false, isUnfinished: false });
        return runtime;
    };
    const getRecord = (channelId: string): ChatRecord => records[channelId] ?? { posted: {}, requests: {}, readsShort: true };
    const getUserIds = (channelId: string) => [...platform.getChannel(channelId)?.userIds ?? [], userId];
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
    /** Also if the user closed the DM, otherwise a changed key would look like a new person in groups */
    const getDm = (partnerId: string) => platform.getDm(partnerId) ?? Object.keys(records).find(id => records[id].dm && records[id].partnerId === partnerId);
    const isGroup = (channelId: string) => platform.getChannel(channelId)?.isGroup ?? records[channelId]?.group !== undefined;

    // Another engine can have the same keys after this one was stopped
    const save = (channelId: string): Promise<unknown> => {
        if (isStopped) return Promise.reject(new Error("Stopped"));
        const channel = platform.getChannel(channelId);
        if (channel && !channel.isGroup) setRecord(channelId, { partnerId: channel.userIds[0] });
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

    const setProgress = (channelId: string, progress: Progress | undefined) => {
        getRuntime(channelId).progress = progress;
        listeners.forEach(listener => listener());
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
        Object.keys(records).filter(id => records[id].group?.pairs[partnerId] && endReplaced(id, partnerId)).forEach(id => scheduleSync(id));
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

    const getDmKeyId = (memberId: string) => {
        const id = getDm(memberId);
        return id ? records[id]?.dm?.session?.keyId : undefined;
    };

    /**
     * Once the 1:1 chat starts from the beginning, it counts again instead of the key that replaced it here. Whoever had that one may not have the next group key.
     * If whoever has the replaced key only goes on with it, the user has to decide who of the two is real
     */
    const endReplaced = (channelId: string, memberId: string) => {
        const { replacesDm, dm } = getPair(channelId, memberId);
        const dmId = getDm(memberId);
        const session = dmId ? records[dmId]?.dm?.session : undefined;
        if (!replacesDm || !session || replacesDm === session.keyId || dm.offer) return false;
        const isReal = isFresh(session.base) || !getLockKey(dm);
        setPair(channelId, memberId, isReal ? { replacesDm: undefined } : { replacesDm: session.keyId, dm: { ...dm, offer: { kind: "previous", session } } });
        if (!isReal) onPairEvents(channelId, memberId, true, ["warning"]);
        setGroup(channelId, { isStale: true });
        return true;
    };

    /** The 1:1 chat with a member, if it has a key. Then only that one counts, otherwise its warnings could be avoided in a group */
    const getSecureDm = (channelId: string, memberId: string) => {
        const id = getDm(memberId);
        const dm = id ? records[id]?.dm : undefined;
        return dm?.session && !getPair(channelId, memberId).replacesDm ? { id: id!, dm } : undefined;
    };

    const getMemberDm = (channelId: string, memberId: string) => getSecureDm(channelId, memberId)?.dm ?? getState(channelId, memberId);

    /** The key with a member that counts here, and whether an unlinked device has it */
    const getMemberKey = (channelId: string, memberId: string) => {
        const secure = getSecureDm(channelId, memberId);
        const key = secure ? getSendKey(secure.dm) : getLockKey(getState(channelId, memberId));
        const { unsafe = [] } = secure ? records[secure.id] : getPair(channelId, memberId);
        return typeof key === "object" ? { key, isUnsafe: unsafe.includes(key.keyId) } : undefined;
    };

    /** The key that group keys are locked with for a member */
    const getLock = (channelId: string, memberId: string): MessageKey | undefined => {
        const found = getMemberKey(channelId, memberId);
        return found?.isUnsafe ? undefined : found?.key;
    };

    /** The keys that a member can have if they are still the same person on the same device. Nothing that was given up */
    const getSharedKeys = (channelId: string, memberId: string) => {
        const found = getMemberKey(channelId, memberId);
        return found ? [found.key, ...getNextKeys(getMemberDm(channelId, memberId), found.key)] : [];
    };

    const getLocks = (channelId: string, memberIds: string[]) => {
        const locks: Record<string, MessageKey> = {};
        for (const id of memberIds) {
            const key = id === userId ? undefined : getLock(channelId, id);
            if (key) locks[id] = key;
        }
        return locks;
    };

    /**
     * What a member answered to the user's wish to join. Discord can make that up, so it is only good for the group key that lets the user in.
     * After that the wish is over, and everybody else has to show a proof
     */
    const getJoinAnswers = (channelId: string, memberId: string) => {
        const { pending = [], answers = [] } = getGroup(channelId).join ?? {};
        return answers.filter(answer => answer.memberId === memberId).flatMap(({ id, text }) => {
            const { bytes } = parse(text)!;
            const initHash = toHex(readReply(bytes).initHash);
            const answered = pending.find(({ init }) => toHex(hashInit(init)) === initHash);
            const key = answered && acceptReply(getPairChat(channelId, memberId), undefined, answered, bytes);
            return key ? [{ id, text, key, pending: answered }] : [];
        });
    };

    const findDmKey = (channelId: string, time: number) => (memberId: string, keyId: string) => {
        const current = getLock(channelId, memberId);
        if (current?.keyId === keyId) return { key: current, isCurrent: true };
        const answer = getSecureDm(channelId, memberId) ? undefined : getJoinAnswers(channelId, memberId).find(({ key }) => key.keyId === keyId);
        if (answer) return { key: answer.key, isCurrent: true };
        const dmId = getDm(memberId);
        const states = [dmId ? records[dmId]?.dm : undefined, getState(channelId, memberId)];
        // Not with one that was replaced before this, or that the user didn't accept: somebody else could have it
        const found = states.map(state => state && findKey(state, keyId, time)).find(it => it && !it.isOutdated);
        return found && { key: found.key, isCurrent: false };
    };

    /** The user has this group key from the member, so the key of the two that it was locked with is real too */
    const confirmMember = (channelId: string, memberId: string, lock: string, messageId: string, answer?: ReturnType<typeof getJoinAnswers>[number]) => {
        const before = getState(channelId, memberId);
        const chat = getPairChat(channelId, memberId);
        const { state, events } = answer
            ? handle({ ...before, pending: { ...answer.pending, isPosted: true } }, chat, { id: answer.id, senderId: memberId, text: answer.text }, now(), random)
            : confirmByUse(before, chat, lock, messageId, now(), random);
        if (state === before) return;
        setPair(channelId, memberId, { dm: state });
        onPairEvents(channelId, memberId, before.session !== undefined, events);
    };

    /** A member or another device of the user showed that they use this key. Until the user decided, this device locks nothing for them, so neither key gets the next group key from here */
    const noticeKey = (channelId: string, memberId: string, keyId: string, offer: typeof offerPrevious) => {
        if (getSecureDm(channelId, memberId)) return;
        const { state: dm, events } = offer(getState(channelId, memberId), keyId);
        if (!events.length) return;
        setPair(channelId, memberId, { dm });
        setGroup(channelId, { isStale: true });
        onPairEvents(channelId, memberId, true, events);
    };

    /** isChosen: the user chose the chat of this key, which was in the chat before */
    const handleGroupKeyMessage = (channelId: string, { id, senderId, text }: RawMessage, userIds: string[], isChosen = false) => {
        const { type, bytes } = parse(text)!;
        const message = readGroupKey(bytes, type, channelId, senderId);
        const { keyId, wraps } = message;
        const isShare = type === Type.GroupShare || isChosen;
        const runtime = getRuntime(channelId);
        const time = getTime(id);
        const made = getGroup(channelId).made.find(session => session.keyId === keyId);
        if (made) runtime.unseenKeys = 0;

        const lock = wraps.find(({ recipientId }) => recipientId === userId)?.dmKeyId;
        const answer = getJoinAnswers(channelId, senderId).find(({ key }) => key.keyId === lock);
        const opened = made ? { session: made, isCurrent: true } : openLinkedKey(getGroup(channelId), message) ?? openGroupKey(message, userId, findDmKey(channelId, time));
        const group = getGroup(channelId);
        const context = { userId, time, now: now(), message: { id, senderId, text }, userIds, start: runtime.start };
        const handled = (isShare ? handleGroupShare : handleGroupKey)(group, message, opened, context);
        const next = handled !== group || isShare ? updateLacking(handled, message, isShare && !isChosen) : group;
        if (next === group) return;
        const wasClear = getGroupState(channelId) !== "choose";
        setGroup(channelId, next);
        if (wasClear && getGroupState(channelId) === "choose") platform.onEvent(channelId, "warning", senderId);
        // Discord can repeat older messages, so this is only about a key that counts from now on
        const isNews = (next.next ?? next.current)?.keyId === keyId && (isShare || !group.seen.includes(keyId));
        if (isNews && senderId !== userId && lock && opened && !opened.isCurrent) noticeKey(channelId, senderId, lock, offerPrevious);
        if (isNews && senderId === userId && !made) wraps.forEach(({ recipientId, dmKeyId }) => noticeKey(channelId, recipientId, dmKeyId, offerDevice));
        if (!next.current || next.current === group.current) return;
        if (!group.current || !isReader(group, userId)) {
            // It could have been turned off for the time without a key
            if (getRecord(channelId).secureSince) platform.onEvent(channelId, "secured");
            if (group.join && !made) platform.onEvent(channelId, "let-in");
        }

        // The message with the confirmation may have been deleted, but this shows that they have the key
        if (senderId !== userId && lock && opened?.isCurrent && !getSecureDm(channelId, senderId)) confirmMember(channelId, senderId, lock, id, answer);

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
                const pending = group.join?.pending.find(it => toHex(hashInit(it.init)) === init);
                if (pair.proofs[init] ? !proofKeyId : !pending) return;
                if (pending && (pair.dm.session || pair.dm.ready)) {
                    const { state: dm, events } = offerReply(pair.dm, getPairChat(channelId, memberId), pending, bytes, random);
                    setPair(channelId, memberId, { dm });
                    return onPairEvents(channelId, memberId, true, events);
                }
                if (pending) {
                    const { join } = group;
                    const answers = [...join!.answers.filter(it => it.memberId === memberId), { memberId, id, text: toText(bytes) }].slice(-MAX_JOIN_ANSWERS);
                    return setGroup(channelId, { join: { ...join!, answers: [...join!.answers.filter(it => it.memberId !== memberId), ...answers] } });
                }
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
        // Throws if the public key is invalid, because then nobody could be let in with it
        createReply(getPairChat(channelId, senderId), undefined, readInit(init), random);
        setGroup(channelId, {
            seenJoins: [...group.seenJoins, hash].slice(-MAX_TRACKED * 2),
            // They gave up the one that they started, but the user still has to know about it
            others: group.others.filter(({ makerId, isUndecided }) => makerId !== senderId || isUndecided)
        });
        const hasKey = hasJoinKey(join, channelId, senderId, userId, getSharedKeys(channelId, senderId));
        const dmId = getPair(channelId, senderId).replacesDm && getDm(senderId);
        const dmKey = dmId ? records[dmId]?.dm?.session : undefined;
        const hasDmKey = dmKey && hasJoinKey(join, channelId, senderId, userId, [dmKey]) || undefined;
        const canAnswer = isActive(group, userId);
        // Then they only miss a copy. But if somebody else asked as them, this takes the place of that
        if (isReader(group, senderId) && hasKey && canAnswer && !group.asked[senderId]) return setGroup(channelId, { lacking: addId(group.lacking, senderId) });
        const { isIgnored, isAnnounced } = group.asked[senderId] ?? {};
        const isNews = canAnswer && !isIgnored && !isAnnounced;
        setGroup(channelId, { asked: { ...group.asked, [senderId]: { init, hash, messageId: id, hasKey, hasDmKey, isIgnored, isAnnounced: isAnnounced || isNews } } });
        if (isNews) platform.onEvent(channelId, "wants-in", senderId);
    };

    const isForUser = (bytes: Uint8Array) => {
        try {
            return readHistory(bytes).recipientId === userId;
        } catch {
            return false;
        }
    };

    const handleHistory = (channelId: string, { id, senderId }: RawMessage, bytes: Uint8Array) => {
        const history = readHistory(bytes);
        const group = getGroup(channelId);
        const { recipientId, dmKeyId } = history;
        if (senderId === userId) {
            const change = group.changes[recipientId];
            if (change) setGroup(channelId, { changes: { ...group.changes, [recipientId]: { ...change, isShared: true } } });
        } else if (recipientId === userId && group.current?.allowedIds.includes(senderId) && isReader(group, senderId)) {
            const found = findDmKey(channelId, getTime(id))(senderId, dmKeyId);
            if (found?.isCurrent) setGroup(channelId, addSharedKeys(group, openHistory(history, channelId, senderId, found.key)));
        }
    };

    const addLinkedKeys = (channelId: string, entries: Entry[]) => {
        const own = entries.find(({ kind }) => kind === EntryKind.Group);
        const before = getGroup(channelId);
        setGroup(channelId, addGroupKeys(before, ...entries.filter(({ kind }) => kind !== EntryKind.Group).map(toGroupKey)));
        const { current, next, linked, others } = before;
        // Discord can repeat an older message of the other device
        if (!own || isReplaced(before, own.keyId)) return;
        if (current && !next || linked?.keyId === own.keyId || next?.head && next.keyId !== own.keyId) return;
        setGroup(channelId, { linked: { keyId: own.keyId, key: own.secret } });
        const known = next?.head ? next : others.find(({ keyId }) => keyId === own.keyId);
        if (!known) return;
        const { keyId, epoch, head, creatorId, allowedIds, time } = known;
        const message = { keyId, epoch, head: head!, creatorId: creatorId!, allowedIds: allowedIds!, channelId, senderId: userId, replaces: NO_KEY_ID, wraps: [] };
        setGroup(channelId, handleGroupShare(getGroup(channelId), message, openLinkedKey(getGroup(channelId), message), { userId, time, now: now(), userIds: getUserIds(channelId) }));
    };

    const handleGroupMessage = (channelId: string, message: RawMessage, userIds: string[]): void => {
        const { id, senderId, movedIds } = message;
        const isKnown = getRecord(channelId).group !== undefined;
        if (isKnown && movedIds) return setGroup(channelId, handleMoved(getGroup(channelId), movedIds, userId, userIds));
        const parsed = parseRaw(message);
        if (!parsed) return;
        const { type, bytes } = parsed;
        const isOwn = senderId === userId;
        if (isKnown && !isOwn && userIds.includes(senderId)) setGroup(channelId, { withPlugin: addId(getGroup(channelId).withPlugin, senderId) });

        if (type === Type.GroupKey || type === Type.GroupShare) {
            handleGroupKeyMessage(channelId, message, userIds);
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
            if (!group.asked[senderId] || message.keyId !== group.current?.keyId || !isReader(group, senderId)) return;
            decryptText(bytes, group.current, { channelId, senderId }, id);
            forgetAsked(channelId, senderId);
        } else if (type === Type.Devices && isOwn && linkKey) {
            addLinkedKeys(channelId, openDevicesMessage(bytes, linkKey, userId, channelId));
        } else if (type === Type.Request) {
            const { wanted, id: wantedId } = readRequest(bytes);
            const group = getGroup(channelId);
            const isNewest = (group.next ?? group.current)?.keyId === toHex(wantedId);
            if (wanted === Wanted.GroupKey && !isOwn && isNewest && isReader(group, senderId)) setGroup(channelId, { lacking: addId(group.lacking, senderId) });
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
        const group = getGroup(channelId);
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        return isActive(group, userId) ? getLocks(channelId, group.lacking.filter(id => userIds.includes(id) && isReader(group, id))) : {};
    };

    const getShareName = ({ keyId }: { keyId: string; }, memberId: string) => `share ${keyId} ${memberId}`;
    /** Gives copies to those whose key the sender of the group key didn't know. Members wait for each other, so that only one does it */
    const shareCopies = (channelId: string) => {
        const runtime = getRuntime(channelId);
        const { current } = getGroup(channelId);
        if (!current || runtime.isSharing || !has(getCopies(channelId))) return;
        runtime.isSharing = true;
        const { requests } = getRecord(channelId);
        // They may not have the key of an answer that they didn't confirm, because somebody else let them in first.
        // And if they ask again, they couldn't use the copy from this device
        const isLast = Object.keys(getCopies(channelId)).some(id => isWaiting(channelId, id) || requests[getShareName(current, id)]);
        const turn = current.allowedIds.indexOf(userId) + (isLast ? current.allowedIds.length : 0);
        const sharing = platform.wait(turn * SHARE_DELAY_MS + SETTLE_MS).then(() => {
            runtime.isSharing = false;
            return Promise.all(getGroup(channelId).lacking.map(id => syncDm(id)));
        }).then(() => enqueue(channelId, () => syncNow(channelId).then(() => {
            const { current, lacking } = getGroup(channelId);
            const wanted = getCopies(channelId);
            const copies = Object.fromEntries(Object.entries(wanted).filter(([id]) => countAnswer(channelId, getShareName(current!, id), "0")));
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
        const { next, current, keys, join } = getGroup(channelId);
        const keyId = next?.keyId ?? current?.keyId ?? keys.at(-1)?.keyId ?? NO_KEY_ID;
        const { text: _, ...pending } = createInit({ channelId, userId, partnerId: "0" }, undefined, random);
        setGroup(channelId, {
            join: {
                pending: [...join?.pending ?? [], pending].slice(-MAX_JOINS),
                answers: join?.answers ?? [],
                time: now(),
                since: join?.since ?? now(),
                count: isWish ? 1 : (join?.count ?? 0) + 1,
                bytes: createJoin(channelId, userId, keyId, pending.init, getLocks(channelId, platform.getChannel(channelId)?.userIds ?? [])),
                keyId
            }
        });
    };

    /** Somebody who was removed doesn't ask by themselves, and neither does a device whose user is already in with another one, or that doesn't know which chat to ask */
    const shouldJoin = (channelId: string) => {
        const { isUnclear, current, next, join } = getGroup(channelId);
        if (isUnclear || !next?.allowedIds || platform.isOff(channelId) || join && join.count >= MAX_JOINS) return false;
        if (current) return false;
        const isIn = isReader(getGroup(channelId), userId);
        // They used a key that this device lost
        return join ? isIn && next.isLocked === true && join.keyId !== next.keyId : !isIn;
    };

    const tidyGroup = (channelId: string, memberIds: string[]) => {
        const { group } = getRecord(channelId);
        if (!group) return;
        const keep = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => memberIds.includes(id)));
        setGroup(channelId, {
            asked: keep(group.asked),
            changes: keep(group.changes),
            join: group.join && now() - group.join.time >= MAX_JOIN_MS ? { ...group.join, pending: [], answers: [] } : group.join
        });
        Object.keys(group.pairs).forEach(memberId => endReplaced(channelId, memberId));
        if (shouldJoin(channelId)) makeJoin(channelId, false);
    };

    const syncDm = (partnerId: string, isOnlyOpened = false): Promise<unknown> => {
        const channelId = getDm(partnerId);
        if (!channelId || !records[channelId]?.dm) return Promise.resolve();
        const { isSynced, isUnfinished } = getRuntime(channelId);
        if (isSynced && (isOnlyOpened || !isUnfinished)) return Promise.resolve();
        return enqueue(channelId, () => catchUp(channelId, isOnlyOpened));
    };

    // Reading the chat

    const handleDmMessage = (channelId: string, chat: Chat, message: RawMessage) => {
        const { id, senderId } = message;
        const parsed = parseRaw(message);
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

    const setRead = (channelId: string, part: number) => {
        // Then this is only a part of something else
        const { step } = getRuntime(channelId).progress ?? {};
        if (step !== "checking" && step !== "older") setProgress(channelId, { step: "reading", part: Math.min(Math.max(part, 0), 1) });
    };

    const fetchAll = (channelId: string, after: string | undefined, found: RawMessage[] = []): Promise<RawMessage[]> =>
        platform.fetch(channelId, after, PAGE).then(page => {
            const sorted = page.filter(({ id }) => isAfter(id, after)).sort((a, b) => isAfter(a.id, b.id) ? 1 : -1);
            const all = [...found, ...sorted];
            const { cursor } = getRecord(channelId);
            const { lastMessageId } = platform.getChannel(channelId) ?? {};
            if (cursor && lastMessageId && sorted.length) setRead(channelId, (getTime(sorted.at(-1)!.id) - getTime(cursor)) / Math.max(getTime(lastMessageId) - getTime(cursor), 1));
            return after === undefined || page.length < PAGE || !sorted.length ? all : fetchAll(channelId, sorted.at(-1)!.id, all);
        });

    /** Without a list nobody knows who is in, so this looks for the start of the secure chat */
    const isNewGroup = (channelId: string) => {
        const { group } = getRecord(channelId);
        return isGroup(channelId) && (!group || !getList(group) && !group.linked && !group.isUnclear);
    };
    /** isCut: there are older messages that weren't loaded */
    const fetchStart = (channelId: string, found: RawMessage[] = []): Promise<{ messages: RawMessage[]; isCut: boolean; }> =>
        platform.fetch(channelId, undefined, PAGE, found[0]?.id).then(page => {
            const older = page.filter(({ id }) => !found.length || isAfter(found[0].id, id)).sort((a, b) => isAfter(a.id, b.id) ? 1 : -1);
            const messages = [...older, ...found];
            const isEncrypted = getRecord(channelId).unknownKeyId !== undefined || messages.some(parseRaw);
            const isDone = !older.length || page.length < PAGE;
            const isNeeded = isEncrypted || !isDone && getRuntime(channelId).isSearching && isAfter(messages[0].id, searched[channelId]);
            const isCut = !isDone && messages.length >= MAX_START_MESSAGES;
            setRead(channelId, messages.length / MAX_START_MESSAGES);
            return isDone || isCut || !isNeeded ? { messages, isCut } : fetchStart(channelId, messages);
        });
    const load = (channelId: string): Promise<RawMessage[]> => {
        if (!isNewGroup(channelId)) return fetchAll(channelId, getRecord(channelId).cursor);
        return fetchStart(channelId).then(({ messages, isCut }) => {
            // Whoever wrote that much could have made the only chat in there
            const start = isCut ? undefined : findChat(messages, channelId, getUserIds(channelId));
            getRuntime(channelId).start = start;
            const isEncrypted = messages.some(message => [Type.Text, Type.GroupKey].some(type => type === parseRaw(message)?.type));
            if (!start && isEncrypted) setGroup(channelId, { isSecure: true, isUnclear: true });
            return messages;
        });
    };

    /**
     * A device that doesn't know a group looks for a secure chat in there before the first unencrypted message, because the last messages
     * can all be unencrypted. That is done once for each group, and after that only for newer messages
     */
    const search = (channelId: string): Promise<unknown> => {
        const runtime = getRuntime(channelId);
        const channel = platform.getChannel(channelId);
        if (!channel?.isGroup || runtime.isSearched || records[channelId]?.group?.isSecure || platform.isOff(channelId)) return Promise.resolve();
        runtime.isSearching = true;
        return syncNow(channelId).then(() => {
            runtime.isSearching = false;
            runtime.isSearched = true;
            if (isSecure(channelId) || !channel.lastMessageId || searched[channelId] === channel.lastMessageId) return;
            searched = { ...searched, [channelId]: channel.lastMessageId };
            return saveAccount();
        }, error => {
            runtime.isSearching = false;
            throw error;
        });
    };

    /** Only call this inside of enqueue */
    const syncNow = (channelId: string, isOnlyOpened = false): Promise<unknown> => {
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
        setRead(channelId, 0);

        return load(channelId).then(messages => {
            // Group keys are locked with the keys of 1:1 chats, so those have to be up to date
            // A wish to join shows the keys with all members
            const mayJoin = !getRecord(channelId).group?.current && messages.some(({ text }) => isHidden(text));
            const senders = !channel.isGroup ? [] : mayJoin ? channel.userIds : Array.from(new Set(messages.filter(({ text }) => isHidden(text)).map(({ senderId }) => senderId)));
            return Promise.all(senders.map(id => syncDm(id))).then(() => channel.isGroup ? undefined : getChat(channelId, channel.userIds[0])).then(chat => {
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
                runtime.start = undefined;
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
                runtime.isUnfinished = isOnlyOpened && !messages.length;
                return save(channelId).then(() => runtime.isUnfinished ? undefined : finishSync(channelId));
            });
        }).then(result => {
            runtime.isSyncing = false;
            setProgress(channelId, undefined);
            return result;
        }, error => {
            runtime.isSyncing = false;
            setProgress(channelId, undefined);
            // Something important could be in what wasn't loaded
            runtime.isSynced = false;
            retryLater(channelId);
            throw error;
        });
    };

    /** Posts what is missing in the chat */
    const finishSync = (channelId: string) => {
        getRuntime(channelId).isUnfinished = false;
        return flush(channelId).then(() => applyChanges(channelId)).then(() => {
            shareCopies(channelId);
            replaceKey(channelId);
            return ask(channelId);
        });
    };

    /** Only does what wasn't done already. Only call this inside of enqueue */
    const catchUp = (channelId: string, isOnlyOpened = false): Promise<unknown> | undefined => {
        const { isSynced, isScheduled, isUnfinished } = getRuntime(channelId);
        if (!isSynced || isScheduled) return syncNow(channelId, isOnlyOpened);
        return isUnfinished && !isOnlyOpened ? finishSync(channelId) : undefined;
    };

    /** If the key wasn't in the chat either, only another device of the user can have it */
    const settleUnknownKey = (channelId: string) => {
        const { unknownKeyId, dm, group } = getRecord(channelId);
        if (!unknownKeyId) return;
        setRecord(channelId, { unknownKeyId: undefined });
        if (isSecure(channelId) || getKeys(channelId, unknownKeyId, now()).length) return;
        if (!isGroup(channelId)) return setRecord(channelId, { dm: { ...dm ?? createState(), isSecure: true } });
        setGroup(channelId, { isSecure: true, isUnclear: true, next: group?.next ?? { epoch: 0, keyId: unknownKeyId, time: now(), since: now() } });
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
        return platform.post(channelId, shorten(text)).then(() => {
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
            ...join?.pending.length && !join.messageId ? [toText(join.bytes)] : [],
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
        enqueue(channelId, () => syncNow(channelId).then(() => changeDm(channelId, change, memberId)).then(() => applyChanges(channelId)).then(() => {
            // Somebody may have waited for the user's answer to get a copy
            if (memberId) shareCopies(channelId);
        }));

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

        const { next, linked, others } = group;
        const list = getList(group);
        if (!list) {
            // Another device of the user may know which chat it is
            const wanted = linkKey ? [(linked ?? next)?.keyId, ...others.map(({ keyId }) => keyId)] : [];
            return [...ofPairs, ...wanted.flatMap(keyId => keyId ? [{ text: createRequest(Wanted.DeviceKey, hexToBytes(keyId)) }] : [])];
        }
        if (!next || !isReader(group, userId)) return ofPairs;
        const fromDevice = createRequest(Wanted.DeviceKey, hexToBytes(next.keyId));
        const fromMember = createRequest(Wanted.GroupKey, hexToBytes(next.keyId));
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
            // Linked devices know right away what is missing, and nobody else knows that a copy can't be opened
            const delay = group?.linked ? 0 : group?.next?.isLocked ? SETTLE_MS : group?.next ? GROUP_REQUEST_DELAY_MS : REQUEST_DELAY_MS;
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
                join: join?.messageId && ids.includes(join.messageId) ? { ...join, messageId: undefined } : join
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

    /** Members who have the newest key but are out or not in the Discord group anymore */
    const getLeft = (channelId: string) => {
        const group = getGroup(channelId);
        const channel = platform.getChannel(channelId);
        return channel && isActive(group, userId) ? group.current!.allowedIds.filter(id => id !== userId && (id in group.out || !channel.userIds.includes(id))) : [];
    };

    /** What the user decided that isn't part of a key yet */
    const getOpenChanges = (channelId: string): [string, Change][] =>
        Object.entries(getGroup(channelId).changes).filter(([memberId, { keyId, isLetIn }]) => !keyId && (!isLetIn || getLock(channelId, memberId)));

    const getNewList = (channelId: string, userIds: string[]) => {
        const allowed = getAllowed(getGroup(channelId), userId, [...userIds, userId], now());
        const list = getList(getGroup(channelId)) ?? [];
        // Letting in somebody who is on the list needs a key without them first. Otherwise nobody else could see that it is a new decision
        return allowed && getOpenChanges(channelId).reduce((ids, [memberId, { isLetIn }]) => isLetIn && !list.includes(memberId) ? addId(ids, memberId) : ids.filter(id => id !== memberId), allowed);
    };

    /** isStart: without the key from before. If the user gives up another chat for this one, it has to count here whatever others do */
    const makeGroupKey = (channelId: string, allowedIds: string[], isStart = false): Promise<unknown> => {
        const { userIds } = platform.getChannel(channelId)!;
        if (userIds.length >= MAX_MEMBERS) return Promise.reject(new Error("Too many members"));
        const runtime = getRuntime(channelId);
        if (runtime.unseenKeys >= MAX_UNSEEN_POSTS) return Promise.reject(new Error("The new group key isn't in the chat"));
        runtime.unseenKeys++;
        setProgress(channelId, { step: "creating" });

        const locks = getLocks(channelId, allowedIds);
        const { isUnclear, current, next } = getGroup(channelId);
        const replaces = isStart ? undefined : getReplaced(getGroup(channelId));
        const { session, text } = createGroupKey({ channelId, userId, memberIds: userIds, allowedIds, dmKeys: locks, replaces }, random);
        const ofPairs: string[] = [];
        for (const memberId of Object.keys(locks)) {
            const dmId = getSecureDm(channelId, memberId)?.id;
            count(dmId ?? channelId, dmId ? undefined : memberId);
            if (dmId) inBackground(enqueue(dmId, () => rotateIfDue(dmId) ?? save(dmId)));
            else ofPairs.push(memberId);
        }
        setGroup(channelId, { made: [...getGroup(channelId).made, session].slice(-MAX_REQUESTS), restart: isStart && (isUnclear || next || current) ? session.keyId : undefined });
        // Linked devices can't open the copies for others, so they get it like this
        const forDevices = linkKey && createDevicesMessage(linkKey, userId, channelId, getGroupEntries({ keys: [{ ...session, until: 0 }], current: session }), random);
        return save(channelId).then(() => post(channelId, text)).then(() => forDevices && post(channelId, forDevices)).finally(() => setProgress(channelId, undefined)).then(() => {
            const due = ofPairs.filter(memberId => shouldRotate(getState(channelId, memberId), now()));
            if (due.length) inBackground(enqueue(channelId, () => inOrder(due, memberId => rotateIfDue(channelId, memberId))));
        });
    };

    /**
     * Nobody who is in could give this device a copy of the newest key, or open one that it makes. Only asking to be let in again helps.
     * Somebody who didn't confirm an answer may never have used it
     */
    const isStuck = (channelId: string) => {
        const group = getGroup(channelId);
        return group.next !== undefined && !has(getLocks(channelId, (getList(group) ?? []).filter(id => canFollow(group, id) && !isWaiting(channelId, id))));
    };

    const settle = (channelId: string) => {
        setProgress(channelId, { step: "checking" });
        return platform.wait(SETTLE_MS).then(() => syncNow(channelId));
    };

    /** Why this device can't make or use a key for the group, as far as it knows now */
    const getGroupProblem = (channelId: string, userIds: string[]) => {
        const group = getGroup(channelId);
        if (getGroupState(channelId) === "choose") return "blocked";
        if (!getNewList(channelId, userIds)) return (getList(group) ? isReader(group, userId) : group.linked !== undefined) ? "no-copy" : "not-let-in";
        return isStuck(channelId) ? "no-copy" : undefined;
    };

    const prepareGroup = (channelId: string, attempts = 3): Promise<SendKey> => {
        const { userIds } = platform.getChannel(channelId)!;
        return Promise.all(userIds.map(id => syncDm(id))).then((): SendKey | Promise<SendKey> => {
            const problem = getGroupProblem(channelId, userIds);
            if (problem) return problem;
            // This can be only the user. Whoever is let in later can get the older messages too
            const allowed = getNewList(channelId, userIds)!;
            const { current, next, isStale, since, messages } = getGroup(channelId);
            const isDue = now() - since >= ROTATE_AFTER_MS || messages >= ROTATE_AFTER_MESSAGES;
            const isSame = current?.allowedIds.every(id => allowed.includes(id)) && current.memberIds.length === userIds.length + 1 && userIds.every(id => current.memberIds.includes(id));
            if (current && !next && !isStale && !isDue && isSame && !getOpenChanges(channelId).length) return current;
            if (!attempts) throw new Error("The new group key isn't in the chat");
            return (isInFlight(channelId, Type.GroupKey) ? Promise.resolve() : makeGroupKey(channelId, allowed))
                .then(() => settle(channelId))
                .then(() => prepareGroup(channelId, attempts - 1));
        });
    };

    /** The first key of a group, where everybody is in that the user has a key with. Or a new start for somebody who isn't in, which the others can ask to join */
    const startGroup = (channelId: string, wasSecure: boolean): Promise<unknown> => {
        const { userIds } = platform.getChannel(channelId)!;
        return Promise.all(userIds.map(id => syncDm(id))).then((): Promise<unknown> => {
            const group = getGroup(channelId);
            if (!group.next && isReader(group, userId)) return prepareGroup(channelId);
            // Somebody else was faster, so now this is about joining them
            if (!wasSecure && isSecure(channelId)) return Promise.resolve();
            // The others think that the user can read this chat
            if (!canStart(channelId)) throw new Error("The user is in this chat already, and can ask to be let in with this device");
            getRuntime(channelId).unseenKeys = 0;
            // If there was a secure chat here before, somebody could have been removed from it
            const allowedIds = wasSecure ? [] : Object.keys(getLocks(channelId, userIds));
            return makeGroupKey(channelId, [userId, ...allowedIds], true).then(() => settle(channelId)).then(() => {
                if (!getRecord(channelId).group?.isSecure) throw new Error("The group key isn't in the chat");
            });
        });
    };

    /** Somebody who left or was removed can read until there is a new key, so this doesn't wait for the next message. Like with copies, only one member does it */
    const replaceKey = (channelId: string) => {
        const runtime = getRuntime(channelId);
        if (runtime.isReplacing || !getLeft(channelId).length) return;
        runtime.isReplacing = true;
        const left = getLeft(channelId);
        const turn = getGroup(channelId).current!.allowedIds.filter(id => !left.includes(id)).indexOf(userId);
        // Linked devices have the same turn
        const delay = turn * SHARE_DELAY_MS + SETTLE_MS + (linkKey ? random(1)[0] * 10 : 0);
        inBackground(platform.wait(delay).then(() => enqueue(channelId, () => syncNow(channelId).then(() => {
            const channel = platform.getChannel(channelId);
            const allowed = channel && getNewList(channelId, channel.userIds);
            if (!allowed || !getLeft(channelId).length || isInFlight(channelId, Type.GroupKey) || getRuntime(channelId).unseenKeys >= MAX_UNSEEN_POSTS) return;
            return makeGroupKey(channelId, allowed);
        }))).then(() => { runtime.isReplacing = false; }, error => {
            runtime.isReplacing = false;
            throw error;
        }));
    };

    /** Members that somebody else let in, and that the user has no key with yet */
    const getStrangers = (channelId: string): string[] => {
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        const group = getGroup(channelId);
        const { current, pairs, proofKeys } = group;
        if (!current || !isActive(group, userId) || !proofKeys.includes(current.keyId)) return [];
        const isBusy = (memberId: string) => {
            const { dm, proofs, waiting, startedAt = 0 } = pairs[memberId] ?? {};
            const init = dm?.pending && isFresh(dm.pending.base) ? proofs[toHex(hashInit(dm.pending.init))] : undefined;
            return waiting || dm?.offer || dm?.ready || init && proofKeys.includes(init) && now() - startedAt < RESTART_MS;
        };
        const strangers = current.allowedIds.filter(id => userIds.includes(id) && isReader(group, id) && !getMemberKey(channelId, id) && !getSecureDm(channelId, id));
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
        const group = getGroup(channelId);
        const { current, changes, keys } = group;
        if (!current || !isActive(group, userId) || isInFlight(channelId, Type.GroupHistory)) return;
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
        const isOpen = getOpenChanges(channelId).length > 0;
        if (isOpen && (!allowed || isStuck(channelId) || getRuntime(channelId).unseenKeys >= MAX_UNSEEN_POSTS)) return;
        return Promise.resolve(isOpen ? makeGroupKey(channelId, allowed!) : shareHistory(channelId)).catch(error => {
            platform.onError(error);
            retryLater(channelId);
        });
    };

    const decideMember = (channelId: string, memberId: string, getChange: () => Change) => {
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        return Promise.all(userIds.map(id => syncDm(id))).then(() => enqueue(channelId, () => syncNow(channelId).then(() => {
            if (!isActive(getGroup(channelId), userId)) throw new Error("The user isn't in this group");
            const change = getChange();
            getRuntime(channelId).unseenKeys = 0;
            setGroup(channelId, { changes: { ...getGroup(channelId).changes, [memberId]: change } });
            return save(channelId).then(() => flush(channelId)).then(() => applyChanges(channelId));
        })));
    };

    /** Whether letting them in makes a new key with the one in their wish. Also if an exchange with them was started, because without a group key they can't answer that */
    const needsNewKey = (channelId: string, memberId: string) => {
        const asked = getGroup(channelId).asked[memberId];
        if (!asked?.hasKey) return asked !== undefined;
        return !getLock(channelId, memberId) && !getSecureDm(channelId, memberId) && !getState(channelId, memberId).offer;
    };

    /**
     * Nobody has to be online for this: the wish to join has a public key, and the answer to it is enough to lock the group key.
     * wish is the one that the user saw, because another one could come from somebody else
     */
    const letIn = (channelId: string, memberId: string, withHistory: boolean, wish = getGroup(channelId).asked[memberId]?.hash) => decideMember(channelId, memberId, () => {
        const { asked: { [memberId]: asked } } = getGroup(channelId);
        if (asked?.hash !== wish) throw new Error(ASKED_AGAIN);
        if (asked?.hasDmKey) {
            // They don't use the one that the user let in instead
            setPair(channelId, memberId, { replacesDm: undefined });
        } else if (needsNewKey(channelId, memberId)) {
            const chat = getPairChat(channelId, memberId);
            let { state } = handle(getState(channelId, memberId), chat, { id: asked.messageId, senderId: memberId, text: toText(asked.init) }, now(), random);
            if (state.offer?.kind === "new" && state.offer.hash === asked.hash) state = accept(state, chat, state.offer, now(), random);
            setPair(channelId, memberId, { dm: state, replacesDm: getDmKeyId(memberId) });
        }
        if (!getLock(channelId, memberId)) throw new Error("There is no key with this member");
        return { isLetIn: true, withHistory };
    });

    // What the user sees

    const getExchange = (channelId: string, memberId: string): Member["exchange"] => {
        const secure = getSecureDm(channelId, memberId);
        if (secure) return { channelId: secure.id, dm: secure.dm };
        const pair = getRecord(channelId).group?.pairs[memberId];
        return pair && { channelId, partnerId: memberId, dm: pair.dm };
    };

    /** Codes are only about the key that group keys are locked with. It can be a newer one than that of the session, until they confirm it */
    const canCompare = (channelId: string, memberId: string) => {
        const keyId = getExchange(channelId, memberId)?.dm.session?.keyId;
        return keyId !== undefined && getLock(channelId, memberId)?.keyId === keyId;
    };

    /** Somebody else could pretend to be them with a new key */
    const hadKey = (channelId: string, memberId: string) => {
        const dmId = getDm(memberId);
        return [dmId ? records[dmId]?.dm : undefined, getState(channelId, memberId)].some(dm => dm && (dm.session || dm.history.length > 0 || has(dm.replies)));
    };

    const getMemberState = (channelId: string, memberId: string): MemberState => {
        const group = getGroup(channelId);
        const { changes, asked, withPlugin, isStale } = group;
        const change = changes[memberId];
        const isIn = isReader(group, memberId);
        const dmId = getDm(memberId);
        if (change && !change.keyId) return change.isLetIn ? "joining" : "leaving";
        if (asked[memberId] && !asked[memberId].isIgnored) return needsNewKey(channelId, memberId) && hadKey(channelId, memberId) ? "asks-again" : "asks";
        // If it's stale, somebody else may still have the group key
        if (isIn && group.next && !(group.current && canFollow(group, memberId))) return "listed";
        if (isIn) return !isStale && canCompare(channelId, memberId) && getExchange(channelId, memberId)!.dm.isVerified ? "verified" : "in";
        if (asked[memberId]) return "ignored";
        return withPlugin.includes(memberId) || getLock(channelId, memberId) || dmId && records[dmId]?.hasPlugin ? "plugin" : "none";
    };

    /** They didn't confirm the answer to their wish to join yet */
    const isWaiting = (channelId: string, memberId: string) => {
        const keyId = getLock(channelId, memberId)?.keyId;
        return Object.values(getExchange(channelId, memberId)?.dm.replies ?? {}).some(({ isMine, session }) => isMine && session.keyId === keyId);
    };

    const getGroupState = (channelId: string): GroupView["state"] => {
        const group = getGroup(channelId);
        const { isSecure, isUnclear, current, next, linked } = group;
        // They may still be finishing an exchange
        const canWait = current !== undefined && next !== undefined && now() - next.since < COPY_WAIT_MS;
        const list = getList(group);
        if (!isSecure) return "none";
        if (!list) return linked ? "no-copy" : isUnclear ? "out" : "lost";
        if (!isReader(group, userId)) return current ? "removed" : "out";
        if (mustChoose(group)) return "choose";
        if (!next) return "in";
        return canWait || !isStuck(channelId) ? "no-copy" : "lost";
    };

    /** Whoever has the key for this device may never be online again, so the user doesn't have to wait for it */
    const canAsk = (channelId: string) => {
        const { next } = getGroup(channelId);
        const state = getGroupState(channelId);
        return ["out", "removed", "lost"].includes(state) || state === "no-copy" && next?.allowedIds !== undefined && now() - next.since >= ASK_AGAIN_MS;
    };

    /** Somebody who is in one of the chats already would only make one that the others don't see, unless nobody in there has the key anymore */
    const canStart = (channelId: string) => {
        const group = getGroup(channelId);
        const isIn = isReader(group, userId) || getOthers(channelId).some(({ allowedIds }) => allowedIds.includes(userId));
        return !isIn || !isActive(group, userId) && group.join !== undefined && now() - group.join.since >= NO_ANSWER_MS;
    };

    const getOthers = (channelId: string) => {
        const group = getGroup(channelId);
        const userIds = getUserIds(channelId);
        // Nobody else is in the one that the user only started
        const isLeft = ({ keyId, allowedIds }: OtherChat) => allowedIds.length === 1 && group.keys.some(key => key.keyId === keyId);
        const isChoosing = getGroupState(channelId) === "choose";
        return group.others.filter(chat => isChoosing ? chat.isUndecided : userIds.includes(chat.makerId) && !isReader(group, chat.makerId) && !isLeft(chat));
    };

    const getGroupView = (channelId: string): GroupView => {
        const group = getGroup(channelId);
        const { join, asked } = group;
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        const list = getList(group);
        const inGroup = (id: string) => id === userId || userIds.includes(id);
        const state = getGroupState(channelId);
        return {
            state,
            canAsk: canAsk(channelId),
            hasAsked: has(join?.pending ?? []),
            hasChat: list !== undefined && state !== "choose",
            canStart: canStart(channelId),
            others: getOthers(channelId).map(({ keyId, makerId, allowedIds }) => ({ id: keyId, makerId, memberIds: allowedIds.filter(inGroup) })),
            memberIds: list?.filter(inGroup) ?? [],
            members: userIds.map(id => ({
                id,
                state: getMemberState(channelId, id),
                exchange: getExchange(channelId, id),
                canLetIn: isActive(group, userId) && (needsNewKey(channelId, id) || getLock(channelId, id) !== undefined),
                wish: asked[id]?.hash,
                isWaiting: isWaiting(channelId, id),
                isConnected: getMemberKey(channelId, id) !== undefined,
                isUnsafe: getMemberKey(channelId, id)?.isUnsafe ?? false,
                canCompare: canCompare(channelId, id)
            }))
        };
    };

    const getAttention = (channelId: string): { count: number; hasWarning: boolean; isSplit?: boolean; } => {
        const { dm, group } = getRecord(channelId);
        const { userIds = [] } = platform.getChannel(channelId) ?? {};
        const canAnswer = group !== undefined && isActive(group, userId);
        return {
            count: canAnswer ? userIds.filter(id => group.asked[id] && !group.asked[id].isIgnored && !(group.changes[id] && !group.changes[id].keyId)).length : 0,
            hasWarning: dm?.offer !== undefined || getGroupState(channelId) === "choose" || group?.isSecure === true && userIds.some(id => getExchange(channelId, id)?.dm.offer !== undefined),
            // Both would only write to themselves. Group members that started before they saw each other, or that had different old keys
            ...canAnswer && isSplit(getGroupView(channelId)) && { isSplit: true }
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

    const mustSearch = (channelId: string) => isGroup(channelId) && !getRuntime(channelId).isSearched && !isSecure(channelId) && !platform.isOff(channelId);
    const searchOrCatchUp = (channelId: string, isOnlyOpened = false) => (mustSearch(channelId) ? search(channelId) : Promise.resolve()).then(() => catchUp(channelId, isOnlyOpened));

    /** Loads everything that sending needs, so that it doesn't have to wait for that. Opening a chat is enough for this, so it posts nothing by itself */
    const prepare = (channelId: string): Promise<unknown> => {
        const channel = platform.getChannel(channelId);
        if (isStopped || !channel || !records[channelId] && !mustSearch(channelId)) return Promise.resolve();
        return enqueue(channelId, () => searchOrCatchUp(channelId, true)).then(() => channel.isGroup && isSecure(channelId) ? Promise.all(channel.userIds.map(id => syncDm(id, true))) : undefined);
    };

    /** The key to send with. It makes sure that the chat is up to date, and starts a new exchange if it is time for one */
    const prepareSend = (channelId: string): Promise<SendKey> => {
        const runtime = getRuntime(channelId);
        const channel = platform.getChannel(channelId);
        if (!channel) return isSecure(channelId) ? Promise.reject(new Error("This chat isn't loaded")) : Promise.resolve(undefined);
        if (!records[channelId] && !mustSearch(channelId) && !runtime.isScheduled && !runtime.isSyncing) return Promise.resolve(undefined);
        return enqueue(channelId, () => searchOrCatchUp(channelId).then((): SendKey | Promise<SendKey> => {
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

    interface FoundKey {
        key: MessageKey;
        isOutdated: boolean;
        sharedBy?: string;
    }

    /** What members shared can be wrong, so there can be several keys with one id. First the one that a message was decrypted with */
    const getKeys = (channelId: string, keyId: string, time: number): FoundKey[] => {
        const { dm, group } = getRecord(channelId);
        if (dm) return [findKey(dm, keyId, time)].flatMap(found => found ? [found] : []);
        return (group?.keys ?? []).filter(it => it.keyId === keyId).sort((a, b) => Number(proven.has(b.secret)) - Number(proven.has(a.secret)))
            .map(key => ({ key, sharedBy: key.sharedBy, isOutdated: key.until > 0 && time > key.until + WRONG_TIME_MS }));
    };

    const getWait = (channelId: string, keyId: string): "soon" | "others" | undefined => {
        if (!platform.getChannel(channelId)) return;
        const { isSynced, isScheduled, isSyncing, failures } = getRuntime(channelId);
        const { dm, requests } = getRecord(channelId);
        const { next, linked } = getGroup(channelId);
        const isReading = !isSynced || isScheduled || isSyncing;
        if (isReading && !lost.has(keyId)) {
            if (!hasConnected || failures) return "others";
            // Messages are also shown in other places than their chat, which would read it
            if (!isScheduled && !isSyncing) scheduleSync(channelId);
            return "soon";
        }
        if (dm?.missing === keyId) {
            const request = requests[createRequest(Wanted.DeviceKey, hexToBytes(keyId))];
            if (!request || request.count < MAX_REQUESTS) return "others";
        }
        if ((next?.keyId === keyId || linked?.keyId === keyId) && getGroupState(channelId) === "no-copy") return "others";
        lost.add(keyId);
    };

    const canOpen = (...args: Parameters<typeof decryptText>) => {
        try {
            decryptText(...args);
            return true;
        } catch {
            return false;
        }
    };

    /** time is when it was sent or last edited. Returns undefined if the text isn't a message of this version */
    const read = (channelId: string, { id, senderId, text }: RawMessage, time: number): ReadResult | undefined => {
        const message = parse(text);
        if (!message) return;
        if (message.type >= 0x10) return { kind: "hidden" };
        if (message.type !== Type.Text) return { kind: "newer" };
        try {
            const { keyId, epoch, sealed } = readText(message.bytes);
            const keys = getKeys(channelId, keyId, time);
            if (!keys.length) return { kind: "missing", wait: getWait(channelId, keyId) };
            const found = keys.find((it, i) => i === keys.length - 1 || canOpen(message.bytes, it.key, { channelId, senderId }, id))!;
            const result = decryptText(message.bytes, found.key, { channelId, senderId }, id);
            if (found.sharedBy) proven.add(found.key.secret);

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
        const found: FoundKey | undefined = getKeys(channelId, header.keyId, time)[0];
        return found ? { ...startFile(found.key, { channelId, senderId }), epoch: header.epoch, keyId: header.keyId, isOutdated: found.isOutdated, sharedBy: found.sharedBy } : "missing";
    };

    // Own devices

    const saveAccount = () => platform.save(ACCOUNT, { linkKey, checked, searched });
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
        chats: Object.entries(records).flatMap(([channelId, { dm, group, partnerId }]) => {
            if (dm?.isSecure) return [{ channelId, partnerId: platform.getChannel(channelId)?.userIds[0] ?? partnerId ?? "0", entries: getEntries(dm) }].filter(({ partnerId }) => partnerId !== "0");
            if (!group?.isSecure) return [];
            const pairs = Object.entries(group.pairs).filter(([, pair]) => pair.dm.isSecure).map(([partnerId, pair]) => ({ channelId, partnerId, entries: getEntries(pair.dm) }));
            return [{ channelId, partnerId: "0", entries: getGroupEntries(group) }, ...pairs];
        })
    });

    const toEntry = ({ epoch, keyId, secret, until, sharedBy }: GroupKey): Entry =>
        ({ kind: EntryKind.ReadOnly, isVerified: false, isShared: sharedBy !== undefined, epoch, keyId, previous: NO_KEY_ID, until: until || now(), secret });

    const getGroupEntries = ({ keys, current, next }: Pick<GroupChat, "keys" | "current" | "next">): Entry[] => [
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
                if (!memberId) setRecord(channelId, { partnerId });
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
        prepare,
        prepareSend,
        getProgress: (channelId: string) => getRuntime(channelId).progress,
        /** Whether prepareSend already knows everything that it needs */
        isUpToDate(channelId: string) {
            const channel = platform.getChannel(channelId);
            const { isSynced, isSearched, isScheduled, isSyncing } = getRuntime(channelId);
            if (!channel || isStopped || isScheduled || isSyncing) return false;
            if (isSecure(channelId) || records[channelId]) return isSynced;
            return !channel.isGroup || isSearched;
        },
        /** What prepareSend would refuse right now. It may know more after it read the newest messages */
        getProblem(channelId: string) {
            const channel = platform.getChannel(channelId);
            if (!channel?.isGroup) return getDmSendKey(channelId) === "blocked" ? "blocked" : undefined;
            return getRecord(channelId).group?.isSecure ? getGroupProblem(channelId, channel.userIds) : undefined;
        },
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
            if (!getRuntime(channelId).isSearched) inBackground(enqueue(channelId, () => search(channelId)));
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
            const unknownKeyId = keyIds.find(keyId => !getKeys(channelId, keyId, now()).length);
            if (!unknownKeyId) return;
            const { lastMessageId = messages[0].id } = channel;
            if (!records[channelId] && linkKey) setRecord(channelId, { cursor: toSnowflake(getTime(lastMessageId) - CATCH_UP_MS) });
            // The start of the secure chat may just not be loaded yet
            setRecord(channelId, { unknownKeyId });
            scheduleSync(channelId);
        },

        /** Messages that are sent now. Those that were missed are loaded with sync */
        onMessage(channelId: string, raw: RawMessage) {
            const { id, senderId, text, movedIds } = raw;
            const record = records[channelId];
            const runtime = getRuntime(channelId);
            const message = parseRaw(raw);
            live.set(channelId, id);
            if (movedIds) return record?.group ? scheduleSync(channelId) : undefined;
            if (!message && !record) return;
            if (record && senderId !== userId) {
                setRecord(channelId, { active: id });
                noteActive(channelId, { id, senderId, text });
                if (!message || message.type < 0x10) count(channelId);
                if (runtime.isSynced) inBackground(Promise.resolve(ask(channelId)));
            }
            if (message?.type === Type.GroupHistory && senderId !== userId && record?.group?.current && isForUser(message.bytes)) setProgress(channelId, { step: "older" });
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
            hasConnected = true;
            runtimes.forEach(runtime => {
                runtime.isSynced = false;
                runtime.isSearched = false;
                runtime.failures = 0;
                runtime.posts.clear();
                runtime.unseenKeys = 0;
            });
            const changed = Object.keys(records).filter(channelId => {
                const { lastMessageId } = platform.getChannel(channelId) ?? {};
                const { unsafe, group } = records[channelId];
                const isOpen = group !== undefined && (group.join?.pending.length || group.next !== undefined || getLeft(channelId).length || Object.values(group.pairs).some(pair => pair.unsafe) || Object.values(group.changes).some(change => !change.keyId));
                if (unsafe || isOpen || getTexts(channelId).length) return true;
                return lastMessageId !== undefined && isAfter(lastMessageId, records[channelId].cursor);
            });
            // A chat that the user opened in the meantime is up to date already
            return inOrder(changed, channelId => enqueue(channelId, () => catchUp(channelId)).catch(platform.onError)).then(() => { inBackground(checkNewChats()); });
        },

        start(channelId: string): Promise<unknown> {
            if (!platform.getChannel(channelId)?.isGroup) return decide(channelId, (state, chat) => state.ready ? state : start(state, chat, random));
            const wasSecure = isSecure(channelId);
            return enqueue(channelId, () => syncNow(channelId).then(() => startGroup(channelId, wasSecure)));
        },
        /** memberId is for the keys that are only for this group, see Member.exchange */
        accept: (channelId: string, offer: Offer, memberId?: string) => decide(channelId, (state, chat) => {
            // The 1:1 chat is the real one, so it counts here again
            if (memberId && offer.kind === "previous" && state.offer === offer && getPair(channelId, memberId).replacesDm) setPair(channelId, memberId, { replacesDm: undefined });
            return accept(state, chat, offer, now(), random);
        }, memberId),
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
        /**
         * Only needed if this device was removed or lost its keys, or if there are several chats. Otherwise this happens by itself.
         * otherId is for another chat than the one that is followed now, see GroupView.others. The user has to choose that one and nothing else
         */
        askToJoin: (channelId: string, otherId?: string) => enqueue(channelId, () => syncNow(channelId).then(() => {
            const group = getGroup(channelId);
            const other = group.others.find(({ keyId }) => keyId === otherId);
            if (otherId && !other) throw new Error("That secure chat changed in the meantime");
            if (!other && !canAsk(channelId)) return;
            setGroup(channelId, other ? chooseChat(group, other, now()) : stopReading(group, now()));
            const { userIds = [] } = platform.getChannel(channelId) ?? {};
            if (other?.message) handleGroupKeyMessage(channelId, other.message, [...userIds, userId], true);
            if (!getGroup(channelId).current) makeJoin(channelId, true);
            return save(channelId).then(() => flush(channelId)).then(() => ask(channelId));
        })),

        /** The answer to "choose". otherIds are the chats that the user saw then */
        stay: (channelId: string, otherIds: string[]) => enqueue(channelId, () => {
            setGroup(channelId, stayInChat(getGroup(channelId), otherIds));
            return save(channelId);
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
