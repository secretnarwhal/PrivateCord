/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// What messages look like in the chat if they aren't hidden in a phrase: a dot instead of the 8 characters that are always the same.
// Users can write texts that start with a dot too, so only what has exactly the format of a known type counts

import { fromBase64, isEqual, MAGIC, read, toBase64 } from "./bytes";

const MAGIC_TEXT = toBase64(MAGIC);
const SHORT = /^\.([A-Za-z0-9+/]+)(==)?$/;
/** REQUEST, GROUP_HISTORY, ROLES and DEVICES. Only their length can be checked, so a long word or a path could look like one. Nobody ends those with this */
const MARKED_TYPES = [0x13, 0x25, 0x27, 0x30];
const MARK = "==";

/** Larger numbers of a key are possible, but nobody gets there */
const hasEpoch = (body: Uint8Array, offset: number) => !body[offset] && !body[offset + 1] && (body[offset + 2] | body[offset + 3]) > 0;

/** The format of each type, without the magic and the type. They throw or return false if it is something else */
const FORMATS: Record<number, (body: Uint8Array) => boolean> = {
    // Text
    0x01: body => body.length >= 47 && hasEpoch(body, 0),
    // INIT, REPLY, CONFIRM and REQUEST
    0x10: body => body.length === 1261 && body[0] === 0 && hasEpoch(body, 1),
    0x11: body => body.length === 1297 && body[0] < 2 && hasEpoch(body, 1),
    0x12: body => body.length === 177 && body[0] < 2 && hasEpoch(body, 1),
    0x13: body => body.length === 9 && body[0] >= 1 && body[0] <= 4,
    // PAIR
    0x22: body => isComplete(body.slice(40), [0x10, 0x11, 0x12, 0x13, 0x30]),
    // GROUP_KEY
    0x23(body) {
        const reader = read(body);
        reader.bytes(44);
        const members = reader.number(1);
        reader.bytes(members * 8 + 4);
        return hasEpoch(body, 0) && members > 0 && members <= 20 && reader.number(1) * 64 === reader.rest().length;
    },
    // GROUP_SHARE
    0x24(body) {
        const reader = read(body);
        reader.bytes(8);
        // A GROUP_KEY without the copies
        const head = reader.bytes(reader.number(1));
        return isComplete(new Uint8Array([...head, 0]), [0x23]) && reader.number(1) * 64 === reader.rest().length;
    },
    // GROUP_HISTORY
    0x25: body => body.length > 45 && body.length <= 45 + 28 * 50 && (body.length - 45) % 50 === 0,
    // JOIN
    0x26: body => body[8] < 20 && isComplete(body.slice(9 + body[8] * 8), [0x10]),
    // ROLES, which only newer versions read. This one just hides it
    0x27: body => body.length === 1241,
    // DEVICES
    0x30: body => body.length >= 29 && body.length <= 29 + 23 * 60 && (body.length - 29) % 60 === 0
};

/** Whether this is exactly one message of a known type, or of one of these types */
export const isComplete = (bytes: Uint8Array, types?: number[]) => {
    const type = bytes[MAGIC.length];
    return isEqual(bytes.slice(0, MAGIC.length), MAGIC) && (!types || types.includes(type)) && (FORMATS[type]?.(bytes.slice(MAGIC.length + 1)) ?? false);
};

/** Returns the whole base64 text of a short message, and everything else as it is */
export function expand(content: string) {
    const [, rest, mark] = SHORT.exec(content) ?? [];
    // Words can have the right length and first letters too. Without a digit, a message is posted in the long form
    if (!rest || !mark && !/[0-9]/.test(rest)) return content;
    const text = MAGIC_TEXT + rest.padEnd(Math.ceil(rest.length / 4) * 4, "=");
    try {
        const bytes = fromBase64(text);
        return isComplete(bytes) && MARKED_TYPES.includes(bytes[MAGIC.length]) === (mark !== undefined) ? text : content;
    } catch {
        return content;
    }
}

/** What to post instead of a base64 text. What wouldn't be read again stays long, like types that other versions may not know */
export function shorten(text: string) {
    if (!text.startsWith(MAGIC_TEXT)) return text;
    const short = `.${text.slice(MAGIC_TEXT.length).replace(/=+$/, "")}`;
    return [short, short + MARK].find(it => expand(it) === text) ?? text;
}
