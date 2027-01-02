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
import { header, hexToBytes, MessageKey, parse, readRequest, readText, startReading, toText, Type, Wanted } from "./messages";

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
/** People who aren't in anymore, and the keys since then */
const MAX_OUT = 200;
const MAX_KEYS_SINCE = 50;
/** The numbers are only for people, the order in the chat decides */
const MAX_EPOCH = 2 ** 31;
/** So that nobody can use up the numbers. Some keys can be missing because their message was deleted */
const MAX_EPOCH_STEP = 1000;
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

/**
 * Who is in a secure chat. This follows only from messages that everybody can see, in their order, so all devices that read
 * the same messages know the same, no matter when they read them and which keys they have
 */
interface Roster {
    /** Missing for the last key of version 1.1 */
    keyId?: string;
    /** The list of the newest key */
    allowedIds: string[];
    /**
     * Who was removed or left, and the keys since then. If they are in a newer list, its maker decided that again,
     * except if the key replaces one from before they were out. Then the maker didn't know about it yet
     */
    out: Record<string, string[]>;
    /** Ids of all keys so far. Another one that is replaced was deleted from the chat, and its maker knew more than this device */
    seen: string[];
}

/** Another secure chat in the same group. Only the user can decide to go there */
export interface OtherChat extends NextKey {
    /** Who says that these people are in */
    makerId: string;
    creatorId: string;
    head: Uint8Array;
    allowedIds: string[];
    out: Roster["out"];
    seen: Roster["seen"];
    /** The message with this key. Missing if this device used that chat before */
    message?: { id: string; senderId: string; text: string; };
    /**
     * It goes on from a key that this device never saw. So the chat that the user follows may have become this one:
     * somebody who was removed could have deleted the key that let in its maker. Once the user is in, nothing may be sent before they decided
     */
    isUndecided?: boolean;
    /** People in the group who weren't in this chat at some point. If it turns out to be the one that the user follows, they were out there too */
    absent?: string[];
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
    /** It showed the key of the 1:1 chat, which the user replaced for this group, see Pair.replacesDm */
    hasDmKey?: boolean;
    isIgnored?: boolean;
    /** The user was told, so another wish of the same person is nothing new */
    isAnnounced?: boolean;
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
    /** The user accepted this one instead of this key of the 1:1 chat, which the partner lost. It ends once the 1:1 chat has another key */
    replacesDm?: string;
    /** Keys that an unlinked device has. Nothing is locked with them */
    unsafe?: string[];
}

/** This user's own wish to join */
export interface Join {
    /** The private keys that members can answer with. Gone once the user is in, or after a month */
    pending: Pending[];
    /** When the newest one was made, and when the user first asked */
    time: number;
    since: number;
    /** Replies that aren't used for anything until their sender also lets the user in */
    answers: { memberId: string; text: string; id: string; }[];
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
    /** Keys that only people who are in have. Proofs are made with these, so there are none as long as somebody else has the newest key */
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
    /** See Roster */
    out: Roster["out"];
    /** Who was out at some point since the current key. Only a newer key that this device can open shows that somebody really let them in again */
    doubted: string[];
    /** Members that were seen using this plugin */
    withPlugin: string[];
    join?: Join;
    /** Started by people who aren't in this one */
    others: OtherChat[];
    /** Makers of chats that the user already decided about, so nobody can keep on asking */
    decidedIds: string[];
    /** There are keys, but it isn't clear which chat the others use. So none is followed before the user chose one */
    isUnclear?: boolean;
    /** The user wants to start from the beginning with this key, whatever the others use */
    restart?: string;
    /** Who could read with the last key of version 1.1, which had no list */
    legacyIds?: string[];
    isSecure: boolean;
    /** Somebody who shouldn't have the current key could have it */
    isStale: boolean;
    since: number;
    messages: number;
}

export const createGroup = (): GroupChat => ({
    keys: [], made: [], seen: [], seenJoins: [], proofKeys: [], pairs: {}, asked: {}, changes: {}, lacking: [], out: {}, doubted: [], others: [], decidedIds: [], withPlugin: [], isSecure: false, isStale: false, since: 0, messages: 0
});

/** Takes what versions before 1.2 saved */
export function upgradeGroup(saved: any, userId: string): GroupChat {
    if (saved.pairs) return { ...createGroup(), ...saved };
    const { keys = [], isSecure = false, state } = saved;
    return { ...createGroup(), keys, isSecure, seen: state?.seen ?? [], legacyIds: state?.session && addId(state.session.readerIds, userId) };
}

const sortIds = (ids: string[]) => Array.from(new Set(ids)).sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
const without = <T>(record: Record<string, T>, ...names: string[]) => Object.fromEntries(Object.entries(record).filter(([name]) => !names.includes(name)));
const addIds = (ids: string[], added: string[] = []) => added.reduce(addId, ids);
export const addId = (ids: string[], added: string) => ids.includes(added) ? ids : [...ids, added];

/** The newest list that is known, also if this device can't open its key. Undefined if no chat is followed yet */
export const getList = ({ current, next, legacyIds }: GroupChat): string[] | undefined => next?.allowedIds ?? current?.allowedIds ?? legacyIds;

const isIn = ({ allowedIds, out }: Pick<Roster, "allowedIds" | "out">, memberId: string) => allowedIds.includes(memberId) && !(memberId in out);

/** The newest list decides about everything that somebody sends, and nobody is in again without a new decision */
export const isReader = (group: GroupChat, memberId: string) => isIn({ allowedIds: getList(group) ?? [], out: group.out }, memberId);

/** What this device can't check isn't enough to use a key from somebody, or to let them in with an own one */
const isTrusted = ({ current, doubted }: GroupChat, memberId: string) => !current || current.allowedIds.includes(memberId) && !doubted.includes(memberId);
export const canFollow = (group: GroupChat, memberId: string) => isReader(group, memberId) && isTrusted(group, memberId);

/** Whether the user has to decide first if this is still the right chat, see OtherChat.isUndecided */
export const mustChoose = ({ others }: GroupChat) => others.some(({ isUndecided }) => isUndecided);

/** Whether this device has the newest key and the user is in */
export const isActive = (group: GroupChat, userId: string) => group.current !== undefined && !group.next && isReader(group, userId) && !mustChoose(group);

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
    const isValid = epoch >= 1 && epoch <= MAX_EPOCH && (epoch === 1 || !isZero(replaces)) && memberIds.length <= MAX_MEMBERS && sortIds(memberIds).join() === memberIds.join() && bits < 2 ** memberIds.length;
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
    // Anybody that this user has a key with could have made an own one and its copies. Linked devices get the key with DEVICES
    const wrap = senderId === userId ? undefined : wraps.find(({ recipientId }) => recipientId === userId);
    const found = wrap && findDmKey(senderId, wrap.dmKeyId);
    if (!found) return;
    try {
        const key = wrapCipher(found.key, hashHead(channelId, creatorId, head), senderId, userId).decrypt(wrap.sealed);
        const session = createSession(key, head, channelId, creatorId);
        return session && { session, isCurrent: found.isCurrent };
    } catch {
        // The copy is broken
    }
}

// Which key counts

const isZero = (keyId: string) => keyId === NO_KEY_ID;
const isSubset = (ids: string[], of: string[]) => ids.every(it => of.includes(it));

/** Keys that are already there stay as they are. What members shared can be wrong, so there can be several with the same id, until there is the real one */
export function addGroupKeys(group: GroupChat, ...keys: GroupKey[]): GroupChat {
    const isSame = (a: GroupKey, b: GroupKey) => a.keyId === b.keyId && (!b.sharedBy || a.sharedBy !== undefined && isEqual(a.secret, b.secret));
    const missing = keys.filter((key, i) => ![...group.keys, ...keys.slice(0, i)].some(it => isSame(key, it)));
    const real = missing.filter(({ sharedBy }) => !sharedBy).map(({ keyId }) => keyId);
    const all = [...group.keys.filter(({ keyId }) => !real.includes(keyId)), ...missing].sort((a, b) => (a.until || Infinity) - (b.until || Infinity) || 0);
    return { ...group, keys: all.slice(-MAX_KEYS), isSecure: true };
}

const toReadOnly = ({ epoch, keyId, secret }: MessageKey, until: number): GroupKey => ({ epoch, keyId, secret, until });

/** What the user decided goes on until somebody builds on a key with it */
function updateChange(change: Change, userId: string, { keyId, replaces, allowedIds }: GroupSession, out: Roster["out"]): Change | undefined {
    const isDone = isIn({ allowedIds, out }, userId) === change.isLetIn;
    const isSharing = isDone && change.withHistory === true && !change.isShared;
    if (change.keyId === undefined) return isDone ? { ...change, keyId } : change;
    // Somebody who knew about it made this one, so it is their decision now
    if (replaces === change.keyId) return isSharing ? { ...change, keyId } : undefined;
    return { ...change, keyId: isDone ? keyId : undefined };
}

/** Somebody removed them after the user let them in, maybe in a key that this device missed. That counts even if the new key can't be opened */
const keepChanges = ({ changes, seen }: GroupChat, { replaces, allowedIds }: GroupKeyMessage): GroupChat["changes"] =>
    Object.fromEntries(Object.entries(changes).filter(([member, { isLetIn, keyId }]) => !isLetIn || allowedIds.includes(member) || keyId !== replaces && seen.includes(replaces)));

/** The ones who aren't in the Discord group go first, because somebody could make them up. If they really come back, Discord says so in the chat */
const limitOut = (out: [string, string[]][], userIds: string[]): Roster["out"] => {
    const isHere = ([member]: [string, string[]]) => userIds.includes(member);
    return Object.fromEntries((out.length > MAX_OUT ? [...out.filter(it => !isHere(it)), ...out.filter(isHere)] : out).slice(-MAX_OUT));
};

/** What a new key says about who is out. userIds: who is in the Discord group */
function countKey({ allowedIds: before, out, seen }: Roster, { keyId, replaces, allowedIds }: Pick<GroupKeyMessage, "keyId" | "replaces" | "allowedIds">, userIds: string[]): Roster["out"] {
    const known = [...Object.entries(out), ...before.filter(it => !(it in out)).map((it): [string, undefined] => [it, undefined])];
    return limitOut(known.flatMap(([member, keyIds]): [string, string[]][] => {
        if (!allowedIds.includes(member)) return [[member, [...keyIds ?? [], keyId].slice(-MAX_KEYS_SINCE)]];
        return keyIds && !keyIds.includes(replaces) && seen.includes(replaces) ? [[member, keyIds]] : [];
    }), userIds);
}

/** The same for people who left the Discord group or were added to it. Somebody who still has the newest key needs a key without them first */
const countMoved = ({ keyId, allowedIds, out }: Omit<Roster, "seen">, memberIds: string[], userIds: string[]): Roster["out"] =>
    limitOut(Object.entries({ ...out, ...Object.fromEntries(memberIds.map(it => [it, allowedIds.includes(it) || !keyId ? [] : [keyId]])) }), userIds);

/** Whoever is out may have the current key */
const updateTrust = (group: GroupChat): GroupChat => {
    const lost = group.current?.allowedIds.filter(it => it in group.out) ?? [];
    return lost.length ? { ...group, proofKeys: [], doubted: Array.from(new Set([...group.doubted, ...lost])) } : group;
};

/** Discord says in the chat that these people left the group or were added to it. Everything about them starts from the beginning */
export function handleMoved(group: GroupChat, memberIds: string[], userId: string, userIds: string[]): GroupChat {
    const allowedIds = getList(group);
    return updateTrust({
        ...group,
        out: allowedIds ? countMoved({ keyId: getNewest(group)?.keyId, allowedIds, out: group.out }, memberIds, userIds) : group.out,
        others: group.others.map(chat => ({ ...chat, out: countMoved(chat, memberIds, userIds) })),
        asked: without(group.asked, ...memberIds),
        changes: without(group.changes, ...memberIds),
        join: memberIds.includes(userId) ? undefined : group.join
    });
}

function useKey(group: GroupChat, session: GroupSession, time: number, now: number): GroupChat {
    const { current, keys, out } = group;
    const { allowedIds, keyId } = session;
    const isContinued = current !== undefined && isSubset(current.allowedIds, allowedIds);
    const changes = Object.entries(group.changes).flatMap(([member, change]) => {
        const updated = updateChange(change, member, session, out);
        return updated ? [[member, updated]] : [];
    });
    return addGroupKeys({
        ...group,
        current: session,
        next: undefined,
        keys: keys.filter(key => key.keyId !== keyId).map(key => key.until ? key : { ...key, until: time }),
        proofKeys: allowedIds.some(it => it in out) ? [] : isContinued ? [...group.proofKeys, keyId].slice(-MAX_PROOF_KEYS) : [keyId],
        linked: undefined,
        changes: Object.fromEntries(changes),
        doubted: [],
        // Nobody else can answer it after this, so nobody can pretend that they did
        join: undefined,
        isUnclear: undefined,
        restart: undefined,
        legacyIds: undefined,
        since: now,
        messages: 0,
        isStale: false
    }, toReadOnly(session, 0));
}

const toNext = ({ epoch, keyId, creatorId, head, allowedIds }: Pick<GroupKeyMessage, "epoch" | "keyId" | "creatorId" | "head" | "allowedIds">, time: number, since: number) => ({ epoch, keyId, time, since, creatorId, head, allowedIds });

/** The newest key with a list */
const getNewest = ({ current, next, since }: GroupChat): ReturnType<typeof toNext> | undefined =>
    next?.head ? { ...next, head: next.head, creatorId: next.creatorId!, allowedIds: next.allowedIds! } : current && toNext(current, since, since);

/** The user asks to be let in again, so from now on this is like the first time: the others decide who is in. What could be read stays readable */
export const stopReading = (group: GroupChat, time: number): GroupChat => ({
    ...group,
    current: undefined,
    next: getNewest(group),
    doubted: [],
    keys: group.keys.map(key => key.until ? key : { ...key, until: time }),
    changes: {},
    lacking: []
});

/** Stops following a chat, because the user chose another one */
function leaveChat(group: GroupChat, time: number): GroupChat {
    const { others, out, seen } = group;
    const left = getNewest(group);
    return {
        ...stopReading(group, time),
        next: undefined,
        out: {},
        others: left ? [...others.filter(({ makerId }) => makerId !== left.creatorId), { ...left, makerId: left.creatorId, out, seen: seen.slice(-MAX_KEYS_SINCE) }] : others,
        legacyIds: undefined
    };
}

/** Whether a key can come after this one in the same chat */
const isNext = (newest: { epoch: number; }, { replaces, epoch }: Pick<GroupKeyMessage, "replaces" | "epoch">) => !isZero(replaces) && epoch <= newest.epoch + MAX_EPOCH_STEP;

/** The one of the other chats that a key belongs to */
function findOther(others: OtherChat[], message: GroupKeyMessage): OtherChat | undefined {
    const possible = others.filter(chat => isIn(chat, message.senderId) && isNext(chat, message));
    return others.find(({ keyId }) => keyId === message.keyId) ?? possible.find(({ keyId }) => keyId === message.replaces) ?? possible[0];
}

const getOut = (before: OtherChat | undefined, message: GroupKeyMessage, userIds: string[]) =>
    !before ? {} : before.keyId === message.keyId ? before.out : countKey(before, message, userIds);

const getAbsent = (chat: Pick<Roster, "allowedIds" | "out">, userIds: string[]) => userIds.filter(it => !isIn(chat, it));

/** Somebody who is in one of the other chats goes on with that one, and everybody else starts an own one. Nobody uses more than one */
function addChat({ current, others }: GroupChat, message: GroupKeyMessage, { time, now, message: raw, userIds = [] }: KeyContext, isUndecided?: boolean): OtherChat[] {
    const before = findOther(others, message);
    const seen = addId(before?.seen ?? [], message.keyId).slice(-MAX_KEYS_SINCE);
    const replaced = others.filter(it => it === before || it.makerId === message.senderId);
    const chat = { ...toNext(message, time, now), makerId: message.senderId, message: raw, out: getOut(before, message, userIds), seen, isUndecided: isUndecided || replaced.some(it => it.isUndecided) || undefined };
    const absent = sortIds([...replaced.flatMap(it => it.absent ?? []), ...getAbsent(chat, [...userIds, ...current?.allowedIds ?? []])]);
    return [...others.filter(it => !replaced.includes(it)), { ...chat, absent }].slice(-MAX_MEMBERS);
}

/** The user has this key from before, so a message with it can only be a repeated one */
export const isReplaced = ({ keys, linked }: GroupChat, keyId: string) => keyId !== linked?.keyId && keys.some(key => key.keyId === keyId && key.until > 0);

export interface KeyContext {
    userId: string;
    /** When the message was sent */
    time: number;
    now: number;
    /** The message itself, for chats that the user can choose later */
    message?: OtherChat["message"];
    /** Who is in the Discord group */
    userIds?: string[];
    /** If no chat is followed yet: the keys of the only one in this group, see findChat */
    start?: string[];
}

/** Call this for each group key in the order of the chat. The newest one counts, if its sender was let in, so everybody uses the same one */
export function handleGroupKey(before: GroupChat, message: GroupKeyMessage, opened: Opened | undefined, context: KeyContext): GroupChat {
    const { userId, time, now, start = [], userIds = [] } = context;
    const { keyId, senderId, allowedIds, wraps } = message;
    if (before.seen.includes(keyId) || before.others.some(chat => chat.seen.includes(keyId)) || isReplaced(before, keyId)) return before;
    const made = before.made.filter(it => it.keyId !== keyId);
    const isMade = made.length < before.made.length;
    const isRestart = before.restart === keyId;
    const group = isRestart ? leaveChat(stayInChat(before, before.others.map(it => it.keyId)), time) : before;
    const list = getList(group);
    const newest = getNewest(group);
    const isCounted = isRestart || (list ? isReader(group, senderId) && (!newest || isNext(newest, message)) : start.includes(keyId) || group.linked?.keyId === keyId);
    if (!isCounted) {
        const { replaces } = message;
        const isUndecided = list !== undefined && !isZero(replaces) && !group.decidedIds.includes(senderId) && ![group, ...group.others].some(({ seen }) => seen.includes(replaces));
        // Somebody who is out can start another one, but not go on with this one
        const isOther = isUndecided || isZero(replaces) || findOther(group.others, message) !== undefined;
        if (isMade || isReader(group, senderId) || !isOther && (list?.includes(senderId) || senderId in group.out)) return { ...group, made };
        return { ...group, isSecure: true, isUnclear: list ? undefined : true, others: addChat(group, message, context, isUndecided) };
    }

    const other = list ? undefined : findOther(group.others, message);
    // Somebody who is in both goes on with the other one here, so now they are the same
    const same = group.others.filter(it => it !== other && isIn(it, senderId) && it.seen.includes(message.replaces));
    const doubted = addIds(group.doubted, same.flatMap(it => [...it.absent ?? [], ...getAbsent(it, group.current?.allowedIds ?? [])]));
    const out = list ? countKey({ ...group, allowedIds: list }, message, userIds) : getOut(other, message, userIds);
    const seen = [...addIds(group.seen, other?.seen), keyId].slice(-MAX_SEEN);
    // Those who were in already and ask again still wait for an answer
    const asked = without(group.asked, ...allowedIds.filter(member => !(member in out) && (group.changes[member] || !isReader(group, member))));
    const others = group.others.filter(it => it !== other && !same.includes(it));
    const counted = updateTrust({ ...group, doubted, asked, seen, made, out, changes: keepChanges(group, message), others });
    if (opened?.isCurrent && (!list || canFollow({ ...group, doubted }, senderId))) return useKey(counted, opened.session, time, now);

    const isLocked = opened === undefined && senderId !== userId && wraps.some(({ recipientId }) => recipientId === userId);
    const waiting: GroupChat = { ...counted, isSecure: true, isUnclear: undefined, next: { ...toNext(message, time, now), isLocked } };
    // Messages with it can be read, but that's all
    return opened ? addGroupKeys(waiting, toReadOnly(opened.session, time)) : waiting;
}

/** A copy of a key that is already in the chat, from somebody else who has it */
export function handleGroupShare(group: GroupChat, message: GroupKeyMessage, opened: Opened | undefined, context: KeyContext): GroupChat {
    const { userId, time, now, userIds = [] } = context;
    const { keyId, senderId, epoch } = message;
    const { current, next, linked, others } = group;
    if (current?.keyId === keyId) return group;
    const list = getList(group);
    if (!list && linked?.keyId !== keyId) {
        const isOlder = others.some(chat => chat.keyId !== keyId && (chat.seen.includes(keyId) || chat.epoch > epoch && isIn(chat, senderId)));
        if (senderId === userId || !context.message || isOlder || isReplaced(group, keyId)) return group;
        return { ...group, isSecure: true, isUnclear: true, others: addChat(group, message, context) };
    }
    if (!opened || list && !canFollow(group, senderId)) return group;
    const isExpected = (current || next?.head ? next : linked)?.keyId === keyId;
    if (isExpected && opened.isCurrent) {
        // It counts only once, and only now if its own message is missing
        const other = findOther(others, message);
        const out = next?.head ? group.out : list ? countKey({ ...group, allowedIds: list }, message, userIds) : getOut(other, message, userIds);
        return useKey({ ...group, seen: addId(addIds(group.seen, other?.seen), keyId), out, others: list ? others : others.filter(it => it !== other) }, opened.session, next?.time ?? time, now);
    }
    return isExpected || group.seen.includes(keyId) ? addGroupKeys(group, toReadOnly(opened.session, time)) : group;
}

/** The user saw these chats and stays in the one that they follow */
export function stayInChat(group: GroupChat, keyIds: string[]): GroupChat {
    const decided = group.others.filter(({ keyId, isUndecided }) => isUndecided && keyIds.includes(keyId));
    return {
        ...group,
        others: group.others.map(chat => decided.includes(chat) ? { ...chat, isUndecided: undefined } : chat),
        decidedIds: addIds(group.decidedIds, decided.map(({ makerId }) => makerId)).slice(-MAX_OUT)
    };
}

/** The user decided to follow this chat instead of all others. Its key may be usable right away, see OtherChat.message */
export function chooseChat(group: GroupChat, chat: OtherChat, now: number): GroupChat {
    const left = leaveChat(stayInChat(group, group.others.map(({ keyId }) => keyId).filter(keyId => keyId !== chat.keyId)), now);
    return { ...left, isUnclear: undefined, next: toNext(chat, chat.time, now), out: chat.out, seen: addId(addIds(left.seen, chat.seen), chat.keyId), others: left.others.filter(({ keyId }) => keyId !== chat.keyId) };
}

/**
 * For a device that sees a group for the first time: the keys of the chat that is used there. Undefined if its start isn't in these messages,
 * if there are texts that don't belong to it, if nobody is in it anymore, or if other people use another one. Then the user has to choose
 */
export function findChat(messages: { senderId: string; text: string; isEdited?: boolean; movedIds?: string[]; }[], channelId: string, userIds: string[]): string[] | undefined {
    const known = new Set<string>();
    const keyIds: string[] = [];
    const rivals: string[] = [];
    let chat: Roster & { epoch: number; } | undefined;
    for (const { senderId, text, isEdited, movedIds } of messages) {
        if (chat && movedIds) chat = { ...chat, out: countMoved(chat, movedIds, userIds) };
        // Somebody could have edited an older one with a newer key
        if (movedIds || isEdited) continue;
        try {
            const parsed = parse(text);
            if (parsed?.type === Type.Text && !known.has(readText(parsed.bytes).keyId)) return;
            if (parsed?.type !== Type.GroupKey) continue;
            const message = readGroupKey(parsed.bytes, Type.GroupKey, channelId, senderId);
            const { keyId, replaces, epoch, allowedIds } = message;
            if (!chat && !isZero(replaces)) return;
            if (!chat || isIn(chat, senderId) && isNext(chat, message)) {
                if (known.has(keyId)) continue;
                keyIds.push(keyId);
                chat = { keyId, epoch, allowedIds, out: chat ? countKey(chat, message, userIds) : {}, seen: keyIds };
            } else if (!isZero(replaces) && !(senderId in chat.out && known.has(replaces))) {
                // A key that let them in could be missing. Otherwise they just go on with one from before they were out
                rivals.push(senderId);
            }
            known.add(keyId);
        } catch {
            // Invalid messages change nothing
        }
    }
    // If everybody in there left, nobody can let the user in
    const isUsed = chat?.allowedIds.some(it => isIn(chat!, it));
    return isUsed && rivals.every(it => chat!.allowedIds.includes(it)) ? keyIds : undefined;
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
    const isNewer = current && isReader(group, senderId) && epoch > (next ?? current).epoch;
    return isNewer && !seen.includes(keyId) ? { ...group, next: { epoch, keyId, time, since: now } } : group;
}

/** Whether this device knows that the people in the newest list are really in */
const isListClear = ({ next, ...group }: GroupChat) => next?.allowedIds?.every(it => isTrusted(group, it)) ?? !next;

/** Who can read the next key. Undefined if this device can't know that: then it has to wait for a copy, or the user isn't let in */
export function getAllowed(group: GroupChat, userId: string, userIds: string[], now: number): string[] | undefined {
    const { current, next, legacyIds } = group;
    if (!canFollow(group, userId) || !current && (next || !legacyIds) || mustChoose(group)) return;
    // Nobody is let in because of a list that could be made up, but it's better to wait for a copy than to undo that
    if (next && !isListClear(group) && now - next.since < COPY_WAIT_MS) return;
    return getList(group)!.filter(it => userIds.includes(it) && canFollow(group, it));
}

/** The key that a new one replaces. If this device doesn't know who the newest one lets in, its maker has to notice that */
export const getReplaced = (group: GroupChat): { epoch: number; keyId: string; } | undefined => {
    const { current, next } = group;
    if (!next?.head) return current;
    return !current || isListClear(group) ? next : { epoch: next.epoch, keyId: current.keyId };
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
    const missing = keys.filter(({ keyId, secret }) => !group.keys.some(key => key.keyId === keyId && (!key.sharedBy || isEqual(key.secret, secret))));
    return room ? addGroupKeys(group, ...missing.slice(-room)) : group;
}
