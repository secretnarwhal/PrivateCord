/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// This folder is shared with the Android plugin. It can't use Discord, Node or browser APIs, or async functions,
// because Hermes can lose what they return. The formats are described in ../PROTOCOL.md

/** "PrivDMv2" as base64. Every message of this version starts with that, and short.ts makes it shorter for the chat */
export const MAGIC = new Uint8Array([0x3e, 0xb8, 0xaf, 0x0c, 0xcb, 0xf6]);

export const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
};

/** Big endian */
export const uint = (value: number | bigint | string, length: number) => {
    let rest = BigInt(value);
    if (rest < 0n || rest >> BigInt(length * 8)) throw new Error("Number out of range");
    const out = new Uint8Array(length);
    for (let i = length - 1; i >= 0; i--) {
        out[i] = Number(rest & 0xffn);
        rest >>= 8n;
    }
    return out;
};

export const id = (snowflake: string) => uint(snowflake, 8);

/** Discord's ids count from 2015 */
const DISCORD_EPOCH = 1_420_070_400_000;
/** When something with this id was made */
export const getTime = (snowflake: string) => Number(BigInt(snowflake) >> 22n) + DISCORD_EPOCH;
/** The first id of a time */
export const toSnowflake = (time: number) => (BigInt(Math.max(time - DISCORD_EPOCH, 0)) << 22n).toString();

const HEX = "0123456789abcdef";
export const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => HEX[byte >> 4] + HEX[byte & 15]).join("");

/** Throws if it isn't valid */
export const toUtf8 = (bytes: Uint8Array) => decodeURIComponent(Array.from(bytes, byte => `%${toHex(new Uint8Array([byte]))}`).join(""));

export const isEqual = (a: Uint8Array, b: Uint8Array) => {
    if (a.length !== b.length) return false;
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
    return difference === 0;
};

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export const toBase64 = (bytes: Uint8Array) => {
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
        const block = bytes[i] << 16 | (bytes[i + 1] ?? 0) << 8 | (bytes[i + 2] ?? 0);
        const rest = bytes.length - i;
        out += ALPHABET[block >> 18]
            + ALPHABET[block >> 12 & 63]
            + (rest > 1 ? ALPHABET[block >> 6 & 63] : "=")
            + (rest > 2 ? ALPHABET[block & 63] : "=");
    }
    return out;
};

/** Strict, so that there is only one text for the same bytes */
export const fromBase64 = (text: string) => {
    const length = text.length / 4 * 3 - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0);
    if (text.length % 4) throw new Error("Invalid base64");
    const out = new Uint8Array(length);
    for (let i = 0, offset = 0; i < text.length; i += 4) {
        let block = 0;
        for (let j = 0; j < 4; j++) {
            const value = ALPHABET.indexOf(text[i + j]);
            block = block << 6 | Math.max(value, 0);
        }
        for (let shift = 16; shift >= 0 && offset < length; shift -= 8) out[offset++] = block >> shift & 255;
    }
    if (toBase64(out) !== text) throw new Error("Invalid base64");
    return out;
};

export interface Reader {
    bytes(length: number): Uint8Array<ArrayBuffer>;
    number(length: number): number;
    id(): string;
    rest(): Uint8Array;
    /** Everything that was read so far */
    done(): Uint8Array;
    end(): void;
}

export const read = (input: Uint8Array): Reader => {
    let offset = 0;
    const bytes = (length: number) => {
        if (offset + length > input.length) throw new Error("Message is too short");
        return new Uint8Array(input.slice(offset, offset += length));
    };
    const big = (length: number) => bytes(length).reduce((value, byte) => value << 8n | BigInt(byte), 0n);
    return {
        bytes,
        number: length => Number(big(length)),
        id: () => big(8).toString(),
        rest: () => bytes(input.length - offset),
        done: () => input.slice(0, offset),
        end() {
            if (offset !== input.length) throw new Error("Message is too long");
        }
    };
};
