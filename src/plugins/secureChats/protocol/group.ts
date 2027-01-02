/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Group keys: who may read, and which key counts. Like dm.ts this has no network code

import { gcm } from "@noble/ciphers/aes.js";

import { concat, id, isEqual, read, toHex, uint } from "./bytes";
import { derive, hash, mac, NO_KEY, NONCE_BYTES, open, Random, seal } from "./crypto";
import { DmState } from "./dm";
import { hashInit, isFresh, NO_KEY_ID, Pending, readInit, readReply } from "./handshake";
import { header, hexToBytes, MessageKey, readRequest, startReading, toText, Type, Wanted } from "./messages";

const SEALED_KEY_BYTES = 48;
/** More don't fit in one message */
export const MAX_MEMBERS = 20;
/** Of GROUP_HISTORY */
export const MAX_HISTORY = 28;
const COMMITMENT_BYTES = 32;
const MAX_SEEN = 500;
const MAX_KEYS = 1000;
/** So that somebody who shares keys can't fill the disk */
const MAX_SHARED_KEYS = 200;
const MAX_PROOF_KEYS = 10;
/** So that nobody can use up the numbers. They are only for people, the order in the chat decides */
const MAX_EPOCH = 2 ** 31;
/** Every key is only used once */
const NONCE = new Uint8Array(NONCE_BYTES);
/** How long somebody who can't open the newest key waits for a copy, if it lets in people that this device doesn't know about */
export const COPY_WAIT_MS = 60_000;

/** What everybody can see of a group key */
interface Head {
    epoch: number;
    /** The id of the key that it replaces */
    replaces: string;
    commitment: Uint8Array;
    /** Sorted by id */
    memberIds: string[];
    /** Members that were let in, so they can read */
    allowedIds: string[];
}

export interface GroupSession extends MessageKey, Omit<Head, "commitment"> {
    creatorId: string;
    /** To give a copy to those that don't have one */
    key: Uint8Array;
    head: Uint8Array;
}

/** A newer key than the current one that can't be used here (yet). Nothing can be sent with the current one then */
export interface NextKey {
    epoch: number;
    keyId: string;
    time: number;
    /** When this device saw it */
    since: number;
    creatorId?: string;
    /** Missing if there was only a text with this key */
    head?: Uint8Array;
    /** Nobody knows whether this list is real until there is a copy of the key */
    allowedIds?: string[];
    /** There is a copy for this user, but with a key that this device doesn't have */
    isLocked?: boolean;
}

export interface GroupKey extends MessageKey {
    /** When it was replaced, 0 for the current one */
    until: number;
    /** Who gave it to this user with the older messages. "0" if only another device of the user knows */
    sharedBy?: string;
}

/** Somebody wants to join */
export interface Asked {
    init: Uint8Array;
    hash: string;
    messageId: string;
    /** They still have the key with this user. Otherwise it's a new device, or somebody else */
    hasKey: boolean;
    isIgnored?: boolean;
}

/** What the user decided about a member */
export interface Change {
    isLetIn: boolean;
    withHistory?: boolean;
    /** The key that it is part of, once that was the current one */
    keyId?: string;
    /** The older keys are in the chat */
    isShared?: boolean;
}

/** An exchange with one member, for this group only */
export interface Pair {
    dm: DmState;
    /** The group key of the proof of each init that had one */
    proofs: Record<string, string>;
    /** Own messages that the partner needs, by id */
    posted: Record<string, string>;
    /** When this device last started an exchange by itself */
    startedAt?: number;
    /** The last message of the partner */
    active?: string;
    /** An init that can't be checked before there is a copy of the group key */
    waiting?: { id: string; senderId: string; text: string; };
    /** The user accepted this one instead of this key of the 1:1 chat, which the partner lost */
    replacesDm?: string;
    unsafe?: string[];
}

/** This user's own wish to join */
export interface Join {
    /** The private keys that members can answer with. Gone once the user is in */
    pending: Pending[];
    count: number;
    /** The newest message, and its id once it is in the chat */
    bytes: Uint8Array;
    messageId?: string;
    keyId: string;
}

export interface GroupChat {
    current?: GroupSession;
    next?: NextKey;
    keys: GroupKey[];
    /** Made here, but not in the chat yet */
    made: GroupSession[];
    /** Ids of all keys so far, so that repeating an old one doesn't bring it back */
    seen: string[];
    /** Hashes of the wishes to join so far */
    seenJoins: string[];
    /** Keys that nobody who was removed since then has. Proofs are made with these */
    proofKeys: string[];
    /** From a linked device, until there is the rest of it */
    linked?: { keyId: string; key: Uint8Array; };
    /** What came from a linked device has all exchanges with members up to this message */
    importedUntil?: string;
    pairs: Record<string, Pair>;
    asked: Record<string, Asked>;
    changes: Record<string, Change>;
    /** Who was let in, but has no copy of the newest key that they can open. Whoever can gives them one */
    lacking: string[];
    /** Who left since the current key was made */
    gone: string[];
    /** Members that were seen using this plugin */
    withPlugin: string[];
    join?: Join;
    /** The user tapped on "Ask to be let in". These can do that, and everybody who is let in by then */
    wantsIn?: string[];
    /** Somebody who can't read this chat started another one in the same group */
    other?: { id: string; allowedIds: string[]; };
    /** When the user was let in */
    joinedAt?: number;
    /** Who could read with the last key of version 1.1, which had no list */
    legacyIds?: string[];
    isSecure: boolean;
    /** Somebody who shouldn't have the current key could have it */
    isStale: boolean;
    since: number;
    messages: number;
}

export const createGroup = (): GroupChat => ({
    keys: [], made: [], seen: [], seenJoins: [], proofKeys: [], pairs: {}, asked: {}, changes: {}, lacking: [], gone: [], withPlugin: [], isSecure: false, isStale: false, since: 0, messages: 0
});

/** Takes what versions before 1.2 saved */
export function upgradeGroup(saved: any): GroupChat {
    if (saved.pairs) return saved;
    const { keys = [], isSecure = false, state } = saved;
    return { ...createGroup(), keys, isSecure, seen: state?.seen ?? [], legacyIds: state?.session?.readerIds };
}

const sortIds = (ids: string[]) => Array.from(new Set(ids)).sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
const without = <T>(record: Record<string, T>, ...names: string[]) => Object.fromEntries(Object.entries(record).filter(([name]) => !names.includes(name)));
export const addId = (ids: string[], added: string) => ids.includes(added) ? ids : [...ids, added];

// GROUP_KEY and GROUP_SHARE

interface Wrap {
    recipientId: string;
    /** The 1:1 or pair key that it is locked with */
    dmKeyId: string;
    sealed: Uint8Array;
}

const hashHead = (channelId: string, creatorId: string, head: Uint8Array) =>
    hash("group", uint(2, 2), uint(3, 1), id(channelId), id(creatorId), head);

const wrapCipher = (dmKey: MessageKey, groupHash: Uint8Array, fromId: string, toId: string) =>
    gcm(derive(dmKey.secret, "group key", concat(groupHash, id(fromId), id(toId))), NONCE);

const createWraps = (key: Uint8Array, groupHash: Uint8Array, fromId: string, allowedIds: string[], dmKeys: Record<string, MessageKey>) => {
    const wraps = allowedIds.filter(member => member !== fromId && dmKeys[member]).map(member =>
        concat(id(member), hexToBytes(dmKeys[member].keyId), wrapCipher(dmKeys[member], groupHash, fromId, member).encrypt(key)));
    return concat(uint(wraps.length, 1), ...wraps);
};

/** Everybody can check that they got the same key */
const commitTo = (key: Uint8Array) => derive(key, "group commitment");

function readHead(head: Uint8Array): Head {
    const reader = startReading(head, Type.GroupKey);
    const epoch = reader.number(4);
    const replaces = toHex(reader.bytes(8));
    const commitment = reader.bytes(COMMITMENT_BYTES);
    const memberIds = Array.from({ length: reader.number(1) }, () => reader.id());
    const bits = reader.number(4);
    reader.end();
    const isValid = epoch >= 1 && epoch <= MAX_EPOCH && memberIds.length <= MAX_MEMBERS && sortIds(memberIds).join() === memberIds.join() && bits < 2 ** memberIds.length;
    if (!isValid) throw new Error("Invalid group key");
    return { epoch, replaces, commitment, memberIds, allowedIds: memberIds.filter((_, i) => bits >> i & 1) };
}

/** Returns undefined if it isn't the key of this head */
function createSession(key: Uint8Array, head: Uint8Array, channelId: string, creatorId: string): GroupSession | undefined {
    const { commitment, ...rest } = readHead(head);
    if (!isEqual(commitTo(key), commitment)) return;
    const groupHash = hashHead(channelId, creatorId, head);
    return { ...rest, keyId: toHex(groupHash.slice(0, 8)), secret: derive(key, "history", groupHash), creatorId, key, head };
}

interface NewKey {
    channelId: string;
    userId: string;
    memberIds: string[];
    allowedIds: string[];
    /** The keys with the members that have one */
    dmKeys: Record<string, MessageKey>;
    replaces?: { epoch: number; keyId: string; };
}

export function createGroupKey({ channelId, userId, memberIds, allowedIds, dmKeys, replaces }: NewKey, random: Random) {
    const members = sortIds([...memberIds, userId]);
    if (members.length > MAX_MEMBERS) throw new Error("Too many members");
    const allowed = members.filter(member => member === userId || allowedIds.includes(member));

    const key = random(32);
    const head = concat(
        header(Type.GroupKey),
        uint(Math.min((replaces?.epoch ?? 0) + 1, MAX_EPOCH), 4),
        hexToBytes(replaces?.keyId ?? NO_KEY_ID),
        commitTo(key),
        uint(members.length, 1), ...members.map(id),
        uint(allowed.reduce((bits, member) => bits + 2 ** members.indexOf(member), 0), 4)
    );
    return {
        session: createSession(key, head, channelId, userId)!,
        text: toText(concat(head, createWraps(key, hashHead(channelId, userId, head), userId, allowed, dmKeys)))
    };
}

/** Gives the key to people that were let in, but that the creator has no key with. Without any it still has the list, for linked devices */
export const shareGroupKey = (channelId: string, userId: string, { creatorId, head, key, allowedIds }: GroupSession, dmKeys: Record<string, MessageKey>) =>
    toText(concat(header(Type.GroupShare), id(creatorId), uint(head.length, 1), head, createWraps(key, hashHead(channelId, creatorId, head), userId, allowedIds, dmKeys)));

/** A group key or a share of one, which still has to be opened */
export function readGroupKey(bytes: Uint8Array, type: number, channelId: string, senderId: string) {
    const reader = startReading(bytes, type);
    let creatorId = senderId;
    let head: Uint8Array;
    if (type === Type.GroupKey) {
        reader.bytes(4 + 8 + COMMITMENT_BYTES);
        reader.bytes(reader.number(1) * 8 + 4);
        head = reader.done();
    } else {
        creatorId = reader.id();
        head = reader.bytes(reader.number(1));
    }
    const wraps = Array.from({ length: reader.number(1) }, (): Wrap => ({
        recipientId: reader.id(),
        dmKeyId: toHex(reader.bytes(8)),
        sealed: reader.bytes(SEALED_KEY_BYTES)
    }));
    reader.end();

    const { epoch, replaces, allowedIds } = readHead(head);
    if (!allowedIds.includes(senderId) || !allowedIds.includes(creatorId)) throw new Error("Not let in");
    // Otherwise somebody who wasn't let in could make a copy for themselves, and Discord could show it as the user's own
    const recipientIds = wraps.map(({ recipientId }) => recipientId);
    if (new Set(recipientIds).size !== recipientIds.length || recipientIds.some(recipient => recipient === senderId || !allowedIds.includes(recipient))) throw new Error("Invalid copy");
    return { epoch, replaces, allowedIds, creatorId, senderId, head, channelId, keyId: toHex(hashHead(channelId, creatorId, head).slice(0, 8)), wraps };
}

export type GroupKeyMessage = ReturnType<typeof readGroupKey>;
export interface Opened {
    session: GroupSession;
    /** Otherwise somebody with an old key could have made it, so it is only good for reading */
    isCurrent: boolean;
}

/**
 * findDmKey finds a key with a member, also an old one. Chats with a warning have no current key.
 * Returns undefined if there is no valid copy for this user, or its key is missing
 */
export function openGroupKey(message: GroupKeyMessage, userId: string, findDmKey: (partnerId: string, keyId: string) => { key: MessageKey; isCurrent: boolean; } | undefined): Opened | undefined {
    const { channelId, creatorId, senderId, head, wraps } = message;
    const groupHash = hashHead(channelId, creatorId, head);
    // Another device of this user made it, so the copies of the others are used
    const candidates = senderId === userId ? wraps : wraps.filter(it => it.recipientId === userId);
    for (const { recipientId, dmKeyId, sealed } of candidates) {
        const found = findDmKey(senderId === userId ? recipientId : senderId, dmKeyId);
        if (!found) continue;
        let key: Uint8Array;
        try {
            key = wrapCipher(found.key, groupHash, senderId, recipientId).decrypt(sealed);
        } catch {
            continue;
        }
        const session = createSession(key, head, channelId, creatorId);
        if (session) return { session, isCurrent: found.isCurrent };
    }
}

// Which key counts

const isZero = (keyId: string) => keyId === NO_KEY_ID;
const isSubset = (ids: string[], of: string[]) => ids.every(it => of.includes(it));

/** Keys that are already there stay as they are */
export function addGroupKeys(group: GroupChat, ...keys: GroupKey[]): GroupChat {
    const missing = keys.filter(({ keyId }, i) => !group.keys.some(key => key.keyId === keyId) && keys.findIndex(key => key.keyId === keyId) === i);
    const all = [...group.keys, ...missing].sort((a, b) => (a.until || Infinity) - (b.until || Infinity) || 0);
    return { ...group, keys: all.slice(-MAX_KEYS), isSecure: true };
}

const toReadOnly = ({ epoch, keyId, secret }: MessageKey, until: number): GroupKey => ({ epoch, keyId, secret, until });

/** What the user decided goes on until somebody builds on a key with it */
function updateChange(change: Change, userId: string, { keyId, replaces, allowedIds }: GroupSession): Change | undefined {
    const isDone = allowedIds.includes(userId) === change.isLetIn;
    const isSharing = isDone && change.withHistory === true && !change.isShared;
    if (change.keyId === undefined) return isDone ? { ...change, keyId } : change;
    // Somebody who knew about it made this one, so it is their decision now
    if (replaces === change.keyId) return isSharing ? { ...change, keyId } : undefined;
    return { ...change, keyId: isDone ? keyId : undefined };
}

function useKey(group: GroupChat, session: GroupSession, userId: string, time: number, now: number): GroupChat {
    const { current, keys } = group;
    const { allowedIds, keyId } = session;
    const isContinued = current !== undefined && isSubset(current.allowedIds, allowedIds);
    const changes = Object.entries(group.changes).flatMap(([member, change]) => {
        const updated = updateChange(change, member, session);
        return updated ? [[member, updated]] : [];
    });
    return addGroupKeys({
        ...group,
        current: session,
        next: undefined,
        keys: keys.filter(key => key.keyId !== keyId).map(key => key.until ? key : { ...key, until: time }),
        proofKeys: isContinued ? [...group.proofKeys, keyId].slice(-MAX_PROOF_KEYS) : [keyId],
        linked: group.linked?.keyId === keyId ? undefined : group.linked,
        changes: Object.fromEntries(changes),
        gone: [],
        joinedAt: current && !group.wantsIn ? group.joinedAt : time,
        wantsIn: undefined,
        other: undefined,
        legacyIds: undefined,
        since: now,
        messages: 0,
        isStale: false
    }, toReadOnly(session, 0));
}

export interface KeyContext {
    userId: string;
    /** Everybody who is in the group now, with the user */
    userIds: string[];
    /** When the message was sent */
    time: number;
    now: number;
}

/** Call this for each group key in the order of the chat. The newest one counts, if its sender was let in, so everybody uses the same one */
export function handleGroupKey(before: GroupChat, message: GroupKeyMessage, opened: Opened | undefined, { userId, userIds, time, now }: KeyContext): GroupChat {
    const { keyId, senderId, replaces, creatorId, head, epoch, allowedIds, wraps } = message;
    if (before.seen.includes(keyId)) return before;
    const group: GroupChat = { ...before, seen: [...before.seen, keyId].slice(-MAX_SEEN), made: before.made.filter(it => it.keyId !== keyId) };
    if (!userIds.includes(senderId)) return group;
    const { current, next } = group;
    // Two people started at the same time, and the other one was first
    if (isZero(replaces) && (current || next?.head)) return group;
    const isMember = current?.allowedIds.includes(senderId) ?? false;
    // Somebody who can't read yet follows what everybody can see, so that only people who are in can let them in
    const isNext = next?.allowedIds ? [...next.allowedIds, userId].includes(senderId) : !current;
    const canFollow = isMember || group.wantsIn?.includes(senderId) || isNext && (!current || group.wantsIn !== undefined);
    if (!canFollow && !isMember && !isNext) return { ...group, other: { id: senderId, allowedIds } };
    // Those who were in already and ask again still wait for an answer
    const known = next?.allowedIds ?? current?.allowedIds ?? [];
    group.asked = without(group.asked, ...allowedIds.filter(member => group.changes[member] || !known.includes(member)));
    if (canFollow && opened?.isCurrent) return useKey(group, opened.session, userId, time, now);

    const isLocked = opened === undefined && senderId !== userId && wraps.some(({ recipientId }) => recipientId === userId);
    const waiting: GroupChat = { ...group, isSecure: true, next: { epoch, keyId, time, since: now, creatorId, head, allowedIds, isLocked } };
    // Messages with it can be read, but that's all
    return opened && canFollow ? addGroupKeys(waiting, toReadOnly(opened.session, time)) : waiting;
}

/** A copy of a key that is already in the chat, from somebody else who has it */
export function handleGroupShare(group: GroupChat, { keyId, senderId }: Pick<GroupKeyMessage, "keyId" | "senderId">, opened: Opened | undefined, { userId, userIds, time, now }: KeyContext): GroupChat {
    const { current, next, linked } = group;
    if (!opened || !userIds.includes(senderId) || current?.keyId === keyId) return group;
    if (current && ![...current.allowedIds, ...group.wantsIn ?? []].includes(senderId)) return group;
    const isExpected = next ? next.keyId === keyId : !current && (linked?.keyId ?? group.keys.at(-1)?.keyId) === keyId;
    if (isExpected && opened.isCurrent) return useKey({ ...group, seen: addId(group.seen, keyId) }, opened.session, userId, next?.time ?? time, now);
    return isExpected || group.seen.includes(keyId) ? addGroupKeys(group, toReadOnly(opened.session, time)) : group;
}

/** Keeps track of who has no copy of the newest key yet */
export function updateLacking(group: GroupChat, { keyId, senderId, allowedIds, wraps }: GroupKeyMessage, isShare: boolean): GroupChat {
    if ((group.next ?? group.current)?.keyId !== keyId) return group;
    const have = [senderId, ...wraps.map(({ recipientId }) => recipientId)];
    return { ...group, lacking: (isShare ? group.lacking : allowedIds).filter(it => !have.includes(it)) };
}

/** A linked device gave the key itself. The list comes from the chat */
export function openLinkedKey(group: GroupChat, { keyId, head, channelId, creatorId }: Pick<GroupKeyMessage, "keyId" | "head" | "channelId" | "creatorId">): Opened | undefined {
    const { linked } = group;
    const session = linked?.keyId === keyId ? createSession(linked.key, head, channelId, creatorId) : undefined;
    return session && { session, isCurrent: true };
}

/** Somebody wrote with a key that isn't known here, so its message may have been deleted */
export function handleUnknownKey(group: GroupChat, { epoch, keyId }: { epoch: number; keyId: string; }, senderId: string, time: number, now: number): GroupChat {
    const { current, next, seen } = group;
    const isNewer = current && current.allowedIds.includes(senderId) && epoch > (next ?? current).epoch;
    return isNewer && !seen.includes(keyId) ? { ...group, next: { epoch, keyId, time, since: now } } : group;
}

/** Who can read the next key. Undefined if this device can't know that: then it has to wait for a copy, or the user isn't let in */
export function getAllowed(group: GroupChat, userId: string, userIds: string[], now: number): string[] | undefined {
    const { current, next, legacyIds, gone } = group;
    const inGroup = (ids: string[]) => ids.filter(it => userIds.includes(it) && !gone.includes(it));
    if (!current) return next || !legacyIds ? undefined : inGroup(addId(legacyIds, userId));
    if (!next) return inGroup(current.allowedIds);
    const { allowedIds = current.allowedIds } = next;
    if (!allowedIds.includes(userId)) return;
    // Nobody is let in because of a list that could be made up, but it's better to wait for a copy than to undo that
    const isUnclear = !next.allowedIds || !isSubset(allowedIds, current.allowedIds);
    return isUnclear && now - next.since < COPY_WAIT_MS ? undefined : inGroup(allowedIds.filter(it => current.allowedIds.includes(it)));
}

/** The key that a new one replaces. If this device doesn't know who the newest one lets in, its maker has to notice that */
export const getReplaced = ({ current, next }: GroupChat): { epoch: number; keyId: string; } | undefined => {
    if (!next?.head) return current;
    return !current || isSubset(next.allowedIds!, current.allowedIds) ? next : { epoch: next.epoch, keyId: current.keyId };
};

// PAIR

const PROOF_BYTES = 32;

const createProof = ({ keyId, secret }: MessageKey, senderId: string, partnerId: string, bytes: Uint8Array) =>
    mac(derive(secret, "pair proof", concat(id(senderId), id(partnerId))), concat(hexToBytes(keyId), bytes));

/** An exchange message for one member of the group. proofKey is the group key that shows that somebody in there wrote it */
export const createPair = (senderId: string, partnerId: string, bytes: Uint8Array, proofKey?: MessageKey) =>
    toText(concat(header(Type.Pair), id(partnerId), proofKey ? createProof(proofKey, senderId, partnerId, bytes) : NO_KEY, bytes));

export const isFirstInit = (type: number, bytes: Uint8Array) => type === Type.Init && isFresh(readInit(bytes).base);
/** The init that needs the same kind of proof as this message, or undefined if it must not have one */
export const getProvenInit = (type: number, bytes: Uint8Array) => {
    if (isFirstInit(type, bytes)) return toHex(hashInit(bytes));
    return type === Type.Reply && readReply(bytes).epoch === 1 ? toHex(readReply(bytes).initHash) : undefined;
};

export function readPair(bytes: Uint8Array, senderId: string) {
    const reader = startReading(bytes, Type.Pair);
    const partnerId = reader.id();
    const proof = reader.bytes(PROOF_BYTES);
    const inner = reader.rest();
    const [type] = inner.slice(6);
    startReading(inner, type);
    const isAllowed = [Type.Init, Type.Reply, Type.Confirm, Type.Devices].some(it => it === type)
        || type === Type.Request && readRequest(inner).wanted !== Wanted.GroupKey;
    const hasProof = !isEqual(proof, NO_KEY);
    if (partnerId === senderId || !isAllowed || hasProof && !getProvenInit(type, inner)) throw new Error("Invalid message for a member");
    return { partnerId, proof: hasProof ? proof : undefined, type, bytes: inner };
}

/** Returns the id of the group key that it was made with */
export const checkProof = ({ keys, proofKeys }: GroupChat, proof: Uint8Array, senderId: string, partnerId: string, bytes: Uint8Array) =>
    proofKeys.find(keyId => {
        const key = keys.find(it => it.keyId === keyId);
        return key && isEqual(createProof(key, senderId, partnerId, bytes), proof);
    });

// JOIN

const JOIN_TAG_BYTES = 8;

const createJoinTag = ({ secret }: MessageKey, channelId: string, fromId: string, toId: string, init: Uint8Array) =>
    mac(derive(secret, "join", concat(id(channelId), id(fromId), id(toId))), hashInit(init)).slice(0, JOIN_TAG_BYTES);

/** keyId is the key that the user wants to have. dmKeys are the keys with members that this device still has, so they don't start from the beginning */
export function createJoin(channelId: string, userId: string, keyId: string, init: Uint8Array, dmKeys: Record<string, MessageKey>) {
    const tags = Object.entries(dmKeys).map(([memberId, key]) => createJoinTag(key, channelId, userId, memberId, init));
    return concat(header(Type.Join), hexToBytes(keyId), uint(tags.length, 1), ...tags, init);
}

export function readJoin(bytes: Uint8Array) {
    const reader = startReading(bytes, Type.Join);
    const keyId = toHex(reader.bytes(8));
    const tags = Array.from({ length: reader.number(1) }, () => reader.bytes(JOIN_TAG_BYTES));
    const init = reader.rest();
    if (tags.length >= MAX_MEMBERS || !isFirstInit(Type.Init, init)) throw new Error("Invalid start");
    return { keyId, tags, init, hash: toHex(hashInit(init)) };
}

/** Whether somebody who wants to join has one of these keys with the user */
export const hasJoinKey = ({ tags, init }: ReturnType<typeof readJoin>, channelId: string, senderId: string, userId: string, keys: MessageKey[]) =>
    keys.some(key => tags.some(tag => isEqual(tag, createJoinTag(key, channelId, senderId, userId, init))));

// GROUP_HISTORY

const historyKey = (dmKey: MessageKey, channelId: string, fromId: string, toId: string) =>
    derive(dmKey.secret, "group history", concat(id(channelId), id(fromId), id(toId)));

/** Older keys for somebody who was let in, only for reading */
export function createHistory(channelId: string, userId: string, recipientId: string, dmKey: MessageKey, keys: GroupKey[], random: Random) {
    const head = concat(header(Type.GroupHistory), id(recipientId), hexToBytes(dmKey.keyId));
    const entries = keys.slice(-MAX_HISTORY).map(({ epoch, keyId, until, secret }) => concat(uint(epoch, 4), hexToBytes(keyId), uint(until, 6), secret));
    return toText(concat(head, seal(historyKey(dmKey, channelId, userId, recipientId), concat(uint(entries.length, 1), ...entries), head, random)));
}

export function readHistory(bytes: Uint8Array) {
    const reader = startReading(bytes, Type.GroupHistory);
    const recipientId = reader.id();
    const dmKeyId = toHex(reader.bytes(8));
    return { recipientId, dmKeyId, head: reader.done(), sealed: reader.rest() };
}

/** Throws if the key is wrong */
export function openHistory({ recipientId, head, sealed }: ReturnType<typeof readHistory>, channelId: string, senderId: string, dmKey: MessageKey): GroupKey[] {
    const reader = read(open(historyKey(dmKey, channelId, senderId, recipientId), sealed, head));
    const keys = Array.from({ length: reader.number(1) }, (): GroupKey => ({
        epoch: reader.number(4), keyId: toHex(reader.bytes(8)), until: reader.number(6), secret: reader.bytes(32), sharedBy: senderId
    }));
    reader.end();
    if (keys.length > MAX_HISTORY || keys.some(({ until }) => !until)) throw new Error("Invalid keys");
    return keys;
}

export function addSharedKeys(group: GroupChat, keys: GroupKey[]): GroupChat {
    const room = Math.max(MAX_SHARED_KEYS - group.keys.filter(({ sharedBy }) => sharedBy).length, 0);
    const missing = keys.filter(({ keyId }) => !group.keys.some(key => key.keyId === keyId));
    return room ? addGroupKeys(group, ...missing.slice(-room)) : group;
}
