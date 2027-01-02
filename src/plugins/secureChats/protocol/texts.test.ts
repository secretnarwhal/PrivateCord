/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/texts.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { hide, hideInSelectors, hideWithMagic, METHODS } from "./carrier";
import { createVectors } from "./createVectors";
import { describeDetails } from "./details";
import { ReadResult } from "./engine";
import { shorten } from "./short";
import { getLabel } from "./texts";

const opened = { epoch: 4, keyId: "k", time: 0, isOutdated: false, isWrongTime: false, isCopy: false };
const raw = "PrivDMv2AQAAAAEAO6GXC2NaEgJM";
const describe = (changes: Partial<Parameters<typeof describeDetails>[0]> = {}) => describeDetails({
    content: raw, result: { kind: "text", text: "secret", ...opened }, hasPassword: false, files: [], openedFiles: [],
    sender: { name: "Bob", isSelf: false, isVerified: false }, currentKeyId: "k", partner: "Bob", getName: id => `user ${id}`, ...changes
});
const plain = { content: "hello", result: undefined };

test("the label only says more if that matters for trust", () => {
    assert.equal(getLabel(opened), "Encrypted");
    assert.equal(getLabel({ ...opened, sharedBy: "7" } as typeof opened), "Encrypted");
    for (const change of [{ isOutdated: true }, { isWrongTime: true }, { isCopy: true }]) assert.equal(getLabel({ ...opened, ...change }), "Encrypted · See details");
});

test("details say who can read a message and what Discord has", () => {
    assert.equal(describe().title, "Encrypted");
    assert.match(describe().text, /^Only you and Bob can read this/);
    assert.match(describe({ partner: undefined }).text, /let into this secure chat/);
    assert.equal(describe().raw, raw);
    assert.deepEqual(describe().notes, []);

    // Exactly what is in the chat, so the same 8 characters at the start are only there if they were sent
    const text = createVectors().texts[0].message;
    for (const method of METHODS) {
        for (const [content, expected] of [[hide(text, "Encrypted message", method), text.slice(8)], [hideWithMagic(text, "Encrypted message", method), text]]) {
            const hidden = describe({ content });
            assert.equal(hidden.phrase, "Encrypted message");
            assert.equal(hidden.raw, expected);
            assert.match(hidden.rows.at(-1)!.value, /see a phrase/);
            assert.doesNotMatch(JSON.stringify(hidden), /secret/);
        }
    }
    assert.match(text, /^PrivDMv2/);
    assert.equal(describe({ content: hideInSelectors(text, "👋") }).raw, text);
    // Without a result it wasn't read as a message
    assert.equal(describe({ content: "Encrypted message", result: undefined }).raw, "Encrypted message");

    // Messages without a phrase are shown as they are, and nobody sees one there
    for (const content of [text, shorten(text)]) {
        const { raw, rows, phrase } = describe({ content });
        assert.equal(raw, content);
        assert.equal(phrase, undefined);
        assert.match(rows.at(-1)!.value, /random letters/);
    }
});

test("nothing unencrypted is called encrypted", () => {
    const file = { name: "a.privc", size: 1500 };
    assert.equal(describe(plain).title, "Not encrypted");
    assert.equal(describe(plain).raw, "hello");
    assert.equal(describe({ ...plain, content: "" }).title, "Not encrypted");
    assert.equal(describe({ ...plain, content: "", files: [{ ...file, state: "plain" }] }).title, "Not encrypted");
    // Only the name looks encrypted
    assert.equal(describe({ ...plain, content: "", files: [{ ...file, state: "sealed" }] }).title, "Not opened here");
    assert.equal(describe({ ...plain, content: "", files: [{ ...file, state: "opened" }], openedFiles: [opened] }).title, "Encrypted");
    assert.equal(describe({ ...plain, files: [{ ...file, state: "opened" }], openedFiles: [opened] }).title, "Not encrypted");
    assert.match(describe({ files: [{ ...file, state: "plain" }] }).notes[0], /files aren't encrypted/);
    assert.equal(describe({ files: [{ ...file, state: "opened" }] }).files[0].size, "1.5 KB");
});

test("details explain everything that matters for trust", () => {
    const withText = (changes: object) => describe({ result: { kind: "text", text: "", ...opened, ...changes }, sender: { name: "Bob", isSelf: false, isVerified: true } });
    assert.equal(withText({}).rows[0].value, "Bob, verified");
    assert.match(withText({ isOutdated: true }).notes[0], /stole that old key/);
    assert.doesNotMatch(withText({ isOutdated: true }).rows[0].value, /verified/);
    assert.match(withText({ isWrongTime: true }).notes[0], /isn't when Discord says/);
    assert.match(withText({ sharedBy: "7" }).notes[0], /^user 7 shared/);
    assert.match(withText({ sharedBy: "0" }).notes[0], /^Somebody in this group shared/);
    assert.match(withText({ isCopy: true }).notes[0], /already in this chat/);
    for (const kind of ["missing", "invalid", "newer", "hidden"] satisfies ReadResult["kind"][]) {
        assert.notEqual(describe({ result: { kind } }).tone, "good");
        assert.deepEqual(describe({ result: { kind } }).rows, []);
    }
});

test("verified is about the key that was really used, also for messages that only have files", () => {
    const withFiles = (keyIds: string[], changes = {}) => describe({
        content: "", result: undefined, sender: { name: "Bob", isSelf: false, isVerified: true },
        files: keyIds.map(name => ({ name, size: 1, state: "opened" })), openedFiles: keyIds.map(keyId => ({ ...opened, keyId })), ...changes
    }).rows[0].value;
    assert.equal(withFiles(["k"]), "Bob, verified");
    assert.match(withFiles(["old"]), /has an older key/);
    assert.match(withFiles(["k", "old"]), /has an older key/);
    // The text has the current key, but the file doesn't
    assert.match(withFiles(["old"], { content: raw, result: { kind: "text", text: "", ...opened } }), /has an older key/);
    // Groups don't have one key that was verified
    assert.equal(withFiles(["x"], { currentKeyId: undefined, partner: undefined }), "Bob, verified");
});
