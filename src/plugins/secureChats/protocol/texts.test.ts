/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/texts.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { getLabel } from "./texts";

test("the label only says more if that matters for trust", () => {
    const normal = { epoch: 4, time: 0, isOutdated: false, isWrongTime: false };
    const label = (changes: object) => getLabel({ ...normal, ...changes }, id => `user ${id}`);
    assert.equal(label({}), "Encrypted");
    assert.match(label({ isOutdated: true }), /^Encrypted · Old key/);
    assert.match(label({ isWrongTime: true }), /^Encrypted · Written on /);
    assert.equal(label({ sharedBy: "7" }), "Encrypted · Shared by user 7");
    assert.equal(label({ sharedBy: "0" }), "Encrypted · Shared by somebody in this group");
    assert.equal(label({ isCopy: true }), "Encrypted · Copy of an earlier message");
});
