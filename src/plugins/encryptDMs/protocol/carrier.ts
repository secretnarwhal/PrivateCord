/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Hides a message in invisible characters behind a text that the sender chose, so the chat isn't full of base64

import { fromBase64, toBase64 } from "./bytes";
import { MAGIC } from "./messages";

export const DEFAULT_COVER = "Encrypted message";
export const MAX_COVER = 100;
/** In UTF-16 units. Discord doesn't say how it counts, and this is the strictest way */
const MAX_LENGTH = 2000;

// Variation selectors: one for each byte
const toSelectors = (bytes: Uint8Array) => Array.from(bytes, byte => String.fromCodePoint(byte < 16 ? 0xfe00 + byte : 0xe0100 + byte - 16)).join("");

const isHighSelector = (code: number) => code >= 0xe0100 && code <= 0xe01ef;

const HIDDEN_MAGIC = toSelectors(MAGIC);

/** Turns the base64 text of a message into the cover with the message in it. Returns the base64 text if that doesn't fit */
export function hide(text: string, cover: string) {
    // Without what could be a hidden message itself, for example if the cover was copied from one
    const characters = Array.from(cover.trim()).filter(char => !isHighSelector(char.codePointAt(0)!));
    const visible = characters.slice(0, MAX_COVER).join("") || DEFAULT_COVER;
    const hidden = visible + toSelectors(fromBase64(text));
    return hidden.length <= MAX_LENGTH ? hidden : text;
}

/** Returns the base64 text that is hidden in a message, or the message itself if there is none */
export function reveal(content: string) {
    // The cover can end with a selector of its own, so the start has to be searched for
    const start = content.indexOf(HIDDEN_MAGIC);
    if (start < 0) return content;

    const bytes: number[] = [];
    for (const char of content.slice(start)) {
        const code = char.codePointAt(0)!;
        if (code >= 0xfe00 && code <= 0xfe0f) bytes.push(code - 0xfe00);
        else if (isHighSelector(code)) bytes.push(code - 0xe0100 + 16);
        else return content;
    }
    return toBase64(new Uint8Array(bytes));
}
