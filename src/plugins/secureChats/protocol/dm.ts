/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { fromBase64, getTime, isEqual, toHex, uint } from "./bytes";
import { derive, Random } from "./crypto";
import { createDevicesMessage, Entry, EntryKind, MAX_ENTRIES, openDevicesMessage } from "./devices";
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
    /** The user took it back. The partner may have confirmed it already, and then the user has to know */
    isDeclined?: boolean;
    /** Another one should be used. It isn't posted anymore, but it may have been sent just now, and then the partner can confirm it */
    isReplaced?: boolean;
}

export type Offer =
    /** The partner started from the beginning */
    | { kind: "new"; init: Uint8Array; hash: string; }
    /** The partner uses a key from before, probably from a backup */
    | { kind: "old"; init: Uint8Array; hash: string; }
    /** A linked device of the user has another key, which the user didn't accept here */
    | { kind: "device"; session: Session; }
    /** The partner uses a key that the user accepted and then declined */
    | { kind: "confirmed"; session: Session; }
    /** The partner let the user into a group with another key than before. It needs the confirmation */
    | { kind: "answer"; session: Session; confirm: Uint8Array; }
    /** The partner still uses the key from before the user let them into a group with a new one */
    | { kind: "previous"; session: Session; }
    /** A device of the user that isn't linked made its own key */
    | { kind: "unlinked"; };

export interface OldKey extends MessageKey {
    previous: string;
    /** When it was replaced */
    until: number;
    /** The user accepted a new key instead, so it may belong to somebody else */
    isRevoked: boolean;
}

/** What is saved for a 1:1 chat. It has to be saved before anything from getOutbox is posted */
export interface DmState {
    session?: Session;
    /** The key that was used before the one of the session */
    previous: string;
    since: number;
    messages: number;
    isVerified: boolean;
    /** Whether any device of the user has or had a key. Nothing may be sent without one then */
    isSecure: boolean;
    /** An own init without a reply */
    pending?: Pending & { isPosted: boolean; };
    /** An accepted reply, until the confirmation is in the chat. The partner may have it already, so this can't be taken back */
    ready?: { session: Session; confirm: Uint8Array; };
    /** When another device of the user started an exchange */
    otherInit?: { base: string; time: number; };
    /** By the hash of their init */
    replies: Record<string, Reply>;
    /** How many were posted since the last key or in the last day */
    answers: { count: number; since: number; };
    /** A warning. Nothing can be sent until the user decides */
    offer?: Offer;
    /** The user gave up the current key, for this init or for an own one, and the new one isn't confirmed yet */
    approval?: { init?: string; };
    history: OldKey[];
    /** Hashes of inits that were handled, so they can't be used again */
    seen: string[];
    /** Those since the last key */
    open: string[];
    /** The last init of the partner that couldn't be answered. It is handled again if the partner repeats it or asks */
    unanswered?: { hash: string; init: Uint8Array; isAsked?: boolean; };
    /** The init of each reply in the chat */
    replyInits: Record<string, string>;
    /** Hashes of what this device made */
    mine: string[];
    lastConfirm?: { replyHash: string; bytes: Uint8Array; };
    /** A newer key that only a linked device has */
    missing?: string;
    /** The key is from a backup, so it may be an old one. Nothing can be sent until it was replaced */
    isRestored?: boolean;
    /** Messages to post, also again */
    resend: Uint8Array[];
    resent: Record<string, number>;
}

export type DmEvent =
    | "established" | "rotated" | "warning"
    /** A stranger wants to start a secure chat. This is an offer too */
    | "asked"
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
    previous: NO_KEY_ID, since: 0, messages: 0, isVerified: false, isSecure: false, replies: {}, answers: { count: 0, since: 0 }, history: [], seen: [], open: [], replyInits: {}, mine: [], resend: [], resent: {}
});

const unchanged = (state: DmState, ...events: DmEvent[]): Result => ({ state, events });
const hashBytes = (bytes: Uint8Array) => toHex(hashReply(bytes));
const addMine = (state: DmState, bytes: Uint8Array): DmState => ({ ...state, mine: [...state.mine, hashBytes(bytes)].slice(-MAX_MINE) });
const addHash = (hashes: string[], hash: string) => hashes.includes(hash) ? hashes : [...hashes, hash].slice(-MAX_SEEN);
const addInit = (state: DmState, hash: string): DmState => ({ ...state, seen: addHash(state.seen, hash), open: addHash(state.open, hash) });
const last = <T>(record: Record<string, T>, count: number) => Object.fromEntries(Object.entries(record).slice(-count));
const filterReplies = (replies: DmState["replies"], isKept: (reply: Reply) => boolean) =>
    Object.fromEntries(Object.entries(replies).filter(([, reply]) => isKept(reply)));

const isStarting = ({ pending }: DmState) => pending !== undefined && isFresh(pending.base);
const isStartReady = ({ ready }: DmState) => ready !== undefined && isFresh(ready.session.base);

const hasSession = (offer: Offer | undefined): offer is Extract<Offer, { session: Session; }> => offer !== undefined && "session" in offer;

/** Keys that the user didn't want come first, because the others are in the order that they were used in */
const addDeclined = (history: OldKey[], session: Session) => [toOld(session, NO_KEY_ID, 0, true), ...history.filter(({ keyId }) => keyId !== session.keyId)];

function warn(state: DmState, offer: Offer): Result {
    const old = state.offer;
    if (!hasSession(old)) return { state: { ...state, offer, unanswered: old?.kind === "new" ? old : state.unanswered }, events: ["warning"] };
    // Somebody already uses that key, so this is more important than what comes after it
    if (!hasSession(offer)) return { state: { ...state, unanswered: "init" in offer ? offer : state.unanswered }, events: ["warning"] };
    return { state: { ...state, offer, history: addDeclined(state.history, old.session) }, events: ["warning"] };
}

const toOld = ({ epoch, keyId, secret }: MessageKey, previous: string, until: number, isRevoked: boolean): OldKey => ({ epoch, keyId, secret, previous, until, isRevoked });

interface Switch {
    previous?: string;
    /** The new key was made with the old one. Otherwise the user decided to start from the beginning */
    isContinued: boolean;
    /** Whether a start from the beginning that isn't finished yet goes on. "ready": only if its confirmation may be in the chat already */
    isKept: boolean | "ready";
}

function switchTo(state: DmState, session: Session, time: number, now: number, { previous, isContinued, isKept }: Switch): Result {
    const { session: old, pending, ready } = state;
    const isBusy = isKept === true && (state.offer !== undefined || state.approval !== undefined || isStarting(state) || isStartReady(state));
    const canStay = (base: string) => isBusy && isFresh(base);
    const isReadyKept = ready !== undefined && (canStay(ready.session.base) || isKept === "ready" && isFresh(ready.session.base));
    const replies = filterReplies(state.replies, reply => canStay(reply.session.base) && reply.session.keyId !== session.keyId);
    // Only the last one that the user accepted can still replace a key that was made from the beginning
    const keepAccepted = (all: DmState["replies"]) => Object.fromEntries(Object.entries(all).map(([init, reply]) => [init, init.split(" ")[0] === state.approval?.init ? reply : { ...reply, isDeclined: true }]));
    return {
        state: {
            ...state,
            session,
            previous: previous ?? old?.keyId ?? NO_KEY_ID,
            since: now,
            messages: 0,
            isVerified: isContinued && state.isVerified,
            isSecure: true,
            pending: pending && canStay(pending.base) ? pending : undefined,
            ready: isReadyKept ? ready : undefined,
            lastConfirm: ready && !isReadyKept ? undefined : state.lastConfirm,
            otherInit: undefined,
            replies: isContinued ? replies : keepAccepted(replies),
            answers: { count: 0, since: now },
            offer: isKept === true ? state.offer : undefined,
            approval: isKept === true ? state.approval : undefined,
            history: [...state.history, ...(old ? [toOld(old, state.previous, time, !isContinued)] : [])].filter(({ keyId }) => keyId !== session.keyId),
            open: isBusy ? state.open : [],
            unanswered: isKept ? state.unanswered : undefined,
            missing: undefined,
            isRestored: undefined,
            resend: [],
            resent: {}
        },
        events: [isContinued ? "rotated" : "established"]
    };
}

const isKnown = ({ session, history }: DmState, keyId: string) => session?.keyId === keyId || history.some(key => key.keyId === keyId);

/** Replies have a root, which has to be gone once their key was replaced */
const forgetOldRoots = ({ state, events }: Result): Result => {
    const isOld = ({ session }: Reply) => isKnown(state, session.keyId);
    return Object.values(state.replies).some(isOld) ? { state: { ...state, replies: filterReplies(state.replies, reply => !isOld(reply)) }, events } : { state, events };
};

/** Where a confirmed key comes from */
type Source =
    /** An own init */
    | { kind: "ready"; }
    /** An own reply */
    | { kind: "reply"; isDeclined?: boolean; }
    /** The device box of another device of the user */
    | { kind: "device"; previous: string; isConfirmedByPartner: boolean; };

/** Gives the keys of this chat to the linked devices */
export const shareKeys = (state: DmState, chat: Chat, random: Random): DmState => {
    if (!chat.linkKey) return state;
    const bytes = fromBase64(createDevicesMessage(chat.linkKey, chat.userId, chat.channelId, getEntries(state).slice(-MAX_ENTRIES), random, chat.isPair ? chat.partnerId : undefined));
    return addMine({ ...state, resend: [...state.resend, bytes] }, bytes);
};

/**
 * A confirmation is in the chat. All devices see those in the same order, so they all end up with the same key:
 * it only counts if it replaces the key that is used at that point
 */
function commit(state: DmState, chat: Chat, session: Session, init: string | undefined, messageId: string, now: number, source: Source, random: Random): Result {
    if (isKnown(state, session.keyId)) return unchanged(state);
    const { session: current, offer } = state;
    const time = getTime(messageId);

    if (!isFresh(session.base)) {
        if (session.base === current?.keyId) return switchTo(state, session, time, now, { isContinued: true, isKept: true });
        if (hasSession(offer) && session.base === offer.session.keyId) {
            const older = toOld(offer.session, NO_KEY_ID, time, false);
            return unchanged({ ...state, offer: { ...offer, session }, history: [...state.history, older] });
        }
        const isBehind = source.kind === "device" && !isKnown(state, session.base);
        return isBehind ? unchanged({ ...state, isSecure: true, missing: session.keyId }, "behind") : unchanged(state);
    }

    if (source.kind !== "device") {
        if (source.kind === "reply" && source.isDeclined) return warn({ ...state, replies: filterReplies(state.replies, reply => reply.session.keyId !== session.keyId) }, { kind: "confirmed", session });
        // The user's own start is newer than what the partner confirmed
        const isKept = source.kind === "ready" || isStarting(state) || offer !== undefined;
        const { state: next, events } = switchTo(state, session, time, now, { isContinued: false, isKept });
        const isDone = next.approval?.init !== undefined && next.approval.init === init;
        const result = isDone ? { ...next, approval: undefined } : next;
        // The other devices don't know whether the user took it back before this
        return { state: current ? shareKeys(result, chat, random) : result, events };
    }

    // Started before the current key was made, by somebody who didn't know about that
    if (init && state.seen.includes(init) && !state.open.includes(init)) return unchanged(state);

    const isAccepted = init !== undefined && state.approval?.init === init;
    if (current && !isAccepted && (source.isConfirmedByPartner || source.previous !== current.keyId)) return warn(state, { kind: "device", session });
    const { state: next, events } = switchTo(state, session, time, now, { isContinued: false, isKept: false });
    // The user accepted one on another device, but this is about another one
    return { state: offer?.kind === "new" && offer.hash !== init ? { ...next, offer } : next, events };
}

/**
 * Starts a secure chat, or starts from the beginning if there was one. The key that the user has now is given up, but only once there is a new one.
 * Don't offer this while ready is set
 */
export function start(state: DmState, chat: Chat, random: Random): DmState {
    const { text: _, ...pending } = createInit(chat, undefined, random, state.session?.keyId);
    return addMine(addInit({
        ...state,
        pending: { ...pending, isPosted: false },
        offer: undefined,
        approval: state.isSecure ? {} : undefined,
        replies: declineReplies(state.replies),
        answers: { count: 0, since: 0 }
    }, toHex(hashInit(pending.init))), pending.init);
}

const declineReplies = (replies: DmState["replies"]) =>
    Object.fromEntries(Object.entries(replies).map(([init, reply]) => [init, isFresh(reply.session.base) ? { ...reply, isDeclined: true } : reply]));

const isRecent = (time: number, now: number) => now - time < EXCHANGE_MS;

export const shouldRotate = ({ session, pending, ready, offer, approval, otherInit, replies, since, messages, isRestored }: DmState, now: number) =>
    session !== undefined && !pending && !ready && !offer && !approval
    // After a backup was restored, an exchange in the chat can be one that ended long ago
    && (isRestored || !(otherInit && isRecent(otherInit.time, now))
        && !Object.values(replies).some(({ time, isDeclined }) => !isDeclined && isRecent(time, now))
        && (now - since >= ROTATE_AFTER_MS || messages >= ROTATE_AFTER_MESSAGES));

export function rotate(state: DmState, chat: Chat, random: Random): DmState {
    if (!state.session) return state;
    const { text: _, ...pending } = createInit(chat, state.session, random);
    return addMine(addInit({ ...state, pending: { ...pending, isPosted: false } }, toHex(hashInit(pending.init))), pending.init);
}

function answer(state: DmState, chat: Chat, init: Init, now: number, random: Random): DmState {
    const { session, bytes } = createReply(chat, state.session, init, random, state.session?.keyId);
    const reply: Reply = { session, bytes, replyHash: hashBytes(bytes), previous: state.session?.keyId ?? NO_KEY_ID, time: now, isMine: true, isPosted: false };
    // Only the newest one is answered if there are several
    const replies = Object.fromEntries(Object.entries(state.replies).map(([hash, it]) => [hash, !it.isPosted && it.session.base === init.base ? { ...it, isReplaced: true } : it]));
    const pending = state.pending?.base === init.base ? undefined : state.pending;
    return addMine({ ...state, pending, replies: last({ ...replies, [toHex(init.hash)]: reply }, MAX_REPLIES) }, bytes);
}

const canAnswer = ({ answers }: DmState, now: number) => answers.count < MAX_ANSWERS || !isRecent(answers.since, now);
const countAnswer = ({ answers }: DmState, now: number) => isRecent(answers.since, now) ? { ...answers, count: answers.count + 1 } : { count: 1, since: now };

/** The user accepts the new key that they were asked about */
export function accept(state: DmState, chat: Chat, offer: Offer, now: number, random: Random): DmState {
    if (state.offer !== offer) return state;
    const accepted: DmState = { ...state, offer: undefined };
    // They still have the key from before, so somebody else got the new one
    if (offer.kind === "previous") return { ...accepted, approval: undefined, replies: declineReplies(state.replies) };
    if (hasSession(offer)) {
        const next = shareKeys(switchTo(accepted, offer.session, now, now, { isContinued: false, isKept: "ready" }).state, chat, random);
        return offer.kind === "answer" ? addMine({ ...next, resend: [...next.resend, offer.confirm] }, offer.confirm) : next;
    }
    if (offer.kind === "new") {
        return answer({ ...accepted, replies: declineReplies(state.replies), approval: state.isSecure ? { init: offer.hash } : undefined, answers: { count: 0, since: 0 } }, chat, readInit(offer.init), now, random);
    }
    return start(accepted, chat, random);
}

/** The user keeps the current key. Also stops waiting for a new one, but not if the partner may have its confirmation already */
export function decline(state: DmState): DmState {
    const { offer, history } = state;
    // The new one is right, so whoever uses the key from before is somebody else
    if (offer?.kind === "previous") {
        const isCurrent = state.session?.keyId === offer.session.keyId;
        return { ...state, offer: undefined, ...isCurrent && { session: undefined, isVerified: false }, history: addDeclined(history, offer.session) };
    }
    const replies = declineReplies(state.replies);
    const next: DmState = { ...state, offer: undefined, approval: undefined, pending: isStarting(state) ? undefined : state.pending, replies };
    if (!hasSession(offer)) return next;
    // Others use it, so what they write should stay readable
    return { ...next, history: addDeclined(history, offer.session), replies: filterReplies(replies, ({ session }) => session.keyId !== offer.session.keyId) };
}

/** keyId is that of the code that the user compared */
export const verify = (state: DmState, keyId: string): DmState => state.session?.keyId === keyId ? { ...state, isVerified: true } : state;

function handleInit(state: DmState, chat: Chat, bytes: Uint8Array, messageId: string, now: number, random: Random): Result {
    const init = readInit(bytes);
    const hash = toHex(init.hash);
    const isRepeated = state.unanswered?.hash === hash;
    if (state.seen.includes(hash) && !isRepeated) return unchanged(state);
    const next = addInit({ ...state, unanswered: isRepeated ? undefined : state.unanswered }, hash);
    const { session, pending, ready } = next;
    const wait = (waiting: DmState, ...events: DmEvent[]) => unchanged({ ...waiting, unanswered: { hash, init: bytes } }, ...events);

    // The newest init wins. An own one that isn't in the chat yet is newer than this, and then the partner answers that
    const isOlder = pending?.base === init.base && !pending.isPosted || ready?.session.base === init.base;

    if (isFresh(init.base)) {
        if (isOlder) return wait(next);
        // The user starts from the beginning too
        if (!next.isSecure && !chat.mustAsk || isStarting(next)) {
            return canAnswer(next, now) ? unchanged(answer({ ...next, approval: next.isSecure ? { init: hash } : undefined }, chat, init, now, random)) : wait(next);
        }
        // Throws if the public key is invalid
        createReply(chat, undefined, init, random);
        const offer: Offer = { kind: "new", init: bytes, hash };
        return next.isSecure ? warn(next, offer) : unchanged({ ...next, offer }, "asked");
    }

    // The partner already uses a key whose confirmation didn't arrive
    const used = Object.entries(next.replies).find(([, reply]) => isNextInit(init, reply.session, chat));
    if (used) {
        const { state: confirmed, events } = commitReply(next, chat, used[0], used[1], messageId, now, random);
        if (confirmed.session?.keyId !== init.base) return wait(confirmed, ...events);
        const result = handleInit({ ...confirmed, unanswered: { hash, init: bytes } }, chat, bytes, messageId, now, random);
        return { state: result.state, events: [...events, ...result.events] };
    }
    if (!session) return wait({ ...next, isSecure: true }, "behind");

    if (init.base === session.keyId) {
        if (!isNextInit(init, session, chat)) return unchanged(next);
        if (isOlder || isStarting(next) || !canAnswer(next, now)) return wait(next);
        return unchanged(answer(next, chat, init, now, random));
    }
    // Probably a device that didn't know about the newest key yet. If it still waits after that, it asks
    if (init.base === next.previous) return wait(next);
    return next.history.some(({ keyId }) => keyId === init.base) ? warn(next, { kind: "old", init: bytes, hash }) : wait(next, "behind");
}

const commitReply = (state: DmState, chat: Chat, init: string, { session, previous, isMine, isDeclined }: Reply, messageId: string, now: number, random: Random) =>
    commit(state, chat, session, init.split(" ")[0], messageId, now, isMine ? { kind: "reply", isDeclined } : { kind: "device", previous, isConfirmedByPartner: true }, random);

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
        // The confirmation can't be taken back anymore, so nothing has to be approved for it
        approval: isFresh(pending.base) ? undefined : next.approval,
        ready: { session, confirm },
        lastConfirm: { replyHash: hashBytes(bytes), bytes: confirm }
    }, confirm));
}

/**
 * For a wish to join a group, which any member can answer. The partner made a new key for it, but there is one already,
 * so the user has to agree to that first
 */
export function offerReply(state: DmState, chat: Chat, pending: Pending, bytes: Uint8Array, random: Random): Result {
    const session = acceptReply(chat, undefined, pending, bytes);
    if (!session || isKnown(state, session.keyId) || state.ready?.session.keyId === session.keyId) return unchanged(state);
    return warn(state, { kind: "answer", session, confirm: createConfirm(chat, session, state.session?.keyId ?? NO_KEY_ID, bytes, random).bytes });
}

/**
 * For a group: the partner still uses the key from before the user let them in with a new one. Either somebody else was faster with letting them in,
 * or the one who asked wasn't them. The older key mustn't come back silently, so the user has to decide.
 * Nothing changes before that. keyId is that of the key that they used
 */
export function offerPrevious(state: DmState, keyId: string): Result {
    const { session, replies } = state;
    const lock = getLockKey(state);
    const isUnused = session?.keyId === keyId && Object.values(replies).some(({ isMine, session: answered }) => isMine && answered === lock);
    return isUnused ? warn(state, { kind: "previous", session }) : unchanged(state);
}

/** For a group: another device of the user let the partner in with this key, which the user didn't accept here */
export function offerDevice(state: DmState, keyId: string): Result {
    const reply = Object.values(state.replies).find(({ isMine, session }) => !isMine && session.keyId === keyId);
    const isNew = reply && isFresh(reply.session.base) && state.session && !state.offer && getLockKey(state)?.keyId !== keyId;
    return isNew ? warn(state, { kind: "device", session: reply.session }) : unchanged(state);
}

/** An own device that isn't linked has a key */
const noticeUnlinked = (state: DmState, epoch: number): Result => {
    if (state.session && epoch === 1) return warn(state, { kind: "unlinked" });
    // That device answered what the user would be asked about here
    const offer = !state.session && state.offer?.kind === "new" ? undefined : state.offer;
    return unchanged({ ...state, isSecure: true, offer }, "other-device");
};

function handleConfirm(state: DmState, chat: Chat, bytes: Uint8Array, messageId: string, now: number, random: Random): Result {
    const confirm = readConfirm(bytes);
    const replyHash = toHex(confirm.replyHash);
    const found = Object.entries(state.replies).find(([, reply]) => reply.replyHash === replyHash);
    if (!found) {
        const isForeign = state.replyInits[replyHash] === "foreign";
        return isForeign ? noticeUnlinked(state, confirm.epoch) : unchanged(state);
    }
    const [init, reply] = found;
    const session = acceptConfirm(chat, reply.session, bytes);
    return session ? commitReply(state, chat, init, { ...reply, session }, messageId, now, random) : unchanged(state);
}

/** Only what the partner needs to go on. It is the same as before, so others can't learn anything from it */
function handleRequest(state: DmState, chat: Chat, bytes: Uint8Array, messageId: string, now: number, random: Random): Result {
    const { wanted, id } = readRequest(bytes);
    const wantedId = toHex(id);
    let found: Uint8Array | undefined;
    if (wanted === Wanted.Reply) {
        const reply = Object.entries(state.replies).find(([init, { isMine, isPosted, isDeclined }]) => isMine && isPosted && !isDeclined && init.startsWith(wantedId))?.[1];
        // The partner didn't see that there is a newer init
        const isIgnored = state.open.some(hash => hash.startsWith(wantedId)) && state.pending?.isPosted;
        const { unanswered } = state;
        const isUnanswered = unanswered?.hash.startsWith(wantedId);
        const base = isUnanswered ? readInit(unanswered!.init).base : state.pending?.base;
        found = reply?.bytes ?? (isIgnored && base === state.pending!.base ? state.pending!.init : undefined);
        if (!found && !state.offer && isUnanswered && unanswered && base) {
            const isForeign = state.session !== undefined && !state.missing && !isKnown(state, base);
            if (!isFresh(base) && (base === state.previous || isForeign)) {
                // Maybe they only miss the confirmation. If they still wait after that, they really use the key from before
                if (unanswered.isAsked) return warn({ ...state, unanswered: undefined }, { kind: "old", init: unanswered.init, hash: unanswered.hash });
                const next = { ...state, unanswered: { ...unanswered, isAsked: true } };
                return unchanged(state.lastConfirm ? postAgain(next, state.lastConfirm.bytes) : next);
            }
            return handleInit(state, chat, unanswered.init, messageId, now, random);
        }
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
        || Object.values(state.replies).some(({ isMine, isPosted, isDeclined, bytes: reply }) => isMine && isPosted && !isDeclined && isEqual(reply, bytes));
    return isNeeded ? postAgain(state, bytes) : state;
}

/** Messages of this user, from this device or another one */
function handleOwn(state: DmState, chat: Chat, type: number, bytes: Uint8Array, messageId: string, now: number, random: Random): Result {
    if (state.mine.includes(hashBytes(bytes))) {
        const resend = state.resend.filter(it => !isEqual(it, bytes));
        const { pending, ready } = state;
        if (pending && isEqual(pending.init, bytes)) return unchanged({ ...state, resend, pending: { ...pending, isPosted: true } });
        if (ready && isEqual(ready.confirm, bytes)) return commit({ ...state, resend, ready: undefined }, chat, ready.session, undefined, messageId, now, { kind: "ready" }, random);
        if (type === Type.Reply) {
            const replies = Object.fromEntries(Object.entries(state.replies).map(([init, it]) => [init, isEqual(it.bytes, bytes) ? { ...it, isPosted: true, isReplaced: undefined } : it]));
            const isNew = Object.values(state.replies).some(it => !it.isPosted && isEqual(it.bytes, bytes));
            return unchanged({ ...state, resend, replies, answers: isNew ? countAnswer(state, now) : state.answers });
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
            ...addInit(state, init),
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
        if (!box || isKnown(state, box.session.keyId) || box.session.base !== NO_KEY_ID && state.history.some(({ keyId }) => keyId === box.session.base)) return unchanged(next);
        const replies = Object.fromEntries(Object.entries(state.replies).map(([hash, it]) => [hash, hash === init && !it.isPosted ? { ...it, isReplaced: true } : it]));
        const reply: Reply = { ...box, bytes, replyHash, time: now, isMine: false, isPosted: true };
        return unchanged({ ...next, replies: last({ ...replies, [`${init} ${replyHash}`]: reply }, MAX_REPLIES) });
    }
    if (type === Type.Confirm) {
        const { epoch, replyHash } = readConfirm(bytes);
        const box = openDeviceBox(bytes, chat, epoch, chat.userId);
        if (!box) {
            // Posted before the devices were linked, and the key came with the codes
            const isCurrent = state.session?.root && acceptConfirm(chat, state.session, bytes);
            return isCurrent ? unchanged(state) : noticeUnlinked(state, epoch);
        }
        return commit(state, chat, box.session, state.replyInits[toHex(replyHash)], messageId, now, { kind: "device", previous: box.previous, isConfirmedByPartner: false }, random);
    }
    if (type === Type.Devices && chat.linkKey) {
        return handleDeviceKeys(state, openDevicesMessage(bytes, chat.linkKey, chat.userId, chat.channelId, chat.isPair ? chat.partnerId : undefined), getTime(messageId), now);
    }
    if (type === Type.Request) {
        const { wanted, id } = readRequest(bytes);
        const keyId = toHex(id);
        const count = state.resent[keyId] ?? 0;
        if (wanted !== Wanted.DeviceKey || !isKnown(state, keyId) || count >= MAX_RESENDS) return unchanged(state);
        return unchanged(shareKeys({ ...state, resent: last({ ...state.resent, [keyId]: count + 1 }, MAX_MINE) }, chat, random));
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
        if (senderId === chat.userId) return forgetOldRoots(handleOwn(state, chat, type, bytes, id, now, random));
        if (senderId !== chat.partnerId) return unchanged(state);
        switch (type) {
            case Type.Init: return forgetOldRoots(handleInit(state, chat, bytes, id, now, random));
            case Type.Reply: return handleReply(state, chat, bytes, random);
            case Type.Confirm: return forgetOldRoots(handleConfirm(state, chat, bytes, id, now, random));
            case Type.Request: return forgetOldRoots(handleRequest(state, chat, bytes, id, now, random));
            default: return unchanged(state);
        }
    } catch {
        return unchanged(state);
    }
}

/** What has to be posted now, in this order. It stays in here until it was handled as a message of the chat */
export const getOutbox = ({ pending, ready, replies, resend }: DmState) => [
    ...(ready ? [ready.confirm] : []),
    ...Object.values(replies).filter(({ isPosted, isDeclined, isReplaced }) => !isPosted && !isDeclined && !isReplaced).map(({ bytes }) => bytes),
    ...resend,
    // The confirmation has to be first in the chat
    ...(pending && !pending.isPosted && !ready ? [pending.init] : [])
];

const idToBytes = (keyId: string) => uint(BigInt(`0x${keyId}`), 8);

/** What to ask for if the partner was active but something is missing, or a linked device has a newer key */
export const getRequests = ({ session, pending, replies, missing }: DmState) => [
    ...(pending?.isPosted ? [createRequest(Wanted.Reply, hashInit(pending.init).slice(0, 8))] : []),
    ...Object.values(replies)
        .filter(({ isPosted, isDeclined, session: { base } }) => isPosted && !isDeclined && (isFresh(base) || base === session?.keyId))
        .map(({ bytes }) => createRequest(Wanted.Confirm, hashReply(bytes).slice(0, 8))),
    ...(missing ? [createRequest(Wanted.DeviceKey, idToBytes(missing))] : [])
];

/** The key to send with. "blocked" means that nothing can be sent, not even with a password. Undefined means that no device of the user had a key */
export const getSendKey = (state: DmState): MessageKey | "blocked" | undefined => {
    if (!state.isSecure) return;
    if (!state.session || state.offer || state.approval || isStartReady(state) || state.isRestored) return "blocked";
    return state.session;
};

/**
 * For two members of a group: the key to lock a group key for the partner with, and the only one that theirs may be locked with.
 * An exchange that only the other side still has to finish is enough, because nobody else can open what is locked with it
 */
export function getLockKey(state: DmState): MessageKey | undefined {
    const { ready, replies, approval, offer, isSecure, isRestored } = state;
    if (offer || isRestored) return;
    if (ready && isFresh(ready.session.base)) return ready.session;
    const answered = Object.entries(replies).filter(([init, { session, isDeclined, isReplaced }]) =>
        isFresh(session.base) && !isDeclined && !isReplaced && (!isSecure || approval?.init === init.split(" ")[0])).at(-1);
    if (answered) return answered[1].session;
    const key = getSendKey(state);
    return typeof key === "object" ? key : undefined;
}

/** Keys that were made with this one, which the partner could be using already because their confirmation is missing here */
export const getNextKeys = ({ replies, ready }: DmState, { keyId }: MessageKey): MessageKey[] =>
    [...ready ? [ready.session] : [], ...Object.values(replies).filter(({ isDeclined }) => !isDeclined).map(reply => reply.session)].filter(({ base }) => base === keyId);

const LATE_MS = 10 * 60 * 1000;

/** time is when the message was sent or last edited. isOutdated: the key was replaced before that, so somebody else may have written it */
export function findKey({ session, replies, history, offer }: DmState, keyId: string, time: number): { key: MessageKey; isOutdated: boolean; } | undefined {
    if (session?.keyId === keyId) return { key: session, isOutdated: false };
    const reply = Object.values(replies).find(it => it.session.keyId === keyId);
    if (reply) return { key: reply.session, isOutdated: reply.isDeclined === true };
    if (offer && "session" in offer && offer.session.keyId === keyId) return { key: offer.session, isOutdated: true };
    const old = history.find(key => key.keyId === keyId);
    return old && { key: old, isOutdated: time > old.until + (old.isRevoked ? 0 : LATE_MS) };
}

/** Call this for each message of the partner, and only after it could be decrypted. It shows that they use the key, if the confirmation is missing */
export function confirmByUse(state: DmState, chat: Chat, keyId: string, messageId: string, now: number, random: Random): Result {
    const found = Object.entries(state.replies).find(([, { session }]) => session.keyId === keyId);
    return found ? forgetOldRoots(commitReply(state, chat, found[0], found[1], messageId, now, random)) : unchanged(state);
}

/** All keys in the order that they were used in, for linked devices and backups */
export const getEntries = ({ session, previous, isVerified, history }: DmState): Entry[] => [
    ...history.map(({ epoch, keyId, previous, until, secret }) => ({ kind: EntryKind.ReadOnly, isVerified: false, epoch, keyId, previous, until, secret })),
    ...(session ? [{ kind: EntryKind.Current, isVerified, epoch: session.epoch, keyId: session.keyId, previous, until: 0, secret: session.root }] : [])
];

/**
 * Takes keys from a linked device, or from its QR codes. time is that of the message or the codes.
 * This only goes forward from the current key, so old messages can't bring back an old one
 */
export function handleDeviceKeys(state: DmState, entries: Entry[], time: number, now: number): Result {
    // There was a key, but that device doesn't have it either
    const newest = entries.at(-1);
    if (!newest) return unchanged({ ...state, isSecure: true });

    const old = entries.filter(({ kind }) => kind === EntryKind.ReadOnly).map(entry => {
        const next = entries.find(({ previous }) => previous === entry.keyId);
        return toOld(entry, entry.previous, entry.until, !next || next.epoch === 1);
    });
    const addOld = (to: DmState): DmState => {
        const missing = old.filter(({ keyId }) => !isKnown(to, keyId));
        const history = [...missing, ...to.history].sort((a, b) => a.until - b.until);
        return forgetOldRoots(unchanged({ ...to, isSecure: true, history })).state;
    };
    if (newest.kind !== EntryKind.Current) return unchanged(addOld(state));

    const { session: current, offer } = state;
    const isReplacedThere = (keyId: string) => old.some(key => key.keyId === keyId);
    if (current?.keyId === newest.keyId) {
        // The user decided for this key on the other device
        const isSettled = offer?.kind === "device" && isReplacedThere(offer.session.keyId);
        return unchanged(addOld({ ...state, offer: isSettled ? undefined : offer, isVerified: state.isVerified || newest.isVerified }));
    }

    const base = newest.epoch > 1 ? newest.previous : NO_KEY_ID;
    const session: Session = { epoch: newest.epoch, keyId: newest.keyId, root: newest.secret, secret: derive(newest.secret, "history"), base, initiatorId: "0" };
    if (isKnown(state, newest.keyId)) {
        // The user decided for the other key on both devices at once
        const isSwapped = current !== undefined && isReplacedThere(current.keyId) && state.history.some(({ keyId, isRevoked }) => keyId === newest.keyId && isRevoked);
        return isSwapped ? warn(addOld(state), { kind: "device", session }) : unchanged(addOld(state));
    }

    // From the newest key back to the current one
    const path = [newest];
    while (current && path[0].previous !== current.keyId) {
        const before = entries.find(({ keyId }) => keyId === path[0].previous);
        if (!before || path.includes(before)) return warn(addOld(state), { kind: "device", session });
        path.unshift(before);
    }
    const isDeclined = path.some(({ keyId }) => state.history.some(key => key.keyId === keyId && key.isRevoked));
    if (isDeclined) return warn(addOld(state), { kind: "device", session });

    const isContinued = current !== undefined && path.every(({ epoch }) => epoch > 1);
    const replacedAt = entries.find(({ keyId }) => keyId === current?.keyId)?.until || time;
    const { state: next, events } = switchTo(state, session, replacedAt, now, { previous: newest.previous, isContinued, isKept: isContinued });
    // Whether the other device answered the init that the user is asked about here
    const answered = Object.entries(state.replies).filter(([, reply]) => path.some(({ keyId }) => keyId === reply.session.keyId)).map(([init]) => init.split(" ")[0]);
    const isOther = offer?.kind === "new" && !answered.includes(offer.hash);
    return {
        state: { ...addOld(next), isVerified: newest.isVerified || next.isVerified, offer: isOther ? offer : next.offer },
        events
    };
}

/** Takes keys from a backup. Its current key may be an old one that somebody stole, so it isn't verified and only used to get a new one */
export function restoreBackup(state: DmState, entries: Entry[], time: number, now: number): Result {
    const { state: next, events } = handleDeviceKeys(state, entries.map(entry => ({ ...entry, isVerified: false })), time, now);
    return { state: next.session === state.session ? next : { ...next, isVerified: false, isRestored: true }, events };
}
