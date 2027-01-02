/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { utf8ToBytes } from "@noble/hashes/utils.js";

import { concat, fromBase64, id, isEqual, MAGIC, read, Reader, toBase64, toHex, toUtf8, uint } from "./bytes";
import { checkLinkKey, derive, open, Random, seal, sha256 } from "./crypto";
import { getDeviceContext } from "./handshake";
import { header, startReading, toText, Type } from "./messages";

/** Group: the group key of the current key, for devices that should send with it. It comes after the same key as ReadOnly */
export const EntryKind = { Current: 1, ReadOnly: 2, Group: 3 } as const;
export const PasswordKind = { Shared: 0, User: 1, Chat: 2 } as const;
const IS_VERIFIED = 1;
const IS_SHARED = 2;
export const MAX_ENTRIES = 23;
const NO_LINK_KEY = new Uint8Array(32);

export interface Entry {
    /** The root of a current 1:1 key. Of old keys and those of groups only what is needed to read messages */
    kind: number;
    isVerified: boolean;
    /** Another member of the group gave it to the user */
    isShared?: boolean;
    epoch: number;
    keyId: string;
    /** The key that it replaced, zeros if there was none */
    previous: string;
    /** When it was replaced, 0 for the current one */
    until: number;
    secret: Uint8Array;
}

/** Everything that another device needs, or that a backup has */
export interface Transfer {
    /** A backup has none, so that an old backup can't read newer keys */
    linkKey?: Uint8Array;
    userId: string;
    time: number;
    /** partnerId is 0 for the keys of a group itself */
    chats: { channelId: string; partnerId: string; entries: Entry[]; }[];
    passwords: { kind: number; id: string; password: string; }[];
}

const writeEntry = ({ kind, isVerified, isShared, epoch, keyId, previous, until, secret }: Entry) =>
    concat(uint(kind, 1), uint((isVerified ? IS_VERIFIED : 0) | (isShared ? IS_SHARED : 0), 1), uint(epoch, 4), uint(BigInt(`0x${keyId}`), 8), uint(BigInt(`0x${previous}`), 8), uint(until, 6), secret);

const readEntry = (reader: Reader): Entry => {
    const [kind, flags, epoch] = [reader.number(1), reader.number(1), reader.number(4)];
    if (kind < EntryKind.Current || kind > EntryKind.Group || flags & ~(IS_VERIFIED | IS_SHARED) || epoch < 1) throw new Error("Invalid key");
    return {
        kind, isVerified: (flags & IS_VERIFIED) > 0, ...flags & IS_SHARED ? { isShared: true } : {}, epoch,
        keyId: toHex(reader.bytes(8)), previous: toHex(reader.bytes(8)), until: reader.number(6), secret: reader.bytes(32)
    };
};

/** partnerId is only for keys of two members of a group */
const deviceKey = (linkKey: Uint8Array, userId: string, channelId: string, partnerId?: string) =>
    derive(checkLinkKey(linkKey), "devices", getDeviceContext({ userId, channelId, partnerId, isPair: partnerId !== undefined }));

/** Gives keys of a chat to the user's other devices, in that chat */
export function createDevicesMessage(linkKey: Uint8Array, userId: string, channelId: string, entries: Entry[], random: Random, partnerId?: string) {
    if (entries.length > MAX_ENTRIES) throw new Error("Too many keys");
    const head = header(Type.Devices);
    return toText(concat(head, seal(deviceKey(linkKey, userId, channelId, partnerId), concat(uint(entries.length, 1), ...entries.map(writeEntry)), head, random)));
}

/** Throws if it isn't from a linked device */
export function openDevicesMessage(bytes: Uint8Array, linkKey: Uint8Array, userId: string, channelId: string, partnerId?: string) {
    const message = startReading(bytes, Type.Devices);
    const head = message.done();
    const reader = read(open(deviceKey(linkKey, userId, channelId, partnerId), message.rest(), head));
    const entries = Array.from({ length: reader.number(1) }, () => readEntry(reader));
    reader.end();
    return entries;
}

/** Whether this has the keys with one member of a group */
export const isPairOf = ({ chats }: Transfer, { channelId, partnerId }: Transfer["chats"][number]) =>
    partnerId !== "0" && chats.some(chat => chat.channelId === channelId && chat.partnerId === "0");

/** Version 1 doesn't know what was added for groups */
const getVersion = (transfer: Transfer) =>
    transfer.chats.some(chat => isPairOf(transfer, chat) || chat.entries.some(({ kind, isShared }) => kind === EntryKind.Group || isShared)) ? 2 : 1;

export function writeTransfer(transfer: Transfer) {
    const { linkKey, userId, time, chats, passwords } = transfer;
    return concat(
        uint(getVersion(transfer), 1), linkKey ?? NO_LINK_KEY, id(userId), uint(time, 6),
        uint(chats.length, 2),
        ...chats.flatMap(({ channelId, partnerId, entries }) => [id(channelId), id(partnerId), uint(entries.length, 2), ...entries.map(writeEntry)]),
        uint(passwords.length, 2),
        ...passwords.flatMap(({ kind, id: owner, password }) => {
            const bytes = utf8ToBytes(password);
            return [uint(kind, 1), id(owner), uint(bytes.length, 2), bytes];
        })
    );
}

export function readTransfer(bytes: Uint8Array): Transfer {
    const reader = read(bytes);
    if (![1, 2].includes(reader.number(1))) throw new Error("Made by a newer version");
    const linkKey = reader.bytes(32);
    const transfer = {
        linkKey: isEqual(linkKey, NO_LINK_KEY) ? undefined : linkKey,
        userId: reader.id(),
        time: reader.number(6),
        chats: Array.from({ length: reader.number(2) }, () => ({
            channelId: reader.id(),
            partnerId: reader.id(),
            entries: Array.from({ length: reader.number(2) }, () => readEntry(reader))
        })),
        passwords: Array.from({ length: reader.number(2) }, () => ({
            kind: reader.number(1),
            id: reader.id(),
            password: toUtf8(reader.bytes(reader.number(2)))
        }))
    };
    reader.end();
    return transfer;
}

// QR codes

const QR_TYPE = 0x40;
const QR_DATA_BYTES = 700;
const MAX_QR_AGE = 10 * 60 * 1000;

/** The texts of the QR codes, which are shown one after the other */
export function createQrCodes(transfer: Uint8Array) {
    const total = Math.ceil(transfer.length / QR_DATA_BYTES);
    const checksum = sha256(transfer).slice(0, 8);
    return Array.from({ length: total }, (_, i) => toBase64(concat(
        MAGIC, uint(QR_TYPE, 1), checksum, uint(i, 2), uint(total, 2), transfer.slice(i * QR_DATA_BYTES, (i + 1) * QR_DATA_BYTES)
    )));
}

export interface QrProgress {
    checksum: string;
    total: number;
    parts: Record<number, Uint8Array>;
}

/** Codes can be scanned in any order. Throws if the text isn't one of them */
export function addQrCode(progress: QrProgress | undefined, text: string): { progress: QrProgress; transfer?: Uint8Array; } {
    const reader = startReading(fromBase64(text), QR_TYPE);
    const checksum = toHex(reader.bytes(8));
    const index = reader.number(2);
    const total = reader.number(2);
    if (index >= total) throw new Error("Invalid code");

    const old = progress?.checksum === checksum && progress.total === total ? progress.parts : {};
    const next = { checksum, total, parts: { ...old, [index]: reader.rest() } };
    if (Object.keys(next.parts).length < total) return { progress: next };

    const transfer = concat(...Array.from({ length: total }, (_, i) => next.parts[i]));
    if (toHex(sha256(transfer).slice(0, 8)) !== checksum) throw new Error("The codes don't fit together");
    return { progress: next, transfer };
}

/** The user also has to confirm that the codes are from their own computer, because somebody else could have made them */
export function readQrTransfer(bytes: Uint8Array, userId: string, now: number) {
    const transfer = readTransfer(bytes);
    if (!transfer.linkKey) throw new Error("Invalid code");
    if (transfer.userId !== userId) throw new Error("These codes are for another account");
    if (Math.abs(now - transfer.time) > MAX_QR_AGE) throw new Error("These codes are too old");
    return transfer;
}

// Backups

const BACKUP_MAGIC = new Uint8Array([0x56, 0x43, 0x42, 0x41, 0x4b, 1, 0, 0]);
export const BACKUP_ITERATIONS = 1_000_000;
const MIN_ITERATIONS = 600_000;
const MAX_ITERATIONS = 10_000_000;

/** Needs PBKDF2-HMAC-SHA-256 of the platform, because that is much faster */
export type DeriveBackupKey = (password: string, salt: Uint8Array, iterations: number) => Uint8Array;

export const startBackup = (random: Random) => concat(BACKUP_MAGIC, uint(BACKUP_ITERATIONS, 4), random(32));

export function readBackupHeader(bytes: Uint8Array) {
    const reader = read(bytes);
    if (!isEqual(reader.bytes(8), BACKUP_MAGIC)) throw new Error("Not a backup");
    const iterations = reader.number(4);
    if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) throw new Error("Invalid backup");
    return { iterations, salt: reader.bytes(32), head: reader.done(), sealed: reader.rest() };
}

/** Without what lets others act for the user: the link key, and the keys that groups use now */
export function finishBackup(head: Uint8Array, key: Uint8Array, transfer: Transfer, random: Random) {
    const chats = transfer.chats.map(chat => ({ ...chat, entries: chat.entries.filter(({ kind }) => kind !== EntryKind.Group) }));
    return concat(head, seal(key, writeTransfer({ ...transfer, chats, linkKey: undefined }), head, random));
}

export const openBackup = (bytes: Uint8Array, key: Uint8Array) => {
    const { head, sealed } = readBackupHeader(bytes);
    const transfer = readTransfer(open(key, sealed, head));
    if (transfer.linkKey) throw new Error("Invalid backup");
    return transfer;
};
