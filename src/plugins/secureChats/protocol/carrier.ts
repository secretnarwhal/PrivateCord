/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Hides a message in invisible characters inside of a phrase that the sender chose, so the chat isn't full of base64.
// Discord can remove invisible characters, so whoever sends with this has to compare what arrived, see delivery.ts

import { fromBase64, MAGIC, toBase64 } from "./bytes";
import { expand, isComplete } from "./short";

/** In UTF-16 units. Discord doesn't say how it counts, and this is the strictest way */
export const MAX_LENGTH = 2000;

interface Alphabet {
    symbols: string[];
    bits: number;
}

// Not one after the other, because right-to-left marks and deprecated characters are in between
const ZERO_WIDTH = ["\u200b", "\u200c", "\u200d", "\u2060", "\u2061", "\u2062", "\u2063", "\u2064"];

/** In the order in which they are tried */
export const METHODS = ["dense", "safe", "tags"] as const;
export type Method = typeof METHODS[number];

const ALPHABETS: Record<Method, Alphabet> = {
    dense: { symbols: ZERO_WIDTH, bits: 3 },
    safe: { symbols: ZERO_WIDTH.slice(0, 4), bits: 2 },
    tags: { symbols: Array.from({ length: 64 }, (_, i) => String.fromCodePoint(0xe0020 + i)), bits: 6 }
};

/** The highest bits first, and zeros at the end */
const toSymbols = (bytes: Uint8Array, { symbols, bits }: Alphabet) => {
    let out = "";
    let buffer = 0;
    let count = 0;
    for (const byte of bytes) {
        buffer = buffer << 8 | byte;
        count += 8;
        while (count >= bits) {
            count -= bits;
            out += symbols[buffer >> count];
            buffer &= (1 << count) - 1;
        }
    }
    return count ? out + symbols[buffer << bits - count] : out;
};

const fromSymbols = (values: number[], bits: number) => {
    const out: number[] = [];
    let buffer = 0;
    let count = 0;
    for (const value of values) {
        buffer = buffer << bits | value;
        count += bits;
        if (count < 8) continue;
        count -= 8;
        out.push(buffer >> count);
        buffer &= (1 << count) - 1;
    }
    // Something is missing or was added
    return count < bits && !buffer ? new Uint8Array(out) : undefined;
};

const FORMATS = METHODS.map(method => {
    const alphabet = ALPHABETS[method];
    return {
        // It ends with a whole symbol in all of them
        magic: toSymbols(MAGIC, alphabet),
        bits: alphabet.bits,
        values: new Map(alphabet.symbols.map((symbol, i) => [symbol, i]))
    };
});

/** Looks empty, but isn't a space, so it isn't cut off at the end of a message */
const BLANK = "\u2800";

/** Whether there is no place inside of the phrase, like in a single emoji. The message is behind it then */
export const isSingle = (phrase: string) => !phrase.includes(" ");

const putInside = (bytes: Uint8Array, phrase: string, method: Method) => {
    const padded = isSingle(phrase) ? `${phrase} ${BLANK}` : phrase;
    const place = padded.indexOf(" ") + 1;
    const content = padded.slice(0, place) + toSymbols(bytes, ALPHABETS[method]) + padded.slice(place);
    return content.length <= MAX_LENGTH ? content : undefined;
};

/** Returns undefined if it doesn't fit. The phrase has to be one that phrases.ts allows, and the text that of a message with type 0x01. Others wouldn't be found again */
export const hide = (text: string, phrase: string, method: Method) => putInside(fromBase64(text).slice(MAGIC.length), phrase, method);

/** What versions up to 1.1.1-beta7 sent. Only for tests */
export const hideWithMagic = (text: string, phrase: string, method: Method) => putInside(fromBase64(text), phrase, method);

interface Found {
    /** The whole base64 text */
    text: string;
    /** What is really in the content, as base64 */
    hidden: string;
    start: number;
    end: number;
}

const readSymbols = (content: string, start: number, { values }: typeof FORMATS[number]) => {
    const found: number[] = [];
    let end = start;
    for (const char of content.slice(start)) {
        const value = values.get(char);
        if (value === undefined) break;
        found.push(value);
        end += char.length;
    }
    return { found, end };
};

function findWithMagic(content: string): Found | undefined {
    for (const format of FORMATS) {
        const start = content.indexOf(format.magic);
        if (start < 0) continue;
        const { found, end } = readSymbols(content, start, format);
        const bytes = fromSymbols(found, format.bits);
        return bytes && { text: toBase64(bytes), hidden: toBase64(bytes), start, end };
    }
}

/** Messages are random, so they have all 4 symbols of "safe", and more than those with the other methods. What other tools hide often only has 2 or 3 */
const MIN_DIFFERENT = 5;

/** Only right behind the first space, and only what has exactly the format of a text. Everything else could be from something else, and stays as it is */
function findText(content: string): Found | undefined {
    const start = content.indexOf(" ") + 1;
    if (!start) return;
    for (const format of FORMATS) {
        const { found, end } = readSymbols(content, start, format);
        const hidden = new Set(found).size >= Math.min(format.values.size, MIN_DIFFERENT) && fromSymbols(found, format.bits);
        if (!hidden) continue;
        const bytes = new Uint8Array([...MAGIC, ...hidden]);
        if (isComplete(bytes, [0x01])) return { text: toBase64(bytes), hidden: toBase64(hidden), start, end };
    }
}

const find = (content: string) => findWithMagic(content) ?? findText(content);
const findHidden = (content: string) => find(content) ?? findSelectors(content);

/** Returns the whole base64 text of a message that is hidden or short, and everything else as it is. So the same message is always the same text */
export const reveal = (content: string) => findHidden(content)?.text ?? expand(content);

/** What is hidden in the content as base64, exactly as it was sent */
export const getHidden = (content: string) => findHidden(content)?.hidden;

/** Whether nothing is around a message, so others see random letters */
export const isBare = (content: string) => !findHidden(content);

/** The phrase that a message is hidden in */
export function getPhrase(content: string) {
    const found = find(content);
    if (!found) return;
    const rest = content.slice(found.end);
    return (content.slice(0, found.start) + (rest === BLANK ? "" : rest)).trim();
}

// Variation selectors: one for each byte, behind the phrase. Discord removes them, so this is only for reading what version 1.0 sent

const toSelector = (byte: number) => String.fromCodePoint(byte < 16 ? 0xfe00 + byte : 0xe0100 + byte - 16);
const SELECTOR_MAGIC = Array.from(MAGIC, toSelector).join("");

function findSelectors(content: string): Found | undefined {
    // The phrase can end with a selector of its own, so the start has to be searched for
    const start = content.indexOf(SELECTOR_MAGIC);
    if (start < 0) return;

    const bytes: number[] = [];
    for (const char of content.slice(start)) {
        const code = char.codePointAt(0)!;
        if (code >= 0xfe00 && code <= 0xfe0f) bytes.push(code - 0xfe00);
        else if (code >= 0xe0100 && code <= 0xe01ef) bytes.push(code - 0xe0100 + 16);
        else return;
    }
    const text = toBase64(new Uint8Array(bytes));
    return { text, hidden: text, start, end: content.length };
}

/** Only for tests */
export const hideInSelectors = (text: string, phrase: string) => phrase + Array.from(fromBase64(text), toSelector).join("");
