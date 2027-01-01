/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { gcm } from "@noble/ciphers/aes.js";

import { concat, id, isEqual, toHex, uint } from "./bytes";
import { derive, hash, NONCE_BYTES, Random } from "./crypto";
import { header, MessageKey, startReading, toText, Type } from "./messages";

const SEALED_KEY_BYTES = 48;
/** More don't fit in one message */
export const MAX_MEMBERS = 20;
const COMMITMENT_BYTES = 32;
const MAX_SEEN = 500;
/** So that nobody can use up the numbers. They are only for people, the order in the chat decides */
const MAX_EPOCH = 2 ** 31;
/** Every key is only used once */
const NONCE = new Uint8Array(NONCE_BYTES);

export interface GroupSession extends MessageKey {
    creatorId: string;
    /** Sorted by id */
    memberIds: string[];
    /** Members that got a copy from the creator, so they can read */
    readerIds: string[];
    /** To give a copy to members that don't have one */
    key: Uint8Array;
    head: Uint8Array;
    /** Only if it came with the current key of a 1:1 chat. Otherwise somebody with an old key could have made it */
    canSend: boolean;
}

/** The newest group key in the chat, also if this user has no copy of it */
export interface GroupState {
    epoch: number;
    keyId: string;
    memberIds: string[];
    session?: GroupSession;
    /** Ids of all keys so far, so that repeating an old one doesn't bring it back */
    seen: string[];
}

interface Wrap {
    recipientId: string;
    /** The 1:1 key that it is locked with */
    dmKeyId: string;
    sealed: Uint8Array;
}

const sortIds = (ids: string[]) => Array.from(new Set(ids)).sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);

const hashHead = (channelId: string, creatorId: string, head: Uint8Array) =>
    hash("group", uint(2, 2), uint(2, 1), id(channelId), id(creatorId), head);

const wrapCipher = (dmKey: MessageKey, groupHash: Uint8Array, fromId: string, toId: string) =>
    gcm(derive(dmKey.secret, "group key", concat(groupHash, id(fromId), id(toId))), NONCE);

const wrap = (key: Uint8Array, groupHash: Uint8Array, fromId: string, recipientId: string, dmKey: MessageKey) =>
    concat(id(recipientId), uint(BigInt(`0x${dmKey.keyId}`), 8), wrapCipher(dmKey, groupHash, fromId, recipientId).encrypt(key));

const createGroupSession = (key: Uint8Array, head: Uint8Array, groupHash: Uint8Array, creatorId: string, readerIds: string[], canSend: boolean): GroupSession => ({
    epoch: readHead(head).epoch,
    memberIds: readHead(head).memberIds,
    keyId: toHex(groupHash.slice(0, 8)),
    secret: derive(key, "history", groupHash),
    creatorId,
    readerIds,
    key,
    head,
    canSend
});

/** Everybody can check that they got the same key */
const commitTo = (key: Uint8Array) => derive(key, "group commitment");

function readHead(head: Uint8Array) {
    const reader = startReading(head, Type.GroupKey);
    const epoch = reader.number(4);
    const commitment = reader.bytes(COMMITMENT_BYTES);
    const memberIds = Array.from({ length: reader.number(1) }, () => reader.id());
    reader.end();
    if (epoch < 1 || epoch > MAX_EPOCH || memberIds.length > MAX_MEMBERS || sortIds(memberIds).join() !== memberIds.join()) throw new Error("Invalid group key");
    return { epoch, memberIds, commitment };
}

/** dmKeys are the keys of the 1:1 chats with the members that have one */
export function createGroupKey(channelId: string, userId: string, memberIds: string[], dmKeys: Record<string, MessageKey>, current: GroupState | undefined, random: Random) {
    const members = sortIds([...memberIds, userId]);
    if (members.length > MAX_MEMBERS) throw new Error("Too many members");

    const key = random(32);
    const head = concat(header(Type.GroupKey), uint(Math.min((current?.epoch ?? 0) + 1, MAX_EPOCH), 4), commitTo(key), uint(members.length, 1), ...members.map(id));
    const groupHash = hashHead(channelId, userId, head);
    const recipients = members.filter(member => member !== userId && dmKeys[member]);
    const wraps = recipients.map(member => wrap(key, groupHash, userId, member, dmKeys[member]));
    return {
        session: createGroupSession(key, head, groupHash, userId, sortIds([...recipients, userId]), true),
        text: toText(concat(head, uint(wraps.length, 1), ...wraps))
    };
}

/** Gives the key to members that the creator has no secure chat with */
export function shareGroupKey(channelId: string, userId: string, session: GroupSession, dmKeys: Record<string, MessageKey>) {
    const groupHash = hashHead(channelId, session.creatorId, session.head);
    const recipients = session.memberIds.filter(member => member !== userId && dmKeys[member]);
    const wraps = recipients.map(member => wrap(session.key, groupHash, userId, member, dmKeys[member]));
    return toText(concat(header(Type.GroupShare), id(session.creatorId), uint(session.head.length, 1), session.head, uint(wraps.length, 1), ...wraps));
}

/** A group key or a share of one, which still has to be opened */
export function readGroupKey(bytes: Uint8Array, type: number, channelId: string, senderId: string) {
    let creatorId = senderId;
    let head: Uint8Array;
    let reader;
    if (type === Type.GroupKey) {
        reader = startReading(bytes, type);
        reader.bytes(4 + COMMITMENT_BYTES);
        const count = reader.number(1);
        reader.bytes(count * 8);
        head = reader.done();
    } else {
        reader = startReading(bytes, type);
        creatorId = reader.id();
        head = reader.bytes(reader.number(1));
    }
    const wraps = Array.from({ length: reader.number(1) }, (): Wrap => ({
        recipientId: reader.id(),
        dmKeyId: toHex(reader.bytes(8)),
        sealed: reader.bytes(SEALED_KEY_BYTES)
    }));
    reader.end();

    const { epoch, memberIds } = readHead(head);
    if (!memberIds.includes(senderId) || !memberIds.includes(creatorId)) throw new Error("Not a member");
    // Otherwise somebody who isn't in the group could make a copy for themselves, and Discord could show it as the user's own
    const recipientIds = wraps.map(({ recipientId }) => recipientId);
    if (new Set(recipientIds).size !== recipientIds.length || recipientIds.some(recipient => recipient === senderId || !memberIds.includes(recipient))) throw new Error("Invalid copy");
    const groupHash = hashHead(channelId, creatorId, head);
    return { epoch, memberIds, creatorId, senderId, head, groupHash, keyId: toHex(groupHash.slice(0, 8)), wraps };
}

/**
 * findDmKey finds a key of the 1:1 chat with a user, also an old one. Chats with a warning have no current key.
 * Returns undefined if there is no valid copy for this user, or its 1:1 key is missing
 */
export function openGroupKey(message: ReturnType<typeof readGroupKey>, userId: string, findDmKey: (partnerId: string, keyId: string) => { key: MessageKey; isCurrent: boolean; } | undefined) {
    const { creatorId, senderId, memberIds, head, groupHash, wraps } = message;
    if (!memberIds.includes(userId)) return;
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
        if (!isEqual(commitTo(key), readHead(head).commitment)) continue;
        return createGroupSession(key, head, groupHash, creatorId, sortIds([...wraps.map(it => it.recipientId), creatorId, senderId]), found.isCurrent);
    }
}

/**
 * Call this for each group key and share in the order of the chat. The newest key is used, so everybody uses the same one.
 * session is what openGroupKey returned. Those of people who aren't in the group don't count
 */
export function handleGroupKey(state: GroupState | undefined, message: ReturnType<typeof readGroupKey>, session: GroupSession | undefined, isShare: boolean, userIds: string[]): GroupState | undefined {
    const { epoch, keyId, memberIds, senderId } = message;
    if (isShare) return state?.keyId === keyId && session && !state.session?.canSend ? { ...state, session } : state;
    const seen = state?.seen ?? [];
    if (seen.includes(keyId)) return state;
    if (!userIds.includes(senderId)) return { ...state ?? { epoch: 0, keyId: "", memberIds: [] }, seen: [...seen, keyId].slice(-MAX_SEEN) };
    return { epoch, keyId, memberIds, session, seen: [...seen, keyId].slice(-MAX_SEEN) };
}

/** A new key is needed if this is undefined, or if there is no copy of the newest key here and nobody shares one */
export const getGroupSendKey = (state: GroupState | undefined, userIds: string[]) =>
    state?.session?.canSend && sortIds(userIds).join() === state.memberIds.join() ? state.session : undefined;
