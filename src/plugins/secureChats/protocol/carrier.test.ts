/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/carrier.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { MAGIC, toBase64 } from "./bytes";
import { getHidden, getPhrase, hide, hideInSelectors, hideWithMagic, isBare, MAX_LENGTH, METHODS, reveal } from "./carrier";
import { createRandom, createVectors } from "./createVectors";
import { encryptText, isHidden, parse } from "./messages";
import { cleanPhrase, DEFAULT_PHRASE, getNextPhrases, getPhraseProblem, getValidPhrases, MAX_PHRASE } from "./phrases";

/** Type and key number */
const START = [1, 0, 0, 0, 1];
/** As long as a text with this many bytes that are hidden, at least 48 */
const create = (length: number, name = "carrier") => toBase64(new Uint8Array([...MAGIC, ...START, ...createRandom(name)(length - START.length)]));
const ZERO_WIDTH = Array.from("\u200b\u200c\u200d\u2060\u2061\u2062\u2063\u2064");

/** Shown as it is, and not as something encrypted */
const assertNormal = (content: string) => {
    assert.equal(reveal(content), content, JSON.stringify(content));
    assert(isBare(content) && parse(content) === undefined && getPhrase(content) === undefined && getHidden(content) === undefined);
};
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
            assert.equal(getHidden(hidden), text.slice(8));
            const old = hideWithMagic(text, phrase, method)!;
            assert.deepEqual([reveal(old), getPhrase(old), getHidden(old)], [text, phrase, text]);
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
            assert.equal(reveal(hideWithMagic(text, "x", method)!), text);
        }
        for (let length = 48; length < 400; length++) assert.equal(reveal(hide(create(length), "x", method)!), create(length));
    }
});

test("nothing is longer than a message can be", () => {
    const limits = { dense: 743, safe: 495, tags: 743 };
    for (const method of METHODS) {
        assert(hide(create(limits[method]), DEFAULT_PHRASE, method)!.length <= MAX_LENGTH);
        assert.equal(hide(create(limits[method] + 1), DEFAULT_PHRASE, method), undefined);
        // As PROTOCOL.md says it
        const key = { epoch: 1, keyId: "0123456789abcdef", secret: new Uint8Array(32) };
        const text = (length: number) => encryptText("x".repeat(length), 0, key, { channelId: "1", senderId: "1" }, createRandom("carrier"));
        const longest = { dense: 695, safe: 447, tags: 695 }[method];
        assert(hide(text(longest), DEFAULT_PHRASE, method));
        assert.equal(hide(text(longest + 1), DEFAULT_PHRASE, method), undefined);
    }
});

test("parts of a message aren't read as the whole one", () => {
    const start = "Encrypted ".length;
    for (const method of METHODS) {
        for (const hidden of [hide(create(60), DEFAULT_PHRASE, method)!, hideWithMagic(create(60), DEFAULT_PHRASE, method)!]) {
            const size = method === "tags" ? 2 : 1;
            for (let end = start; end < hidden.length - "message".length; end++) {
                const text = reveal(hidden.slice(0, end) + "message");
                // A text can have any length, so the first part of one can be one that can't be opened
                assert(text === hidden.slice(0, end) + "message" || create(60).startsWith(text.replace(/=+$/, "").slice(0, -1)) && text !== create(60));
            }
            assertNormal(hidden.slice(0, start) + hidden.slice(start + size));
            assertNormal(hidden.slice(0, start) + hidden.slice(start + 5 * size));
        }
        const hidden = hide(create(60), DEFAULT_PHRASE, method)!;
        const symbols = Array.from(hidden.slice(start, -"message".length));
        const put = (changed: string[]) => `Encrypted ${changed.join("")}message`;
        assert.equal(reveal(put(symbols)), create(60));
        // Less than the shortest text, which has 48 bytes
        for (let count = 0; count < 47 * 8 / { dense: 3, safe: 2, tags: 6 }[method]; count++) assertNormal(put(symbols.slice(0, count)));
        for (const content of [
            put(symbols.slice(1)), put([...symbols.slice(0, 20), "x", ...symbols.slice(20)]), put([...symbols.slice(0, 20), " ", ...symbols.slice(20)]), put([symbols[1], ...symbols]), put(symbols.reverse())
        ]) assertNormal(content);
    }
});

test("without the magic, only a text right behind the first space counts", () => {
    for (const method of METHODS) {
        const symbols = hide(create(80), "x y", method)!.slice(2, -1);
        for (const content of [`x ${symbols}y`, `x ${symbols}`, ` ${symbols}`, `👩‍💻 ${symbols}👩‍💻 x`, `x ${symbols} ${symbols}`]) assert.equal(reveal(content), create(80));
        for (const content of [symbols, `x${symbols}`, `x${symbols} y`, `hi x ${symbols}y`, `x\n${symbols}`, `x \u200d${symbols}y`]) assertNormal(content);
    }
    // Other types were never hidden, and key number 0 doesn't exist
    const change = (place: number, value: number) => {
        const bytes = [...MAGIC, ...START, ...createRandom("carrier")(1256)];
        bytes[MAGIC.length + place] = value;
        return toBase64(new Uint8Array(bytes)).slice(0, 800);
    };
    for (const method of METHODS) {
        for (const text of [change(0, 2), change(0, 0x10), change(0, 0x13), change(0, 0), change(1, 1), change(2, 1), change(4, 0)]) {
            const hidden = hide(text, "x", method);
            if (hidden) assertNormal(hidden);
        }
    }
    const { handshake, rotation, group, join, request, devices } = createVectors();
    for (const text of [handshake.confirm, rotation.confirm, group.message, join.groupHistory, request, devices]) {
        for (const method of METHODS) {
            const hidden = hide(text, "x", method);
            if (hidden) assertNormal(hidden);
        }
    }
});

test("messages of old versions can be read, and the first one counts if there are several", () => {
    for (const method of METHODS) {
        const [old, other] = [hideWithMagic(create(70, "old"), "a b", method)!, hide(create(70, "new"), "a b", method)!];
        assert.equal(reveal(`hi there ${old}`), create(70, "old"));
        assert.equal(reveal(old + old), create(70, "old"));
        assert.equal(reveal(other + other), create(70, "new"));
        // Always the same, in every version that knows both
        assert.equal(reveal(other + old), create(70, "old"));
        assert.equal(reveal(old + other), create(70, "old"));
    }
});

test("invisible characters that aren't from this plugin stay as they are", () => {
    const random = createRandom("invisible");
    const contents = ["", " ", "  ", "Hi ❤️", DEFAULT_PHRASE, "👩‍💻", "a\u200bb", "x \u200b", "\u200b \u200b", `x ${"\u200b".repeat(1900)}`, `||${"\u200b||||".repeat(200)} x`, "می‌خواهم بروم", "क्‍ष क्‍ष", ...EMOJIS, ...EMOJIS.map(emoji => `hi ${emoji.repeat(30)}`)];
    contents.forEach(assertNormal);

    // Each row that repeats itself
    for (const symbols of [ZERO_WIDTH.slice(0, 4), ZERO_WIDTH]) {
        for (let size = 1; size <= (symbols.length === 4 ? 6 : 3); size++) {
            for (let i = 0; i < symbols.length ** size; i++) {
                const part = Array.from({ length: size }, (_, j) => symbols[Math.floor(i / symbols.length ** j) % symbols.length]).join("");
                for (const length of [128, 192, 256]) assertNormal(`x ${part.repeat(Math.ceil(length / size)).slice(0, length)}y`);
            }
        }
    }

    // Other tools write bits with two symbols. The first letter here would be the type and the key number
    for (const text of ["က က္ကက္ကက္ကက္ကက္ကက္ကက္ကက္ကက္က", "Hello, this is a secret message"]) for (const size of [8, 16]) for (const [zero, one] of [[0, 1], [1, 0], [0, 2], [0, 3], [1, 2]]) {
        const bits = Array.from(text.replace(/ /g, size === 16 ? "က" : " "), char => char.charCodeAt(0).toString(2).padStart(size, "0"));
        for (const separator of ["", "\u200d"]) assertNormal(`x ${Array.from(bits.join(separator), bit => bit === "0" ? ZERO_WIDTH[zero] : bit === "1" ? ZERO_WIDTH[one] : bit).join("")}y`);
    }

    // Only the symbols of "safe", but with the start of a message with "dense"
    const start = "\u200b\u200b\u200d\u200b\u200b\u200b\u200b\u200b\u200b\u200b\u200b\u200b\u200d";
    for (let i = 0; i < 2000; i++) assertNormal(`x ${start}${Array.from(random(120 + i % 50), byte => ZERO_WIDTH[byte % 4]).join("")}y`);

    // Like InvisibleMessages, which doesn't use the first symbol. Every message needs that one
    for (let i = 0; i < 2000; i++) assertNormal(`x ${Array.from(random(200), byte => ["\u200c", "\u200d", "\u2061", "\u2062", "\u2063", "\u2064"][byte % 6]).join("")}y`);
    for (let i = 0; i < 20_000; i++) {
        const symbols = [ZERO_WIDTH, ZERO_WIDTH.slice(0, 4), Array.from({ length: 64 }, (_, i) => String.fromCodePoint(0xe0020 + i))][i % 3];
        assertNormal(`x ${Array.from(random(64 + i % 190), byte => symbols[byte % symbols.length]).join("")}y`);
    }
});

test("every method is recognised", () => {
    for (let i = 0; i < 2000; i++) {
        const text = create(48 + i % 400, `mixed ${i}`);
        for (const method of METHODS) assert.equal(reveal(hide(text, "a b", method)!), text);
    }
});

test("messages of version 1.0 can be read", () => {
    const text = create(300);
    for (const phrase of ["🔒", "❤️", DEFAULT_PHRASE]) assert.equal(reveal(hideInSelectors(text, phrase)), text);
    assert.equal(reveal(hideInSelectors(text, "x") + "!"), hideInSelectors(text, "x") + "!");
});

test("messages of exchanges are only hidden from the chat if nobody else sees a text", () => {
    const { handshake } = createVectors();
    const hidden = hideWithMagic(handshake.confirm, "x", "dense")!;
    assert.deepEqual(parse(hidden), parse(handshake.confirm));
    assert(isHidden(handshake.confirm));
    assert(!isHidden(hidden));
});

test("phrases that don't work are refused", () => {
    const refused = [
        "", "  ", "\u200b", "\u2800", "\u3164 \u2800", "a".repeat(MAX_PHRASE + 1), "@everyone hi", "hi @Here", "@silent hi", "<@123456789012345678>", "hi <@&123456789012345678>",
        "<#123456789012345678> hi", "</help:123456789012345678>", "<t:1798761600:R>", "**bold** text", "`code` text", "```code```", "||spoiler|| x", "~~no~~ x", "a_b c", "back\\slash",
        "https://example.com x", "see www.example.com", "discord.gg/abc hi", ":wave: hi", "/shrug hi", "!help me", "+:wave", "# title", "> quote", ">>> quote", "- item", "-# small", "1. one",
        ".help me", "s/a/b", "$buy it", create(60), "a".repeat(40), hide(create(60), "**x** y", "dense")!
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
            const copied = cleanPhrase(hide(create(60), phrase, method)!);
            assert.equal(reveal(hide(create(100), copied, method)!), create(100));
            assert.equal(getPhraseProblem(copied), undefined);
            assert.equal(copied.replace(" \u2800", ""), phrase);
        }
    }
    assert.equal(cleanPhrase(hideInSelectors(create(60), "hi there")).replace(/[\ufe00-\ufe0f]/g, ""), "hi there");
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
