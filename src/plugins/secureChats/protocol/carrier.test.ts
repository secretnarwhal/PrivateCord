/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/carrier.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { MAGIC, toBase64 } from "./bytes";
import { DEFAULT_COVER, hide, reveal } from "./carrier";
import { createRandom, createVectors } from "./createVectors";
import { isHidden, parse } from "./messages";

const create = (length: number) => toBase64(new Uint8Array([...MAGIC, ...createRandom("carrier")(length)]));

test("messages survive in any cover", () => {
    const text = create(300);
    // The heart and the keycap end with a selector, and others have joiners or are Discord's own
    for (const cover of ["🔒", "❤️", "1️⃣", "👩‍💻", "<:blob:123456789012345678>", "gone fishing", " ", "a".repeat(500)]) {
        const hidden = hide(text, cover);
        assert.notEqual(hidden, text);
        assert.equal(reveal(hidden), text);
    }
    assert(hide(text, " ").startsWith(DEFAULT_COVER));
});

test("a cover can't break the message", () => {
    const [text, other] = [create(300), create(40)];
    // Copied from an encrypted message
    assert.equal(reveal(hide(text, hide(other, "x"))), text);
    assert(hide(text, hide(other, "")).startsWith(DEFAULT_COVER));
    const hidden = hide(text, "x" + "🔒".repeat(150));
    assert.equal(reveal(hidden), text);
    assert(hidden.startsWith("x" + "🔒".repeat(99)) && !hidden.startsWith("x" + "🔒".repeat(100)));
});

test("every byte has its own character", () => {
    const text = toBase64(new Uint8Array([...MAGIC, ...Array.from({ length: 256 }, (_, i) => i)]));
    assert.equal(reveal(hide(text, "x")), text);
});

test("what doesn't fit stays base64", () => {
    for (let length = 0; length < 1490; length += 7) {
        const text = create(length);
        const sent = hide(text, DEFAULT_COVER);
        assert(sent.length <= 2000);
        assert.equal(reveal(sent), text);
        if (length < 950) assert.notEqual(sent, text);
    }
    const { handshake, texts } = createVectors();
    assert.equal(hide(handshake.init, DEFAULT_COVER), handshake.init);
    assert.notEqual(hide(handshake.confirm, DEFAULT_COVER), handshake.confirm);
    assert.deepEqual(parse(hide(handshake.confirm, "x")), parse(handshake.confirm));
    assert(isHidden(handshake.confirm));
    // Others would see the cover, so the user has to see it too
    assert(!isHidden(hide(handshake.confirm, "x")));
    assert.notEqual(hide(texts[0].message, DEFAULT_COVER), texts[0].message);
});

test("other messages stay as they are", () => {
    for (const content of ["", "Hi ❤️", "Encrypted message", hide(create(20), "x") + "!", hide(create(20), "x").slice(0, 5)]) {
        assert.equal(reveal(content), content);
    }
});
