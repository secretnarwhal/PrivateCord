/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { utf8ToBytes } from "@noble/hashes/utils.js";

import { concat, fromBase64, id, MAGIC, read, toBase64, toHex, toUtf8, uint } from "./bytes";
import { isBare, reveal } from "./carrier";
import { derive, hash, open, Random, seal } from "./crypto";

const MAGIC_TEXT = toBase64(MAGIC);

/** 0x20 and 0x21 were the group keys of versions before 1.2, which had no list of who was let in */
export const Type = {
    Text: 0x01,
    Init: 0x10, Reply: 0x11, Confirm: 0x12, Request: 0x13,
    Pair: 0x22, GroupKey: 0x23, GroupShare: 0x24, GroupHistory: 0x25, Join: 0x26,
    Devices: 0x30
} as const;

/** What messages are encrypted with. The secret can't be used to get newer keys of the same chat */
export interface MessageKey {
    epoch: number;
    /** Hex */
    keyId: string;
    secret: Uint8Array;
}

export interface Place {
    channelId: string;
    senderId: string;
}

export const MAX_LENGTH = 2000;
/** The longest text that fits in a message, in UTF-8 */
export const MAX_TEXT_BYTES = 1446;

export const toText = (bytes: Uint8Array) => {
    const text = toBase64(bytes);
    if (text.length > MAX_LENGTH) throw new Error("Message is too long");
    return text;
};

/** Returns undefined if the text isn't a message of this version. It can be base64, short or invisible */
export function parse(content: string): { type: number; bytes: Uint8Array; } | undefined {
    const text = reveal(content);
    if (!text.startsWith(MAGIC_TEXT)) return;
    try {
        const bytes = fromBase64(text);
        return bytes.length > MAGIC.length ? { type: bytes[MAGIC.length], bytes } : undefined;
    } catch {
        return;
    }
}

/** Messages that users wrote, unlike those of exchanges */
export const isEncryptedText = (content: string) => {
    const message = parse(content);
    return message !== undefined && message.type < 0x10;
};

/**
 * Everything that isn't a text is hidden in the chat, also types that don't exist yet.
 * Except with a cover, because others would see that text without the plugin and the user wouldn't
 */
export const isHidden = (content: string) => {
    const message = parse(content);
    return message !== undefined && message.type >= 0x10 && isBare(content);
};

export const header = (type: number) => concat(MAGIC, uint(type, 1));

export const startReading = (bytes: Uint8Array, type: number) => {
    const reader = read(bytes);
    if (toHex(reader.bytes(MAGIC.length)) !== toHex(MAGIC) || reader.number(1) !== type) throw new Error("Wrong type of message");
    return reader;
};

export const hexToBytes = (hex: string) => new Uint8Array(hex.match(/../g)!.map(byte => parseInt(byte, 16)));
const keyHeader = ({ epoch, keyId }: MessageKey) => concat(uint(epoch, 4), hexToBytes(keyId));

// Text

const textKey = ({ secret }: MessageKey, senderId: string) => derive(secret, "message", id(senderId));

const textAad = (head: Uint8Array, { channelId, senderId }: Place, editedId: string) => concat(head, id(channelId), id(senderId), id(editedId));

/** editedId is the message that this is an edit of */
export function encryptText(text: string, time: number, key: MessageKey, place: Place, random: Random, editedId = "0") {
    const head = concat(header(Type.Text), keyHeader(key));
    const plain = concat(uint(0, 1), uint(time, 6), utf8ToBytes(text));
    return toText(concat(head, seal(textKey(key, place.senderId), plain, textAad(head, place, editedId), random)));
}

/** Nonce, tag, flags and time */
const MIN_SEALED_TEXT = 12 + 16 + 1 + 6;

export function readText(bytes: Uint8Array) {
    const reader = startReading(bytes, Type.Text);
    const epoch = reader.number(4);
    const keyId = toHex(reader.bytes(8));
    const head = reader.done();
    const sealed = reader.rest();
    if (sealed.length < MIN_SEALED_TEXT) throw new Error("Too short");
    return { epoch, keyId, head, sealed };
}

/** Throws if the message wasn't encrypted with this key by this person in this chat */
export function decryptText(bytes: Uint8Array, key: MessageKey, place: Place, messageId: string) {
    const { head, sealed } = readText(bytes);
    const secret = textKey(key, place.senderId);
    const attempt = (editedId: string) => open(secret, sealed, textAad(head, place, editedId));

    let plain: Uint8Array;
    try {
        plain = attempt("0");
    } catch {
        plain = attempt(messageId);
    }
    const reader = read(plain);
    // Flags of newer versions
    reader.bytes(1);
    return { time: reader.number(6), text: toUtf8(reader.rest()) };
}

// Files. They are encrypted by the platform, because they can be big

const FILE_MAGIC = new Uint8Array([0x56, 0x43, 0x45, 0x4e, 0x43, 2, 0, 0]);
export const FILE_HEADER_BYTES = 20;

const fileKey = ({ secret }: MessageKey, senderId: string) => derive(secret, "file", id(senderId));
const fileAad = (head: Uint8Array, { channelId, senderId }: Place) => concat(head, id(channelId), id(senderId));

/** A file is head + seal(key, time as 6 bytes + length of meta as 2 bytes + meta + file, aad) */
export function startFile(key: MessageKey, place: Place) {
    const head = concat(FILE_MAGIC, keyHeader(key));
    return { head, key: fileKey(key, place.senderId), aad: fileAad(head, place) };
}

/** Returns undefined if the file isn't of this version */
export function readFileHeader(head: Uint8Array) {
    if (head.length < FILE_HEADER_BYTES || toHex(head.slice(0, 8)) !== toHex(FILE_MAGIC)) return;
    const reader = read(head.slice(8, FILE_HEADER_BYTES));
    return { epoch: reader.number(4), keyId: toHex(reader.bytes(8)) };
}

// Requests to post something again

export const Wanted = { Reply: 1, Confirm: 2, GroupKey: 3, DeviceKey: 4 } as const;

export const createRequest = (wanted: number, wantedId: Uint8Array) => toText(concat(header(Type.Request), uint(wanted, 1), wantedId));

export function readRequest(bytes: Uint8Array) {
    const reader = startReading(bytes, Type.Request);
    const request = { wanted: reader.number(1), id: reader.bytes(8) };
    reader.end();
    return request;
}

export const shortHash = (name: string, ...parts: Uint8Array[]) => hash(name, ...parts).slice(0, 8);
