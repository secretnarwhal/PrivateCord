/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/split.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_TEXT_BYTES } from "./messages";
import { splitText } from "./split";

const MAX = MAX_TEXT_BYTES;
const getSize = (text: string) => new TextEncoder().encode(text).length;

function split(text: string, max = MAX) {
    const parts = splitText(text, max);
    for (const part of parts) {
        assert.ok(getSize(part) <= max, "every part fits");
        assert.ok(part.trim(), "no part is empty");
        assert.equal(Buffer.from(part).toString(), part, "no surrogate pair is cut");
    }
    return parts;
}

test("texts that fit stay as they are", () => {
    for (const text of ["a", " a\n", "a".repeat(MAX), "я".repeat(MAX / 2), "```js\na\n```"]) assert.deepEqual(split(text), [text]);
});

test("one byte more needs a second part", () => {
    assert.deepEqual(split("a".repeat(MAX + 1)), ["a".repeat(MAX), "a"]);
});

test("the longest texts that Discord allows", () => {
    for (const text of ["a", "я", "あ", "😀".slice(0, 2)].flatMap(it => [it.repeat(2000 / it.length), it.repeat(4000 / it.length)])) {
        assert.equal(split(text).join(""), text);
    }
    assert.equal(split("a".repeat(2000)).length, 2);
    assert.equal(split("я".repeat(2000)).length, 3);
    assert.equal(split("a".repeat(4000)).length, 3);
});

test("the best place that is near the end is used", () => {
    const word = (length: number) => "a".repeat(length);
    assert.deepEqual(split(`${word(35)}\n\n${word(10)}\n${word(10)} ${word(30)}`, 64), [word(35), `${word(10)}\n${word(10)} ${word(30)}`]);
    assert.deepEqual(split(`${word(10)}\n\n${word(30)}\n${word(10)} ${word(30)}`, 64), [`${word(10)}\n\n${word(30)}`, `${word(10)} ${word(30)}`]);
    assert.deepEqual(split(`${word(10)}. ${word(30)}! ${word(10)} ${word(30)}`, 64), [`${word(10)}. ${word(30)}!`, `${word(10)} ${word(30)}`]);
    assert.deepEqual(split(`${word(10)} ${word(30)} ${word(30)}`, 64), [`${word(10)} ${word(30)}`, word(30)]);
    assert.deepEqual(split(`${word(10)} ${word(60)}`, 64), [word(10), word(60)]);
});

test("the indentation of the next line stays", () => {
    assert.deepEqual(split(`- ${"a".repeat(40)}\n  - ${"b".repeat(40)}`, 64), [`- ${"a".repeat(40)}`, `  - ${"b".repeat(40)}`]);
});

test("emojis of several code points stay together", () => {
    for (const emoji of ["👨‍👩‍👧‍👦", "👍🏽", "❤️", "🇩🇪", "1️⃣", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "é"]) {
        const text = emoji.repeat(400);
        const parts = split(text);
        assert.equal(parts.join(""), text);
        for (const part of parts) assert.equal(part.length % emoji.length, 0, `${emoji} isn't cut`);
    }
});

test("a character that is longer than a part is cut, but not inside a code point", () => {
    const text = `a${"\u0301".repeat(200)}`;
    assert.equal(split(text, 64).join(""), text);
});

test("code blocks are closed and opened again", () => {
    const lines = Array.from({ length: 120 }, (_, i) => `    const value${i} = ${i};`);
    const parts = split(`Look:\n\`\`\`ts\n${lines.join("\n")}\n\`\`\`\nDone`);
    assert.ok(parts.length > 1);
    parts.forEach((part, i) => {
        assert.equal(part.split("```").length, 3, "one whole block in every part");
        if (i) assert.ok(part.startsWith("```ts\n    const value"));
        if (i < parts.length - 1) assert.ok(part.endsWith(";\n```"));
    });
    assert.ok(parts[0].startsWith("Look:\n```ts\n"));
    assert.ok(parts[parts.length - 1].endsWith("\n```\nDone"));
    assert.deepEqual(parts.flatMap(part => part.match(/^ {4}const.*$/gm)), lines);
});

test("a code block that ends at the split isn't opened again", () => {
    assert.deepEqual(split(`\`\`\`\n${"a".repeat(56)}\n\`\`\`\n${"b".repeat(20)}`, 64), [`\`\`\`\n${"a".repeat(56)}\n\`\`\``, "b".repeat(20)]);
});

test("a code block that is never closed is normal text", () => {
    assert.deepEqual(split(`\`\`\`${"a".repeat(70)}`, 64), [`\`\`\`${"a".repeat(61)}`, "a".repeat(9)]);
});

test("whitespace never makes an empty part", () => {
    assert.deepEqual(split(`a${" ".repeat(500)}b`, 64), ["a", "b"]);
    assert.deepEqual(split(`a${"\n".repeat(500)}b`, 64), ["a", "b"]);
    assert.deepEqual(split(`${" ".repeat(500)}b`, 64).map(part => part.trim()), ["b"]);
});

test("nothing gets lost in random texts", () => {
    let seed = 1;
    const random = (max: number) => {
        seed = seed * 48271 % 0x7FFFFFFF;
        return seed % max;
    };
    // Without words that could be the language of a code block, because fences repeat that
    const pieces = ["ä", "wörd", " ", "  ", "\n", "\n\n", ". ", "。", "я", "あ", "😀", "👨‍👩‍👧", "🇩🇪", "👍🏽", "`", "``", "```", "```js\n", "\n```\n", "\t", "x".repeat(50), "\u0301"];
    // Only fences have these
    const withoutFences = (text: string) => text.replace(/[\s`]/g, "").replaceAll("js", "");
    for (let i = 0; i < 20_000; i++) {
        const text = "a" + Array.from({ length: 1 + random(80) }, () => pieces[random(pieces.length)]).join("");
        const parts = split(text, 64 + random(60));
        assert.equal(withoutFences(parts.join("")), withoutFences(text));
    }
});
