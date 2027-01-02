/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/short.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { concat, MAGIC, toBase64 } from "./bytes";
import { hide, hideWithMagic, isBare, reveal } from "./carrier";
import { createRandom, createVectors } from "./createVectors";
import { createDevicesMessage, Entry, EntryKind, MAX_ENTRIES } from "./devices";
import { createGroupKey, createHistory, createJoin, createPair, MAX_HISTORY, MAX_MEMBERS, shareGroupKey } from "./group";
import { createInit, NO_KEY_ID } from "./handshake";
import { createRequest, encryptText, header, isEncryptedText, isHidden, MAX_TEXT_BYTES, MessageKey, parse, toText, Type, Wanted } from "./messages";
import { expand, shorten } from "./short";

/** This version only hides it */
const ROLES = 0x27;
const random = createRandom("short");
const [USER, PARTNER, CHANNEL] = ["100000000000000001", "100000000000000002", "500"];
const key: MessageKey = { epoch: 7, keyId: "0123456789abcdef", secret: random(32) };

/** At least one of each type, and the shortest and longest ones */
const createMessages = () => {
    const { handshake, rotation, texts, group, join, pairWithProof, request, devices, groupTransfer } = createVectors();
    const messages = [
        ...[handshake, rotation].flatMap(({ init, reply, confirm }) => [init, reply, confirm]), ...texts.map(({ message }) => message), group.message, group.shareByBob,
        join.message, join.reply, join.confirm, join.groupKey.message, join.groupHistory, pairWithProof.message, request, devices, groupTransfer.devicesForPair
    ];
    for (let length = 0; length <= MAX_TEXT_BYTES; length += length < 10 ? 1 : 359) messages.push(encryptText("x".repeat(length), 0, key, { channelId: CHANNEL, senderId: USER }, random));
    const { init } = createInit({ channelId: CHANNEL, userId: USER, partnerId: "0" }, undefined, random);
    for (let count = 0; count < MAX_MEMBERS; count++) {
        const memberIds = Array.from({ length: count }, (_, i) => String(BigInt(PARTNER) + BigInt(i)));
        const dmKeys = Object.fromEntries(memberIds.map(id => [id, key]));
        const { session, text } = createGroupKey({ channelId: CHANNEL, userId: USER, memberIds, allowedIds: memberIds, dmKeys }, random);
        messages.push(text, shareGroupKey(CHANNEL, USER, session, {}), shareGroupKey(CHANNEL, USER, session, dmKeys), toText(createJoin(CHANNEL, USER, key.keyId, init, dmKeys)));
    }
    for (let count = 1; count <= MAX_HISTORY; count++) messages.push(createHistory(CHANNEL, USER, PARTNER, key, Array.from({ length: count }, () => ({ ...key, until: 1 })), random));
    const entry: Entry = { ...key, kind: EntryKind.ReadOnly, isVerified: false, previous: NO_KEY_ID, until: 1 };
    for (let count = 0; count <= MAX_ENTRIES; count++) messages.push(createDevicesMessage(random(32), USER, CHANNEL, Array(count).fill(entry), random));
    for (const wanted of Object.values(Wanted)) {
        const text = createRequest(wanted, random(8));
        messages.push(text, createPair(USER, PARTNER, parse(text)!.bytes));
    }
    messages.push(toText(concat(header(ROLES), random(1241))));
    return messages;
};

/** They don't have much that can be checked */
const isMarked = (text: string) => [Type.Request, Type.GroupHistory, ROLES, Type.Devices].some(type => type === parse(text)!.type);

test("the short form of every message is the same message", () => {
    const messages = createMessages();
    assert.deepEqual(new Set(messages.map(text => parse(text)!.type)), new Set([...Object.values(Type), ROLES]));
    for (const text of messages) {
        const short = shorten(text);
        assert.equal(short, `.${text.slice(8).replace(/=+$/, "")}${isMarked(text) ? "==" : ""}`);
        assert.equal(shorten(short), short);
        assert.equal(expand(short), text);
        assert.equal(expand(text), text);
        assert.equal(reveal(short), text);
        assert.deepEqual(parse(short), parse(text));
        assert.equal(isHidden(short), isHidden(text));
        assert.equal(isEncryptedText(short), isEncryptedText(text));
        for (const content of [text, short]) assert(isBare(content));
        const hidden = (isEncryptedText(text) ? hide : hideWithMagic)(text, "👋", "dense");
        if (!hidden) continue;
        assert(!isBare(hidden));
        assert.equal(shorten(hidden), hidden);
    }
});

test("versions that don't know a type would show it, so that one isn't short", () => {
    for (const type of [0x02, 0x14, 0x20, 0x21, 0x27, 0x28, 0x40]) {
        const text = toBase64(concat(MAGIC, new Uint8Array([type]), random(type === ROLES ? 1240 : 100)));
        assert.equal(shorten(text), text);
        assert(parse(text));
        assert.equal(expand(`.${text.slice(8)}`.replace(/=+$/, "")), `.${text.slice(8)}`.replace(/=+$/, ""));
    }
    const word = `PrivDMv2AQAA${"a".repeat(60)}`;
    assert(parse(word));
    assert.equal(shorten(word), word);
    // Nor one that others couldn't tell from a text
    const text = encryptText("x", 0, { ...key, epoch: 65536 }, { channelId: CHANNEL, senderId: USER }, random);
    assert.equal(shorten(text), text);
});

const assertNormal = (content: string) => {
    assert.equal(expand(content), content, content);
    assert.equal(parse(content), undefined, content);
    assert(!isHidden(content) && !isEncryptedText(content), content);
};

test("what people write is never taken for a message", () => {
    const texts = [
        "", ".", "..", "...", ".hidden", ".gitignore", ".config/Vencord/settings", "./run", "../../etc/passwd", ".com", ".5", ".+1", "./.", ".=", ".==", ".help", ".play never gonna give you up",
        ".AQAA", ".EA", ".EwE", ".EwThatIsSoLong", ".EwFinallyWeMadeIt", ".EwEwEwEwEwEwEw", ".IgnoreThis", `.MAVEN/repository/com/example/project${"s/src".repeat(16)}`.slice(0, 41), `.${"M".repeat(40)}`, ".Jesus", ".JavaScript", ".https://example.com/AQAAAAEBI0VniavN72UOsvF2t4fmCRfWS9BdAHSbQ0cRWOtpC",
        "PrivDMv2", ".PrivDMv2", ".PrivDMv2AQAAAAEBI0VniavN72UOsvF2t4fmCRfWS9BdAHSbQ0cRWOtpC+vNkxg7TD4KyhU9ToVNRQI", "a".repeat(2000)
    ];
    for (const letter of "AEIMQgw0/+x") for (let length = 1; length < 2000; length++) assertNormal(`.${letter.repeat(length)}`);
    for (const start of ["AQ", "AQA", "EA", "EQ", "Eg", "Ew", "EwE", "Ig", "Iw", "IwAAAAE", "JA", "JQ", "Jg", "MA"]) for (let length = 1; length < 2000; length++) {
        for (const filling of ["A", "a", "Wow", "no/"]) assertNormal(`.${(start + filling.repeat(length)).slice(0, length)}`);
    }
    texts.forEach(assertNormal);
});

test("words never have the format of a message, whatever their length and first letters are", () => {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    const words = (length: number) => Array.from(random(length), byte => letters[byte % 52]).join("");
    const shapes = new Map(createMessages().map(text => {
        const [, body] = /^\.([^=]+)/.exec(shorten(text))!;
        return [`${body.length} ${/^[A-Za-z]*/.exec(body)![0].slice(0, 12)}`, body];
    }));
    for (const body of shapes.values()) {
        const start = /^[A-Za-z]*/.exec(body)![0].slice(0, 12);
        for (let length = 0; length <= start.length; length++) {
            const assertWord = (rest: string) => assertNormal(`.${(start.slice(0, length) + rest).slice(0, body.length)}`);
            for (let i = 0; i < 5; i++) assertWord(words(body.length));
            for (const letter of length % 4 ? "AMQgw" : letters) assertWord(letter.repeat(body.length));
        }
        // As similar as it gets: only the digits and signs are different
        assertNormal(`.${body.replace(/[^A-Za-z]/g, "x")}`);
    }
});

test("random texts are never taken for a message", () => {
    const number = (max: number) => (random(2)[0] * 256 + random(2)[1]) % max;
    for (let i = 0; i < 20_000; i++) {
        // Also what only differs in the type from a real one
        const bytes = random(1 + (i % 5 ? number(80) : number(1480)));
        if (i % 2) bytes[0] = [...Object.values(Type), ROLES][number(12)];
        const content = `.${toBase64(bytes).replace(/=+$/, "")}`;
        assertNormal(content);
    }
});

test("nothing that differs from a short message counts", () => {
    for (const text of createMessages()) {
        const short = shorten(text);
        for (const content of [
            short.slice(1), ` ${short}`, `${short} `, `${short}\n`, `.${short}`, `${short}=`, `${short}.`, `${short}A`, `>${short}`, `${short}!`, `${short.slice(0, 40)} ${short.slice(40)}`, `${short.slice(0, 9)}-${short.slice(10)}`, `${short.slice(0, 9)}_${short.slice(10)}`,
            isMarked(text) ? short.slice(0, -2) : `${short}==`, short.slice(0, -1)
        ]) {
            // A text can have any length, so without its end it is one that can't be opened
            if (parse(short)!.type === Type.Text && /^\.AQAA[A-Za-z0-9+/]{60,}$/.test(content)) continue;
            assert.equal(expand(content), content);
            assert(!isHidden(content));
        }
    }
});
