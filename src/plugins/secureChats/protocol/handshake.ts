/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { concat, id, isEqual, read, toHex, uint } from "./bytes";
import { checkLinkKey, derive, hash, mac, NO_KEY, open, Random, seal, xwing } from "./crypto";
import { header, MessageKey, startReading, toText, Type } from "./messages";

const NO_ID = new Uint8Array(8);
const INIT_PUBLIC_KEY_BYTES = 1216;
const CIPHERTEXT_BYTES = 1120;
const HAS_PASSWORD = 1;
const DEVICE_BOX_BYTES = 76;

export interface Chat {
    channelId: string;
    userId: string;
    partnerId: string;
    /** Shared by the user's own devices */
    linkKey?: Uint8Array;
    /** The AES key of the password mode, if this chat or person has a password of its own. Never the shared one, because partners could guess it */
    passwordKey?: Uint8Array;
    /** For strangers: the user decides whether to answer their first init */
    mustAsk?: boolean;
    /** The two are members of this group, and use the key only for it */
    isPair?: boolean;
}

export interface Session extends MessageKey {
    /** Newer keys are made from this, so it is deleted once there is one */
    root: Uint8Array;
    /** The key that this one replaced, in hex */
    base: string;
    initiatorId: string;
    password?: "matches" | "differs" | "missing";
}

export interface Pending {
    init: Uint8Array;
    /** The private key */
    seed: Uint8Array<ArrayBuffer>;
    base: string;
    /** The key that it replaces. For a fresh start, this is the one that the user gave up */
    previous: string;
}

export interface Init {
    bytes: Uint8Array;
    hash: Uint8Array;
    epoch: number;
    base: string;
    publicKey: Uint8Array<ArrayBuffer>;
}

export const NO_KEY_ID = toHex(NO_ID);
export const isFresh = (base: string) => base === NO_KEY_ID;

export const hashInit = (bytes: Uint8Array) => hash("init", bytes);
export const hashReply = (bytes: Uint8Array) => hash("reply", bytes);

const scope = (channelId: string, a: string, b: string) => {
    const [low, high] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    return concat(uint(2, 2), uint(1, 1), id(channelId), id(low), id(high));
};

const initMac = (root: Uint8Array, body: Uint8Array, chat: Chat, senderId: string) =>
    mac(derive(root, "rotate"), concat(scope(chat.channelId, chat.userId, chat.partnerId), id(senderId), body));

/** Without a session this starts from the beginning, otherwise it replaces the key of the session */
export function createInit(chat: Chat, session: Session | undefined, random: Random, previous = session?.keyId ?? NO_KEY_ID): Pending & { text: string; } {
    const seed = random(32);
    const body = concat(
        header(Type.Init),
        uint(0, 1),
        uint(session ? session.epoch + 1 : 1, 4),
        session ? hexToId(session.keyId) : NO_ID,
        xwing.keygen(seed).publicKey
    );
    const init = concat(body, session ? initMac(session.root, body, chat, chat.userId) : NO_KEY);
    return { init, seed, base: session?.keyId ?? NO_KEY_ID, previous, text: toText(init) };
}

const hexToId = (hex: string) => uint(BigInt(`0x${hex}`), 8);

export function readInit(bytes: Uint8Array): Init {
    const reader = startReading(bytes, Type.Init);
    if (reader.number(1) !== 0) throw new Error("Unknown flags");
    const epoch = reader.number(4);
    const base = toHex(reader.bytes(8));
    const publicKey = reader.bytes(INIT_PUBLIC_KEY_BYTES);
    const tag = reader.bytes(32);
    reader.end();
    if (isFresh(base) && (epoch !== 1 || !isEqual(tag, NO_KEY))) throw new Error("Invalid start");
    return { bytes, hash: hashInit(bytes), epoch, base, publicKey };
}

/** Whether the partner made this with the key of the session */
export function isNextInit(init: Init, session: Session, chat: Chat) {
    const body = init.bytes.slice(0, -32);
    return init.base === session.keyId && init.epoch === session.epoch + 1
        && isEqual(init.bytes.slice(-32), initMac(session.root, body, chat, chat.partnerId));
}

function createSession(shared: Uint8Array, session: Session | undefined, init: Init, initiatorId: string, responderId: string, core: Uint8Array, channelId: string): Session {
    const transcript = hash("transcript", scope(channelId, initiatorId, responderId), id(initiatorId), id(responderId), init.bytes, core);
    const root = derive(shared, "root", transcript, 32, session?.root ?? NO_KEY);
    return {
        epoch: init.epoch,
        keyId: toHex(transcript.slice(0, 8)),
        secret: derive(root, "history"),
        root,
        base: init.base,
        initiatorId
    };
}

const finish = (body: Uint8Array, root: Uint8Array, role: string) => concat(body, mac(derive(root, `confirm ${role}`), body));

const isFinished = (bytes: Uint8Array, root: Uint8Array, role: string) =>
    isEqual(bytes.slice(-32), mac(derive(root, `confirm ${role}`), bytes.slice(0, -32)));

const passwordTag = (root: Uint8Array, role: string, { passwordKey }: Chat) =>
    passwordKey ? mac(derive(root, `password ${role}`), passwordKey) : NO_KEY;

/** Keys of one pair can't be passed off as those of another */
export const getDeviceContext = ({ userId, channelId, partnerId, isPair }: Pick<Chat, "userId" | "channelId"> & Partial<Chat>) =>
    concat(id(userId), id(channelId), ...isPair ? [id(partnerId!)] : []);

const boxKey = (linkKey: Uint8Array, chat: Chat) => derive(checkLinkKey(linkKey), "device box", getDeviceContext(chat));

/** Random if there are no other devices, so that the partner doesn't know */
const createBox = (session: Session, previous: string, before: Uint8Array, chat: Chat, random: Random) => chat.linkKey
    ? seal(boxKey(chat.linkKey, chat), concat(session.root, hexToId(session.keyId), hexToId(previous)), before, random)
    : random(DEVICE_BOX_BYTES);

const boxOffset = -(DEVICE_BOX_BYTES + 32);

/** The session in a reply or confirmation of another device of the user, and the key that it replaced there */
export function openDeviceBox(bytes: Uint8Array, chat: Chat, epoch: number, initiatorId: string): { session: Session; previous: string; } | undefined {
    if (!chat.linkKey) return;
    try {
        const reader = read(open(boxKey(chat.linkKey, chat), bytes.slice(boxOffset, -32), bytes.slice(0, boxOffset)));
        const root = reader.bytes(32);
        const keyId = toHex(reader.bytes(8));
        const previous = toHex(reader.bytes(8));
        const base = epoch > 1 ? previous : NO_KEY_ID;
        const role = initiatorId === chat.userId ? "initiator" : "responder";
        return isFinished(bytes, root, role) ? { session: { epoch, keyId, secret: derive(root, "history"), root, base, initiatorId }, previous } : undefined;
    } catch {
        return;
    }
}

const flags = ({ passwordKey }: Chat) => uint(passwordKey ? HAS_PASSWORD : 0, 1);

/** Throws if the public key is invalid. previous is the key that the user gave up, for a fresh start */
export function createReply(chat: Chat, session: Session | undefined, init: Init, random: Random, previous = session?.keyId ?? NO_KEY_ID) {
    const { cipherText, sharedSecret } = xwing.encapsulate(init.publicKey, random(64));
    const core = concat(header(Type.Reply), flags(chat), uint(init.epoch, 4), init.hash, cipherText);
    const next = createSession(sharedSecret, isFresh(init.base) ? undefined : session, init, chat.partnerId, chat.userId, core, chat.channelId);
    const beforeBox = concat(core, passwordTag(next.root, "responder", chat));
    const bytes = finish(concat(beforeBox, createBox(next, previous, beforeBox, chat, random)), next.root, "responder");
    return { session: next, bytes, text: toText(bytes) };
}

export function readReply(bytes: Uint8Array) {
    const reader = startReading(bytes, Type.Reply);
    const flag = reader.number(1);
    const epoch = reader.number(4);
    const initHash = reader.bytes(32);
    const cipherText = reader.bytes(CIPHERTEXT_BYTES);
    const core = reader.done();
    const password = reader.bytes(32);
    reader.bytes(DEVICE_BOX_BYTES + 32);
    reader.end();
    return { hasPassword: readPassword(flag, password), epoch, initHash, cipherText, core, password };
}

const checkPassword = (root: Uint8Array, role: string, chat: Chat, hasPassword: boolean, tag: Uint8Array): Session["password"] => {
    if (!chat.passwordKey) return;
    if (!hasPassword) return "missing";
    return isEqual(tag, passwordTag(root, role, chat)) ? "matches" : "differs";
};

const readPassword = (flag: number, tag: Uint8Array) => {
    if (flag & ~HAS_PASSWORD || !flag && !isEqual(tag, NO_KEY)) throw new Error("Invalid flags");
    return flag === HAS_PASSWORD;
};

/** Returns undefined if the reply isn't valid */
export function acceptReply(chat: Chat, session: Session | undefined, pending: Pending, bytes: Uint8Array): Session | undefined {
    const init = readInit(pending.init);
    const reply = readReply(bytes);
    if (!isEqual(reply.initHash, init.hash) || reply.epoch !== init.epoch) return;

    const base = isFresh(pending.base) ? undefined : session;
    if (base && base.keyId !== pending.base) return;
    const shared = xwing.decapsulate(reply.cipherText, pending.seed);
    const next = createSession(shared, base, init, chat.userId, chat.partnerId, reply.core, chat.channelId);
    if (!isFinished(bytes, next.root, "responder")) return;
    return { ...next, password: checkPassword(next.root, "responder", chat, reply.hasPassword, reply.password) };
}

export function createConfirm(chat: Chat, session: Session, previous: string, reply: Uint8Array, random: Random) {
    const beforeBox = concat(header(Type.Confirm), flags(chat), uint(session.epoch, 4), hashReply(reply), passwordTag(session.root, "initiator", chat));
    const bytes = finish(concat(beforeBox, createBox(session, previous, beforeBox, chat, random)), session.root, "initiator");
    return { bytes, text: toText(bytes) };
}

export function readConfirm(bytes: Uint8Array) {
    const reader = startReading(bytes, Type.Confirm);
    const flag = reader.number(1);
    const epoch = reader.number(4);
    const replyHash = reader.bytes(32);
    const password = reader.bytes(32);
    reader.bytes(DEVICE_BOX_BYTES + 32);
    reader.end();
    return { hasPassword: readPassword(flag, password), epoch, replyHash, password };
}

/** Returns undefined if the confirmation isn't valid */
export function acceptConfirm(chat: Chat, session: Session, bytes: Uint8Array): Session | undefined {
    const confirm = readConfirm(bytes);
    if (confirm.epoch !== session.epoch || !isFinished(bytes, session.root, "initiator")) return;
    return { ...session, password: checkPassword(session.root, "initiator", chat, confirm.hasPassword, confirm.password) };
}

/** 60 digits in groups of 5, the same for both sides as long as they use the same key */
export function getSafetyCode({ root }: Session) {
    const reader = read(derive(root, "safety code", new Uint8Array(), 60));
    return Array.from({ length: 12 }, () => String(reader.number(5) % 100_000).padStart(5, "0")).join(" ");
}
