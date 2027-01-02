/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/carrier.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { MAGIC, toBase64 } from "./bytes";
import { getPhrase, hide, hideInSelectors, MAX_LENGTH, METHODS, reveal } from "./carrier";
import { createRandom, createVectors } from "./createVectors";
import { isHidden, parse } from "./messages";
import { cleanPhrase, DEFAULT_PHRASE, getNextPhrases, getPhraseProblem, getValidPhrases, MAX_PHRASE } from "./phrases";

const create = (length: number) => toBase64(new Uint8Array([...MAGIC, ...createRandom("carrier")(length)]));
const EMOJIS = ["🔒", "❤️", "1️⃣", "👩‍💻", "👍🏽", "🇨🇭", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "👨‍👩‍👧‍👦", "<:blob:123456789012345678>", "<a:blob:123456789012345678>"];

test("messages survive in every phrase that is allowed", () => {
    const text = create(200);
    for (const phrase of [...EMOJIS, ...EMOJIS.map(emoji => `${emoji} hi`), ...EMOJIS.map(emoji => `hi ${emoji}`), DEFAULT_PHRASE, "gone fishing 🎣 again", "می‌خواهم بروم", "暗号化"]) {
        assert.equal(getPhraseProblem(phrase), undefined, phrase);
        assert.equal(cleanPhrase(phrase), phrase);
        for (const method of METHODS) {
            const hidden = hide(text, phrase, method)!;
            assert.notEqual(hidden, text);
            assert.equal(reveal(hidden), text);
            assert.equal(getPhrase(hidden), phrase);
            assert.equal(hidden, hidden.trim());
            // Discord keeps spaces and what can be seen, so there is always something like that on both sides
            assert.match(hidden, / [^ ]+[^\u200b-\u200d\u2060-\u2064\udc00-\udc7f]/);
        }
    }
});

test("every byte arrives, in every length", () => {
    for (const method of METHODS) {
        for (let length = 0; length < 300; length++) {
            const text = toBase64(new Uint8Array([...MAGIC, ...Array.from({ length }, (_, i) => i * 7 + length)]));
            assert.equal(reveal(hide(text, "x", method)!), text);
        }
    }
});

test("nothing is longer than a message can be", () => {
    const limits = { dense: 743, safe: 495, tags: 743 };
    for (const method of METHODS) {
        assert(hide(create(limits[method] - MAGIC.length), DEFAULT_PHRASE, method)!.length <= MAX_LENGTH);
        assert.equal(hide(create(limits[method] - MAGIC.length + 1), DEFAULT_PHRASE, method), undefined);
    }
});

test("parts of a message aren't read as one", () => {
    for (const method of METHODS) {
        const hidden = hide(create(20), DEFAULT_PHRASE, method)!;
        const start = "Encrypted ".length;
        for (let end = start; end < hidden.length - "message".length; end++) {
            const cut = hidden.slice(0, end) + "message";
            assert.notEqual(reveal(cut), create(20));
        }
        assert.equal(reveal(hidden.slice(0, start) + hidden.slice(start + 2)), hidden.slice(0, start) + hidden.slice(start + 2));
    }
    for (const content of ["", "Hi ❤️", DEFAULT_PHRASE, "👩‍💻", "a\u200bb"]) assert.equal(reveal(content), content);
});

test("messages of version 1.0 can be read", () => {
    const text = create(300);
    for (const phrase of ["🔒", "❤️", DEFAULT_PHRASE]) assert.equal(reveal(hideInSelectors(text, phrase)), text);
    assert.equal(reveal(hideInSelectors(text, "x") + "!"), hideInSelectors(text, "x") + "!");
});

test("messages of exchanges are only hidden from the chat if nobody else sees a text", () => {
    const { handshake } = createVectors();
    const hidden = hide(handshake.confirm, "x", "dense")!;
    assert.deepEqual(parse(hidden), parse(handshake.confirm));
    assert(isHidden(handshake.confirm));
    assert(!isHidden(hidden));
});

test("phrases that don't work are refused", () => {
    const refused = [
        "", "  ", "\u200b", "\u2800", "\u3164 \u2800", "a".repeat(MAX_PHRASE + 1), "@everyone hi", "hi @Here", "@silent hi", "<@123456789012345678>", "hi <@&123456789012345678>",
        "<#123456789012345678> hi", "</help:123456789012345678>", "<t:1798761600:R>", "**bold** text", "`code` text", "```code```", "||spoiler|| x", "~~no~~ x", "a_b c", "back\\slash",
        "https://example.com x", "see www.example.com", "discord.gg/abc hi", ":wave: hi", "/shrug hi", "!help me", "+:wave", "# title", "> quote", ">>> quote", "- item", "-# small", "1. one",
        ".help me", "s/a/b", "$buy it", create(40), "a".repeat(40), hide(create(40), "**x** y", "dense")!
    ];
    for (const phrase of refused) {
        const problem = getPhraseProblem(phrase);
        assert(problem && problem.length < 60, phrase);
    }
    for (const phrase of ["...", "Hi :)", "love <3", "8:30:15", "It's fine, really!", "100%", "a - b", "hi~", "[busy]", "@home today", "What?"]) assert.equal(getPhraseProblem(phrase), undefined, phrase);
    assert.equal(getPhraseProblem(" hi  there ", ["x", "hi there"]), "Already in the list");
});

test("a phrase that was copied from a hidden message doesn't bring that one along", () => {
    for (const method of METHODS) {
        for (const phrase of ["👋", DEFAULT_PHRASE]) {
            const copied = cleanPhrase(hide(create(40), phrase, method)!);
            assert.equal(reveal(hide(create(100), copied, method)!), create(100));
            assert.equal(getPhraseProblem(copied), undefined);
            assert.equal(copied.replace(" \u2800", ""), phrase);
        }
    }
    assert.equal(cleanPhrase(hideInSelectors(create(40), "hi there")).replace(/[\ufe00-\ufe0f]/g, ""), "hi there");
});

test("phrases take turns", () => {
    const phrases = ["a", "b", "", "b", "c", "@everyone"];
    assert.deepEqual(getValidPhrases(phrases), ["a", "b", "c"]);
    const next = (last: string | undefined) => getNextPhrases({ isOn: true, phrases, isShuffled: false }, last);
    assert.deepEqual([undefined, "a", "b", "c", "gone"].map(last => next(last)[0]), ["a", "b", "c", "a", "a"]);

    let last: string | undefined;
    const counts: Record<string, number> = { a: 0, b: 0, c: 0 };
    for (let i = 0; i < 600; i++) {
        const [phrase] = getNextPhrases({ isOn: true, phrases, isShuffled: true }, last);
        assert.notEqual(phrase, last);
        counts[phrase]++;
        last = phrase;
    }
    assert(Object.values(counts).every(count => count > 120));
    assert.deepEqual(getNextPhrases({ isOn: true, phrases: ["a"], isShuffled: true }, "a"), ["a"]);
});
