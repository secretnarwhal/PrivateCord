/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Texts that don't fit in one message. Every part is a normal message, so this isn't part of the protocol

const FENCE = "```";
const CLOSING = `\n${FENCE}`;
const LANGUAGE = /^[\w+#.-]{1,20}(?=\n)/;
const JOINER = 0x200D;

/** Where a part can end. The whitespace there is left out. The first group is still in the part */
const BREAKS = [/()\n(?:[ \t]*\n)+/g, /()\n/g, /([.!?…]["'”’)\]]*) +|([。！？])/g, /() +/g];

/** Code points that belong to the one before. Intl.Segmenter would know all of them, but not every JS engine has it */
const EXTENDING = [
    [0x0300, 0x036F], [0x0591, 0x05C7], [0x0610, 0x061A], [0x064B, 0x065F], [0x093A, 0x094F], [0x0E31, 0x0E31], [0x0E34, 0x0E3A], [0x0E47, 0x0E4E],
    [JOINER, JOINER], [0x20D0, 0x20FF], [0x3099, 0x309A], [0xFE00, 0xFE0F], [0x1F3FB, 0x1F3FF], [0xE0020, 0xE007F], [0xE0100, 0xE01EF]
];
const isExtending = (point: number) => EXTENDING.some(([first, last]) => point >= first && point <= last);
/** Two of them are a flag */
const isRegional = (point: number) => point >= 0x1F1E6 && point <= 0x1F1FF;

const getSize = (point: number) => point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;

interface Position {
    index: number;
    /** UTF-8 bytes before it */
    bytes: number;
    /** Not inside something that is shown as one character */
    isClean: boolean;
}

/** All places between two code points */
function getPositions(text: string): Position[] {
    const positions: Position[] = [];
    let bytes = 0;
    let previous = 0;
    let regional = 0;
    for (let index = 0; index < text.length;) {
        const point = text.codePointAt(index)!;
        positions.push({ index, bytes, isClean: !isExtending(point) && previous !== JOINER && !(isRegional(point) && regional % 2) });
        regional = isRegional(point) ? regional + 1 : 0;
        previous = point;
        bytes += getSize(point);
        index += point > 0xFFFF ? 2 : 1;
    }
    positions.push({ index: text.length, bytes, isClean: true });
    return positions;
}

interface CodeBlock {
    start: number;
    contentStart: number;
    contentEnd: number;
    opening: string;
}

function getCodeBlocks(text: string): CodeBlock[] {
    const blocks: CodeBlock[] = [];
    let start = text.indexOf(FENCE);
    while (start >= 0) {
        const language = LANGUAGE.exec(text.slice(start + FENCE.length))?.[0] ?? "";
        const contentStart = start + FENCE.length + (language ? language.length + 1 : 0);
        const contentEnd = text.indexOf(FENCE, contentStart);
        // Discord shows one that is never closed as normal text
        if (contentEnd < 0) break;
        blocks.push({ start, contentStart, contentEnd, opening: `${FENCE}${language}\n` });
        start = text.indexOf(FENCE, contentEnd + FENCE.length);
    }
    return blocks;
}

const withoutEmptyLines = (text: string) => text.replace(/^(?:[ \t]*\n)+/, "");

/**
 * The first part of a text that has more than maxBytes in UTF-8, and what comes after it. There is no rest if everything fits.
 * Only whitespace between the two is lost. A code block that goes on is closed and opened again. maxBytes has to be at least 64
 */
export function splitFirst(text: string, maxBytes: number): { part: string; rest?: string; } {
    const positions = getPositions(text);
    if (positions[positions.length - 1].bytes <= maxBytes) return { part: text };

    const blocks = getCodeBlocks(text);
    const findBlock = (index: number) => blocks.find(({ start, contentEnd }) => index > start && index < contentEnd + FENCE.length);
    const sizes = new Map(positions.map(({ index, bytes }) => [index, bytes]));
    const canEnd = (index: number) => {
        const block = findBlock(index);
        // Not in its fences, and not before its first code
        if (block && (index > block.contentEnd || !text.slice(block.contentStart, index).trim())) return false;
        return index > 0 && sizes.get(index)! + (block ? CLOSING.length : 0) <= maxBytes;
    };

    const cut = (end: number, next: number) => {
        const block = findBlock(end);
        const part = text.slice(0, end).trimEnd();
        if (!block) return finish(part, text.slice(next));
        // Nothing else is in the block, so it ends here anyway
        if (!text.slice(end, block.contentEnd).trim()) return finish(part + CLOSING, text.slice(block.contentEnd + FENCE.length));
        return finish(part + CLOSING, block.opening + withoutEmptyLines(text.slice(next)));
    };
    const finish = (part: string, rest: string) => {
        if (!part) return splitFirst(rest, maxBytes);
        return rest.trim() ? { part, rest: withoutEmptyLines(rest) } : { part };
    };

    const findBreak = (pattern: RegExp, minBytes: number) => {
        let found: { end: number; next: number; } | undefined;
        for (const match of Array.from(text.matchAll(pattern))) {
            const end = match.index + (match[1] ?? match[2]).length;
            if (sizes.get(end)! > maxBytes) break;
            if (sizes.get(end)! >= minBytes && canEnd(end) && text.slice(0, end).trim()) found = { end, next: match.index + match[0].length };
        }
        return found;
    };

    // A short line before a long one isn't worth its own message. Words are only cut if there is nothing else
    for (const pattern of BREAKS) {
        const found = findBreak(pattern, pattern === BREAKS[BREAKS.length - 1] ? 1 : maxBytes / 2);
        if (found) return cut(found.end, found.next);
    }
    const possible = positions.filter(({ index }) => canEnd(index));
    const best = possible.filter(({ isClean }) => isClean).pop() ?? possible.pop();
    if (best) return cut(best.index, best.index);
    // A code block that starts with more spaces than fit in a part
    const { index } = positions.filter(({ bytes }) => bytes <= maxBytes).pop()!;
    return finish(text.slice(0, index), text.slice(index));
}

/** All parts, in the order that they are sent in */
export function splitText(text: string, maxBytes: number): string[] {
    const { part, rest } = splitFirst(text, maxBytes);
    return [part, ...rest ? splitText(rest, maxBytes) : []];
}
