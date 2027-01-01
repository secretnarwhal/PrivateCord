/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isEqual, toHex } from "./bytes";
import { Random } from "./crypto";
import { acceptConfirm, acceptReply, Chat, createConfirm, createInit, createReply, hashInit, hashReply, Init, isFresh, isNextInit, NO_KEY_ID, openDeviceBox, Pending, readConfirm, readInit, readReply, Session } from "./handshake";
import { createRequest, MessageKey, parse, readRequest, Type, Wanted } from "./messages";

const DAY = 24 * 60 * 60 * 1000;
export const ROTATE_AFTER_MS = 7 * DAY;
export const ROTATE_AFTER_MESSAGES = 300;
/** Somebody who doesn't finish an exchange in this time doesn't keep others from starting one */
const EXCHANGE_MS = DAY;
/** Answers to inits until one of them is confirmed, and to requests for the same thing */
const MAX_ANSWERS = 5;
const MAX_RESENDS = 3;
const MAX_REPLIES = 8;
const MAX_SEEN = 500;
const MAX_MINE = 50;

interface Reply {
    session: Session;
    bytes: Uint8Array;
    replyHash: string;
    previous: string;
    time: number;
    /** Made by this device. Others come from the user's other devices */
    isMine: boolean;
    isPosted: boolean;
}

export type Offer =
    /** The partner started from the beginning */
    | { kind: "new"; init: Uint8Array; hash: string; }
    /** The partner uses a key from long ago, probably from a backup */
    | { kind: "old"; init: Uint8Array; hash: string; }
    /** A linked device of the user has another key, which the user didn't accept there */
    | { kind: "device"; session: Session; }
    /** A device of the user that isn't linked made its own key */
    | { kind: "unlinked"; };

export interface OldKey extends MessageKey {
    /** The message that replaced it */
    until: string;
    /** The user accepted a new key instead, so it may belong to somebody else */
    isRevoked: boolean;
}

/** What is saved for a 1:1 chat */
export interface DmState {
    session?: Session;
    since: number;
    messages: number;
    isVerified: boolean;
    /** Whether any device of the user has or had a key. Nothing may be sent without one then */
    isSecure: boolean;
    /** An own init without a reply */
    pending?: Pending & { isPosted: boolean; };
    /** An accepted reply, until the confirmation is in the chat */
    ready?: { session: Session; previous: string; confirm: Uint8Array; };
    /** When another device of the user started an exchange */
    otherInit?: { base: string; time: number; };
    /** By the hash of their init */
    replies: Record<string, Reply>;
    answers: number;
    /** A warning. Nothing can be sent until the user decides */
    offer?: Offer;
    /** The user gave up the current key, for this init or for an own one */
    approval?: { init?: string; };
    history: OldKey[];
    /** Hashes of inits that were handled, so they can't be used again */
    seen: string[];
    /** Those since the last key */
    open: string[];
    /** An init that only wasn't answered because an own one was about to be posted. If it is posted again, it is the newest one */
    ignored?: string;
    /** The init of each reply in the chat */
    replyInits: Record<string, string>;
    /** Hashes of what this device made */
    mine: string[];
    lastConfirm?: { replyHash: string; bytes: Uint8Array; };
    /** Messages to post again */
    resend: Uint8Array[];
    resent: Record<string, number>;
}

export type DmEvent =
    | "established" | "rotated" | "warning"
    /** Another device of the user has a key that isn't here */
    | "other-device"
    /** Messages are missing. Ask for them with getRequests */
    | "behind";

export interface Result {
    state: DmState;
    events: DmEvent[];
}

export interface ChatMessage {
    id: string;
    senderId: string;
    text: string;
}

export const createState = (): DmState => ({
    since: 0, messages: 0, isVerified: false, isSecure: false, replies: {}, answers: 0, history: [], seen: [], open: [], replyInits: {}, mine: [], resend: [], resent: {}
});

const unchanged = (state: DmState, ...events: DmEvent[]): Result => ({ state, events });
const hashBytes = (bytes: Uint8Array) => toHex(hashReply(bytes));
const addMine = (state: DmState, bytes: Uint8Array): DmState => ({ ...state, mine: [...state.mine, hashBytes(bytes)].slice(-MAX_MINE) });
const last = <T>(record: Record<string, T>, count: number) => Object.fromEntries(Object.entries(record).slice(-count));
const filterReplies = (replies: DmState["replies"], isKept: (reply: Reply, init: string) => boolean) =>
    Object.fromEntries(Object.entries(replies).filter(([init, reply]) => isKept(reply, init)));

const warn = (state: DmState, offer: Offer): Result => ({
    state: { ...state, offer, approval: undefined, pending: state.pending && isFresh(state.pending.base) ? undefined : state.pending, replies: filterReplies(state.replies, ({ session }) => !isFresh(session.base)) },
    events: ["warning"]
});

const switchTo = (state: DmState, session: Session, messageId: string, now: number): Result => {
    const old = state.session;
    const isRotation = old !== undefined && session.base === old.keyId;
    // A rotation doesn't answer whether the user wants another key
    const isUndecided = isRotation && (state.offer !== undefined || state.approval !== undefined);
    const isKept = (base: string) => isUndecided && isFresh(base);
    return {
        state: {
            ...state,
            session,
            since: now,
            messages: 0,
            isVerified: isRotation && state.isVerified,
            isSecure: true,
            pending: state.pending && isKept(state.pending.base) ? state.pending : undefined,
            ready: state.ready && isKept(state.ready.session.base) ? state.ready : undefined,
            otherInit: undefined,
            replies: filterReplies(state.replies, reply => isKept(reply.session.base)),
            answers: 0,
            offer: isRotation ? state.offer : undefined,
            approval: isRotation ? state.approval : undefined,
            history: old ? [...state.history, { epoch: old.epoch, keyId: old.keyId, secret: old.secret, until: messageId, isRevoked: !isRotation }] : state.history,
            open: isUndecided ? state.open : [],
            ignored: undefined,
            resend: [],
            resent: {}
        },
        events: [isRotation ? "rotated" : "established"]
    };
};

const isKnown = ({ session, history }: DmState, keyId: string) => session?.keyId === keyId || history.some(key => key.keyId === keyId);

/**
 * A confirmation is in the chat. All devices see those in the same order, so they all end up with the same key:
 * it only counts if it replaces the key that is used at that point
 */
function commit(state: DmState, session: Session, init: string | undefined, messageId: string, now: number, device?: { previous: string; }): Result {
    if (isKnown(state, session.keyId)) return unchanged(state);
    const current = state.session;

    if (!isFresh(session.base)) {
        if (session.base === current?.keyId) return switchTo(state, session, messageId, now);
        const isBehind = device !== undefined && (!current || session.epoch > current.epoch + 1);
        return isBehind ? unchanged({ ...state, isSecure: true }, "behind") : unchanged(state);
    }

    // Started before the current key was made, by somebody who didn't know about that
    if (init && state.seen.includes(init) && !state.open.includes(init)) return unchanged(state);

    const isApproved = device
        ? !current || device.previous === current.keyId
        : !state.isSecure || state.approval !== undefined && state.approval.init === init;
    if (!isApproved) return device ? warn(state, { kind: "device", session }) : unchanged(state);

    const { offer } = state;
    const result = switchTo(state, session, messageId, now);
    // The user accepted one on another device, but this is about another one
    const isOther = device && init && offer && (offer.kind === "new" || offer.kind === "old") && offer.hash !== init;
    return isOther ? { ...result, state: { ...result.state, offer } } : result;
}

/** Starts a secure chat, or starts from the beginning if there was one. The key that the user has now is given up, but only once there is a new one */
export function start(state: DmState, chat: Chat, random: Random): DmState {
    const { text: _, ...pending } = createInit(chat, undefined, random, state.session?.keyId);
    const hash = toHex(hashInit(pending.init));
    return addMine({
        ...state,
        pending: { ...pending, isPosted: false },
        ready: undefined,
        offer: undefined,
        approval: state.isSecure ? {} : undefined,
        replies: filterReplies(state.replies, ({ session }) => !isFresh(session.base)),
        seen: [...state.seen, hash].slice(-MAX_SEEN),
        open: [...state.open, hash].slice(-MAX_SEEN)
    }, pending.init);
}

const isRecent = (time: number, now: number) => now - time < EXCHANGE_MS;

export const shouldRotate = ({ session, pending, ready, offer, approval, otherInit, replies, since, messages }: DmState, now: number) =>
    session !== undefined && !pending && !ready && !offer && !approval
    && !(otherInit && isRecent(otherInit.time, now))
    && !Object.values(replies).some(({ time }) => isRecent(time, now))
    && (now - since >= ROTATE_AFTER_MS || messages >= ROTATE_AFTER_MESSAGES);

export function rotate(state: DmState, chat: Chat, random: Random): DmState {
    if (!state.session) return state;
    const { text: _, ...pending } = createInit(chat, state.session, random);
    const hash = toHex(hashInit(pending.init));
    return addMine({ ...state, pending: { ...pending, isPosted: false }, seen: [...state.seen, hash].slice(-MAX_SEEN), open: [...state.open, hash].slice(-MAX_SEEN) }, pending.init);
}

function answer(state: DmState, chat: Chat, init: Init, now: number, random: Random): DmState {
    const { session, bytes } = createReply(chat, state.session, init, random, state.session?.keyId);
    const reply: Reply = { session, bytes, replyHash: hashBytes(bytes), previous: state.session?.keyId ?? NO_KEY_ID, time: now, isMine: true, isPosted: false };
    // Only the newest one is answered if there are several
    const replies = filterReplies(state.replies, it => it.isPosted);
    return addMine({ ...state, pending: undefined, replies: last({ ...replies, [toHex(init.hash)]: reply }, MAX_REPLIES), answers: state.answers + 1 }, bytes);
}

/** The user accepts the new key that they were asked about */
export function accept(state: DmState, chat: Chat, offer: Offer, messageId: string, now: number, random: Random): DmState {
    if (state.offer !== offer) return state;
    const accepted: DmState = { ...state, offer: undefined };
    if (offer.kind === "device") return switchTo(accepted, offer.session, messageId, now).state;
    if (offer.kind === "new") {
        return answer({ ...accepted, approval: { init: offer.hash }, answers: 0, ready: undefined }, chat, readInit(offer.init), now, random);
    }
    return start(accepted, chat, random);
}

/** The user keeps the current key. Also stops waiting for a new one */
export const decline = (state: DmState): DmState => ({
    ...state,
    offer: undefined,
    approval: undefined,
    pending: state.pending && isFresh(state.pending.base) ? undefined : state.pending,
    ready: state.ready && isFresh(state.ready.session.base) ? undefined : state.ready,
    replies: filterReplies(state.replies, ({ session }) => !isFresh(session.base))
});

/** keyId is that of the code that the user compared */
export const verify = (state: DmState, keyId: string): DmState => state.session?.keyId === keyId ? { ...state, isVerified: true } : state;

function handleInit(state: DmState, chat: Chat, bytes: Uint8Array, messageId: string, now: number, random: Random): Result {
    const init = readInit(bytes);
    const hash = toHex(init.hash);
    if (state.seen.includes(hash) && state.ignored !== hash) return unchanged(state);
    const next: DmState = { ...state, ignored: undefined, seen: [...state.seen, hash].slice(-MAX_SEEN), open: [...state.open, hash].slice(-MAX_SEEN) };
    const { session, pending, ready } = next;

    // The newest init wins. An own one that isn't in the chat yet is newer than this, and then the partner answers that
    const isOlder = pending?.base === init.base && !pending.isPosted || ready?.session.base === init.base;
    const canAnswer = next.answers < MAX_ANSWERS;

    if (isFresh(init.base)) {
        if (isOlder) return unchanged({ ...next, ignored: hash });
        // The user starts from the beginning too
        const isStarting = pending !== undefined && isFresh(pending.base);
        if (!next.isSecure || isStarting) {
            if (!canAnswer) return unchanged(next);
            return unchanged(answer({ ...next, approval: next.approval && { init: hash } }, chat, init, now, random));
        }
        // Throws if the public key is invalid
        createReply(chat, undefined, init, random);
        return warn(next, { kind: "new", init: bytes, hash });
    }

    // The partner already uses a key whose confirmation didn't arrive
    const used = Object.entries(next.replies).find(([, reply]) => isNextInit(init, reply.session, chat));
    if (used) {
        const { state: confirmed, events } = commitReply(next, used[0], used[1], messageId, now);
        if (confirmed.session?.keyId !== init.base) return { state: confirmed, events };
        return { state: answer({ ...confirmed, open: [hash] }, chat, init, now, random), events };
    }
    if (!session) return unchanged(next);

    if (init.base === session.keyId) {
        const isStarting = pending !== undefined && isFresh(pending.base);
        if (!isNextInit(init, session, chat) || isStarting || !canAnswer) return unchanged(next);
        if (isOlder) return unchanged({ ...next, ignored: hash });
        return unchanged(answer(next, chat, init, now, random));
    }
    // A device that didn't know about the newest key yet
    if (init.base === session.base) return unchanged(next);
    return next.history.some(({ keyId }) => keyId === init.base) ? warn(next, { kind: "old", init: bytes, hash }) : unchanged(next, "behind");
}

const commitReply = (state: DmState, init: string, { session, previous, isMine }: Reply, messageId: string, now: number) =>
    commit(state, session, init.split(" ")[0], messageId, now, isMine ? undefined : { previous });

function handleReply(state: DmState, chat: Chat, bytes: Uint8Array, random: Random): Result {
    const init = toHex(readReply(bytes).initHash);
    const next = { ...state, replyInits: last({ ...state.replyInits, [hashBytes(bytes)]: init }, MAX_MINE) };
    const { pending } = next;
    if (!pending || toHex(hashInit(pending.init)) !== init) return unchanged(next);
    const session = acceptReply(chat, next.session, pending, bytes);
    if (!session) return unchanged(next);

    const confirm = createConfirm(chat, session, pending.previous, bytes, random).bytes;
    return unchanged(addMine({
        ...next,
        pending: undefined,
        ready: { session, previous: pending.previous, confirm },
        lastConfirm: { replyHash: hashBytes(bytes), bytes: confirm }
    }, confirm));
}

/** An own device that isn't linked has a key */
const noticeUnlinked = (state: DmState, epoch: number): Result => {
    if (state.session && epoch === 1) return warn(state, { kind: "unlinked" });
    return unchanged({ ...state, isSecure: true }, "other-device");
};

function handleConfirm(state: DmState, chat: Chat, bytes: Uint8Array, messageId: string, now: number): Result {
    const confirm = readConfirm(bytes);
    const replyHash = toHex(confirm.replyHash);
    const found = Object.entries(state.replies).find(([, reply]) => reply.replyHash === replyHash);
    if (!found) {
        const isForeign = state.replyInits[replyHash] === "foreign";
        return isForeign ? noticeUnlinked(state, confirm.epoch) : unchanged(state);
    }
    const [init, reply] = found;
    const session = acceptConfirm(chat, reply.session, bytes);
    return session ? commitReply(state, init, { ...reply, session }, messageId, now) : unchanged(state);
}

/** Only what the partner needs to go on. It is the same as before, so others can't learn anything from it */
function handleRequest(state: DmState, bytes: Uint8Array): Result {
    const { wanted, id } = readRequest(bytes);
    const wantedId = toHex(id);
    let found: Uint8Array | undefined;
    if (wanted === Wanted.Reply) {
        const reply = Object.entries(state.replies).find(([init, { isMine, isPosted }]) => isMine && isPosted && init.startsWith(wantedId))?.[1];
        // The partner didn't see that there is a newer init
        const isIgnored = state.open.some(hash => hash.startsWith(wantedId)) && state.pending?.isPosted;
        found = reply?.bytes ?? (isIgnored ? state.pending!.init : undefined);
    } else if (wanted === Wanted.Confirm && state.lastConfirm?.replyHash.startsWith(wantedId)) {
        found = state.lastConfirm.bytes;
    }
    return unchanged(found ? postAgain(state, found) : state);
}

function postAgain(state: DmState, bytes: Uint8Array): DmState {
    const hash = hashBytes(bytes);
    const count = state.resent[hash] ?? 0;
    if (count >= MAX_RESENDS || state.resend.some(it => isEqual(it, bytes))) return state;
    return { ...state, resend: [...state.resend, bytes], resent: last({ ...state.resent, [hash]: count + 1 }, MAX_MINE) };
}

/** Call this when a message of this user was deleted */
export function handleDeleted(state: DmState, text: string): DmState {
    const bytes = parse(text)?.bytes;
    if (!bytes) return state;
    const isNeeded = state.pending?.isPosted && isEqual(state.pending.init, bytes)
        || Object.values(state.replies).some(({ isMine, isPosted, bytes: reply }) => isMine && isPosted && isEqual(reply, bytes));
    return isNeeded ? postAgain(state, bytes) : state;
}

/** Messages of this user, from this device or another one */
function handleOwn(state: DmState, chat: Chat, type: number, bytes: Uint8Array, messageId: string, now: number): Result {
    if (state.mine.includes(hashBytes(bytes))) {
        const resend = state.resend.filter(it => !isEqual(it, bytes));
        const { pending, ready } = state;
        if (pending && isEqual(pending.init, bytes)) return unchanged({ ...state, resend, pending: { ...pending, isPosted: true } });
        if (ready && isEqual(ready.confirm, bytes)) return commit({ ...state, resend, ready: undefined }, ready.session, undefined, messageId, now);
        if (type === Type.Reply) {
            const replies = Object.fromEntries(Object.entries(state.replies).map(([init, it]) => [init, isEqual(it.bytes, bytes) ? { ...it, isPosted: true } : it]));
            return unchanged({ ...state, resend, replies });
        }
        return unchanged({ ...state, resend });
    }

    if (type === Type.Init) {
        const { hash, base } = readInit(bytes);
        const init = toHex(hash);
        if (state.seen.includes(init)) return unchanged(state);
        // The newest init wins, also between own devices
        const isNewer = state.pending?.base === base && state.pending.isPosted;
        return unchanged({
            ...state,
            seen: [...state.seen, init].slice(-MAX_SEEN),
            open: [...state.open, init].slice(-MAX_SEEN),
            otherInit: { base, time: now },
            pending: isNewer ? undefined : state.pending
        });
    }
    if (type === Type.Reply) {
        const { epoch, initHash } = readReply(bytes);
        const init = toHex(initHash);
        const replyHash = hashBytes(bytes);
        const box = openDeviceBox(bytes, chat, epoch, chat.partnerId);
        const next = { ...state, replyInits: last({ ...state.replyInits, [replyHash]: box ? init : "foreign" }, MAX_MINE) };
        if (!box || isKnown(state, box.session.keyId) || state.session && epoch > 1 && epoch <= state.session.epoch) return unchanged(next);
        const replies = filterReplies(state.replies, (it, hash) => hash !== init || it.isPosted);
        const reply: Reply = { ...box, bytes, replyHash, time: now, isMine: false, isPosted: true };
        return unchanged({ ...next, replies: last({ ...replies, [`${init} ${replyHash}`]: reply }, MAX_REPLIES) });
    }
    if (type === Type.Confirm) {
        const { epoch, replyHash } = readConfirm(bytes);
        const box = openDeviceBox(bytes, chat, epoch, chat.userId);
        if (!box) return noticeUnlinked(state, epoch);
        return commit(state, box.session, state.replyInits[toHex(replyHash)], messageId, now, box);
    }
    return unchanged(state);
}

/**
 * Handles a hidden message of a 1:1 chat, also those of this device once they are in the chat.
 * Each has to be given once, in the order of their ids. Invalid ones change nothing.
 * Post what getOutbox returns only after all messages that are in the chat were handled
 */
export function handle(state: DmState, chat: Chat, { id, senderId, text }: ChatMessage, now: number, random: Random): Result {
    const message = parse(text);
    if (!message) return unchanged(state);
    const { type, bytes } = message;
    try {
        if (senderId === chat.userId) return handleOwn(state, chat, type, bytes, id, now);
        if (senderId !== chat.partnerId) return unchanged(state);
        switch (type) {
            case Type.Init: return handleInit(state, chat, bytes, id, now, random);
            case Type.Reply: return handleReply(state, chat, bytes, random);
            case Type.Confirm: return handleConfirm(state, chat, bytes, id, now);
            case Type.Request: return handleRequest(state, bytes);
            default: return unchanged(state);
        }
    } catch {
        return unchanged(state);
    }
}

/** What has to be posted now. It stays in here until it was handled as a message of the chat */
export const getOutbox = ({ pending, ready, replies, resend }: DmState) => [
    ...(pending && !pending.isPosted ? [pending.init] : []),
    ...Object.values(replies).filter(({ isPosted }) => !isPosted).map(({ bytes }) => bytes),
    ...(ready ? [ready.confirm] : []),
    ...resend
];

/** What to ask the partner for if they were active but something is missing */
export const getRequests = ({ session, pending, replies }: DmState) => [
    ...(pending?.isPosted ? [createRequest(Wanted.Reply, hashInit(pending.init).slice(0, 8))] : []),
    ...Object.values(replies)
        .filter(({ isPosted, session: { base } }) => isPosted && (isFresh(base) || base === session?.keyId))
        .map(({ bytes }) => createRequest(Wanted.Confirm, hashReply(bytes).slice(0, 8)))
];

/** The key to send with. "blocked" means that nothing can be sent, not even with a password. Undefined means that no device of the user had a key */
export const getSendKey = ({ session, offer, approval, isSecure }: DmState): MessageKey | "blocked" | undefined => {
    if (offer || approval) return "blocked";
    return session ?? (isSecure ? "blocked" : undefined);
};

const LATE_MS = 10 * 60 * 1000;
const getTime = (snowflake: string) => Number(BigInt(snowflake) >> 22n);

/** isOutdated: the key was replaced before this message, so somebody else may have written it */
export function findKey({ session, replies, history }: DmState, keyId: string, messageId: string): { key: MessageKey; isOutdated: boolean; } | undefined {
    const current = [session, ...Object.values(replies).map(it => it.session)].find(key => key?.keyId === keyId);
    if (current) return { key: current, isOutdated: false };
    const old = history.find(key => key.keyId === keyId);
    return old && { key: old, isOutdated: getTime(messageId) > getTime(old.until) + (old.isRevoked ? 0 : LATE_MS) };
}

/** Call this for each message of the partner, and only after it could be decrypted. It shows that they use the key, if the confirmation is missing */
export function confirmByUse(state: DmState, keyId: string, messageId: string, now: number): Result {
    const found = Object.entries(state.replies).find(([, { session }]) => session.keyId === keyId);
    return found ? commitReply(state, found[0], found[1], messageId, now) : unchanged(state);
}

/** A key from a linked device. They have to be in order, and only the last one has a root */
export interface DeviceKey extends MessageKey {
    previous: string;
    isVerified: boolean;
    root?: Uint8Array;
}

/** Catches up with a linked device. This only goes forward from the current key, so old messages can't bring back an old one */
export function handleDeviceKeys(state: DmState, keys: DeviceKey[], messageId: string, now: number): Result {
    const newest = keys.at(-1);
    if (!newest?.root) return unchanged(state);
    if (state.session?.keyId === newest.keyId) return unchanged(newest.isVerified ? { ...state, isVerified: true } : state);
    if (isKnown(state, newest.keyId)) return unchanged(state);

    const isConnected = keys.every((key, i) => i === 0 || key.previous === keys[i - 1].keyId);
    const start = state.session ? keys.findIndex(({ previous }) => previous === state.session!.keyId) : 0;
    const session: Session = { ...newest, root: newest.root, base: newest.epoch > 1 ? newest.previous : NO_KEY_ID, initiatorId: "0" };
    if (!isConnected || start < 0) return state.session ? warn(state, { kind: "device", session }) : unchanged(state);

    const isRestarted = keys.slice(start).some(({ epoch }) => epoch === 1);
    const { state: next } = switchTo({ ...state, offer: isRestarted ? undefined : state.offer, approval: undefined }, session, messageId, now);
    const older = keys.slice(0, -1).filter(({ keyId }) => !isKnown(next, keyId));
    return {
        state: {
            ...next,
            isVerified: newest.isVerified || state.isVerified && !isRestarted && state.session !== undefined,
            offer: isRestarted ? undefined : state.offer,
            history: [...next.history, ...older.map(({ epoch, keyId, secret }) => ({ epoch, keyId, secret, until: messageId, isRevoked: false }))]
        },
        events: [isRestarted || !state.session ? "established" : "rotated"]
    };
}
