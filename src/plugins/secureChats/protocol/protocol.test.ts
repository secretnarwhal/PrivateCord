/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/protocol.test.ts

import assert from "node:assert/strict";
import { createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, decapsulate, diffieHellman, hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { fromBase64, toBase64, toHex } from "./bytes";
import { reveal } from "./carrier";
import { ALICE, BOB, CAROL, createRandom, createVectors, deriveKey, DM, GROUP } from "./createVectors";
import { xwing } from "./crypto";
import { addQrCode, createDevicesMessage, createQrCodes, isPairOf, MAX_ENTRIES, openBackup, openDevicesMessage, readBackupHeader, readQrTransfer, readTransfer } from "./devices";
import { checkProof, createGroup, createGroupKey, createHistory, createJoin, createPair, handleGroupKey, handleGroupShare, hasJoinKey, openGroupKey, openHistory, readGroupKey, readHistory, readJoin, readPair, shareGroupKey } from "./group";
import { acceptReply, createInit, createReply, NO_KEY_ID, readInit } from "./handshake";
import { decryptText, encryptText, isHidden, MAX_LENGTH, MessageKey, parse, readFileHeader, toText } from "./messages";
import { shorten } from "./short";

const directory = dirname(process.argv[1]);
const load = (name: string) => JSON.parse(readFileSync(join(directory, name), "utf8"));
const vectors: ReturnType<typeof createVectors> = load("vectors.json");
const hex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

test("X-Wing matches the vectors of draft-connolly-cfrg-xwing-kem-11", () => {
    const xwingVectors = load("xwingVectors.json");
    assert.equal(xwingVectors.length, 3);
    for (const { seed, eseed, pk, ct, ss } of xwingVectors) {
        const { publicKey } = xwing.keygen(hex(seed));
        assert.equal(toHex(publicKey), pk);
        const { cipherText, sharedSecret } = xwing.encapsulate(publicKey, hex(eseed));
        assert.equal(toHex(cipherText), ct);
        assert.equal(toHex(sharedSecret), ss);
        assert.equal(toHex(xwing.decapsulate(hex(ct), hex(seed))), ss);
    }
});

test("vectors.json is up to date", () => {
    assert.deepEqual(JSON.parse(JSON.stringify(createVectors())), JSON.parse(JSON.stringify(vectors)));
});

test("another implementation, which only follows PROTOCOL.md, gets the same keys", () => {
    const u64 = (value: string) => { const out = Buffer.alloc(8); out.writeBigUInt64BE(BigInt(value)); return out; };
    const label = (name: string) => { const text = Buffer.from("PrivateCord EncryptDMs v2 " + name); return Buffer.concat([Buffer.from([text.length]), text]); };
    const sha = (...parts: Uint8Array[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
    const kdf = (secret: Uint8Array, name: string, context = Buffer.alloc(0), length = 32, salt = Buffer.alloc(32)) =>
        Buffer.from(hkdfSync("sha256", secret, salt, Buffer.concat([label(name), context]), length));
    const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
    const scope = Buffer.concat([Buffer.from([0, 2, 1]), u64(DM), u64(ALICE), u64(BOB)]);

    const decapsulateXWing = (seed: Buffer, ct: Buffer) => {
        const expanded = createHash("shake256", { outputLength: 96 }).update(seed).digest();
        const mlkem = createPrivateKey({ key: Buffer.concat([Buffer.from("3054020100300b0609608648016503040402" + "04428040", "hex"), expanded.subarray(0, 64)]), format: "der", type: "pkcs8" });
        const x25519 = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), expanded.subarray(64)]), format: "der", type: "pkcs8" });
        const pkX = createPublicKey(x25519 as any).export({ format: "der", type: "spki" }).subarray(-32);
        const ctX = ct.subarray(1088);
        const ssX = diffieHellman({ privateKey: x25519, publicKey: createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), ctX]), format: "der", type: "spki" }) });
        const ssM = decapsulate(mlkem, ct.subarray(0, 1088));
        return createHash("sha3-256").update(Buffer.concat([ssM, ssX, ctX, pkX, Buffer.from("5c2e2f2f5e5c", "hex")])).digest();
    };

    let base = Buffer.alloc(32);
    for (const { initiatorSeed, init, reply, confirm, session } of [vectors.handshake, vectors.rotation]) {
        const [initBytes, replyBytes, confirmBytes] = [init, reply, confirm].map(text => Buffer.from(text, "base64"));
        assert.equal(initBytes.length, 1268);
        assert.equal(replyBytes.length, 1304);
        assert.equal(confirmBytes.length, 184);
        if (base.some(Boolean)) {
            const body = initBytes.subarray(0, -32);
            assert.deepEqual(hmac(kdf(base, "rotate"), Buffer.concat([scope, u64(ALICE), body])), initBytes.subarray(-32));
        }
        const core = replyBytes.subarray(0, 1164);
        assert.deepEqual(core.subarray(12, 44), sha(label("init"), initBytes));
        const shared = decapsulateXWing(Buffer.from(initiatorSeed, "hex"), core.subarray(44));
        const transcript = sha(label("transcript"), scope, u64(ALICE), u64(BOB), initBytes, core);
        const root = kdf(shared, "root", transcript, 32, base);
        assert.equal(root.toString("hex"), session.root);
        assert.equal(transcript.subarray(0, 8).toString("hex"), session.keyId);
        assert.equal(kdf(root, "history").toString("hex"), session.history);
        assert.deepEqual(hmac(kdf(root, "confirm responder"), replyBytes.subarray(0, -32)), replyBytes.subarray(-32));
        assert.deepEqual(hmac(kdf(root, "confirm initiator"), confirmBytes.subarray(0, -32)), confirmBytes.subarray(-32));
        assert.deepEqual(hmac(kdf(root, "password responder"), Buffer.from(vectors.passwordKey, "hex")), replyBytes.subarray(1164, 1196));
        assert.deepEqual(confirmBytes.subarray(12, 44), sha(label("reply"), replyBytes));
        const digits = kdf(root, "safety code", undefined, 60);
        assert.equal(Array.from({ length: 12 }, (_, i) => String(digits.readUIntBE(i * 5, 5) % 100_000).padStart(5, "0")).join(" "), session.safetyCode);
        base = root;
    }

    const decrypt = (key: Buffer, sealed: Buffer, aad: Buffer) => {
        const cipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12)).setAAD(aad).setAuthTag(sealed.subarray(-16));
        return Buffer.concat([cipher.update(sealed.subarray(12, -16)), cipher.final()]);
    };
    const history = Buffer.from(vectors.rotation.session.history, "hex");
    for (const { text, time, message, messageId, isEdit } of vectors.texts) {
        const bytes = Buffer.from(message, "base64");
        const head = bytes.subarray(0, 19);
        const aad = Buffer.concat([head, u64(DM), u64(ALICE), u64(isEdit ? messageId : "0")]);
        const plain = decrypt(kdf(history, "message", u64(ALICE)), bytes.subarray(19), aad);
        assert.equal(plain.readUIntBE(1, 6), time);
        assert.equal(plain.subarray(7).toString(), text);
    }

    const symbols = [0x200b, 0x200c, 0x200d, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064];
    const tags = Array.from({ length: 64 }, (_, i) => 0xe0020 + i);
    for (const { phrase, method, message, content } of [...vectors.hidden, ...vectors.hiddenWithMagic]) {
        const alphabet = { dense: symbols, safe: symbols.slice(0, 4), tags }[method];
        const shown = Array.from(content).filter(char => !alphabet.includes(char.codePointAt(0)!)).join("");
        assert.equal(shown, phrase.includes(" ") ? phrase : `${phrase} \u2800`);
        const bits = Array.from(content).map(char => alphabet.indexOf(char.codePointAt(0)!)).filter(value => value >= 0)
            .map(value => value.toString(2).padStart(Math.log2(alphabet.length), "0")).join("");
        const bytes = Buffer.from(bits.match(/[01]{8}/g)!.map(byte => parseInt(byte, 2)));
        const isOld = bytes.subarray(0, 6).toString("hex") === "3eb8af0ccbf6";
        assert.equal(isOld, vectors.hiddenWithMagic.some(it => it.content === content));
        assert.equal(`${isOld ? "" : "PrivDMv2"}${bytes.toString("base64")}`, message);
        assert.equal(Number(bits.slice(bytes.length * 8) || 0), 0);
        assert.equal(content.search(/ [^\w!-~]/), content.indexOf(" "));
        assert.equal(reveal(content), message);
    }
    assert.equal(reveal(vectors.hiddenInSelectors), vectors.texts[0].message);
    for (const { message, content } of vectors.hiddenCases) assert.equal(reveal(content), message);
    for (const content of vectors.notHidden) {
        assert.equal(reveal(content), content);
        assert.equal(parse(content), undefined);
    }
    const file = Buffer.from(vectors.file.file, "base64");
    const plainFile = decrypt(kdf(history, "file", u64(ALICE)), file.subarray(20), Buffer.concat([file.subarray(0, 20), u64(DM), u64(ALICE)]));
    const metaEnd = 8 + plainFile.readUInt16BE(6);
    assert.deepEqual(JSON.parse(plainFile.subarray(8, metaEnd).toString()), { filename: vectors.file.filename, mimeType: vectors.file.mimeType });
    assert.equal(plainFile.subarray(metaEnd).toString(), vectors.file.content);

    const groupBytes = Buffer.from(vectors.group.message, "base64");
    const head = groupBytes.subarray(0, 80);
    // Alice and Bob, the first two of three members, were let in
    assert.equal(head.readUInt32BE(76), 0b011);
    const groupHash = sha(label("group"), Buffer.from([0, 2, 3]), u64(GROUP), u64(ALICE), head);
    assert.equal(groupHash.subarray(0, 8).toString("hex"), vectors.group.keyId);
    const wrap = groupBytes.subarray(81);
    assert.deepEqual(wrap.subarray(0, 8), u64(BOB));
    const wrapKey = kdf(history, "group key", Buffer.concat([groupHash, u64(ALICE), u64(BOB)]));
    const cipher = createDecipheriv("aes-256-gcm", wrapKey, Buffer.alloc(12)).setAuthTag(wrap.subarray(48, 64));
    const key = Buffer.concat([cipher.update(wrap.subarray(16, 48)), cipher.final()]);
    assert.equal(key.toString("hex"), vectors.group.key);
    assert.deepEqual(kdf(key, "group commitment"), head.subarray(19, 51));
    assert.equal(kdf(key, "history", groupHash).toString("hex"), vectors.group.history);

    // JOIN: type, wanted key, one tag, INIT
    const { join, pairWithProof, groupTransfer } = vectors;
    const wish = Buffer.from(join.message, "base64");
    const joinInit = wish.subarray(24);
    assert.equal(joinInit.length, 1268);
    assert.equal(wish.subarray(7, 15).toString("hex"), vectors.group.keyId);
    const initHash = sha(label("init"), joinInit);
    const tagKey = kdf(Buffer.from(vectors.group.bobAndCarolKey.history, "hex"), "join", Buffer.concat([u64(GROUP), u64(CAROL), u64(BOB)]));
    assert.deepEqual(hmac(tagKey, initHash).subarray(0, 8), wish.subarray(16, 24));
    // PAIR: type, partner, no proof, REPLY
    const reply = Buffer.from(join.reply, "base64");
    assert.deepEqual(reply.subarray(7, 47), Buffer.concat([u64(CAROL), Buffer.alloc(32)]));
    const core = reply.subarray(47, 47 + 1164);
    assert.deepEqual(core.subarray(12, 44), initHash);
    const pairScope = Buffer.concat([Buffer.from([0, 2, 1]), u64(GROUP), u64(BOB), u64(CAROL)]);
    const pairRoot = kdf(decapsulateXWing(Buffer.from(join.seed, "hex"), core.subarray(44)), "root", sha(label("transcript"), pairScope, u64(CAROL), u64(BOB), joinInit, core), 32, Buffer.alloc(32));
    assert.equal(pairRoot.toString("hex"), join.session.root);
    // The proof with the group key
    const withProof = Buffer.from(pairWithProof.message, "base64");
    const proofKey = kdf(Buffer.from(join.groupKey.history, "hex"), "pair proof", Buffer.concat([u64(ALICE), u64(CAROL)]));
    assert.deepEqual(hmac(proofKey, Buffer.concat([Buffer.from(pairWithProof.proofKeyId, "hex"), withProof.subarray(47)])), withProof.subarray(15, 47));
    // The older key
    const shared = Buffer.from(join.groupHistory, "base64");
    const historyKey = kdf(kdf(pairRoot, "history"), "group history", Buffer.concat([u64(GROUP), u64(BOB), u64(CAROL)]));
    const older = decrypt(historyKey, shared.subarray(23), shared.subarray(0, 23));
    assert.deepEqual(older.subarray(0, 5), Buffer.from([1, 0, 0, 0, 1]));
    assert.equal(older.subarray(5, 13).toString("hex") + older.subarray(19).toString("hex"), vectors.group.keyId + vectors.group.history);
    // The keys of a pair for a linked device
    const devices = Buffer.from(groupTransfer.devicesForPair, "base64");
    const devicesKey = kdf(Buffer.from(vectors.linkKeyOfAlice, "hex"), "devices", Buffer.concat([u64(BOB), u64(GROUP), u64(CAROL)]));
    assert.equal(decrypt(devicesKey, devices.subarray(7), devices.subarray(0, 7)).subarray(-32).toString("hex"), join.session.root);
});

test("texts are bound to the person, chat, key and edited message", () => {
    const key: MessageKey = { epoch: 1, keyId: "0123456789abcdef", secret: createRandom("key")(32) };
    const place = { channelId: DM, senderId: ALICE };
    const random = createRandom("texts");
    const { bytes } = parse(encryptText("Hi 👋", 5, key, place, random))!;
    assert.deepEqual(decryptText(bytes, key, place, "9"), { time: 5, text: "Hi 👋" });
    assert.throws(() => decryptText(bytes, key, { ...place, senderId: BOB }, "9"));
    assert.throws(() => decryptText(bytes, key, { ...place, channelId: GROUP }, "9"));
    const edit = parse(encryptText("Edited", 5, key, place, random, "9"))!.bytes;
    assert.equal(decryptText(edit, key, place, "9").text, "Edited");
    assert.throws(() => decryptText(edit, key, place, "10"));
    assert.throws(() => encryptText("a".repeat(1500), 5, key, place, random));
});

test("the short forms are the ones of the vectors", () => {
    for (const { message, content } of vectors.short) {
        assert.equal(content[0], ".");
        assert.equal(content.slice(1).replace(/=+$/, ""), message.slice(8).replace(/=+$/, ""));
        assert.equal(shorten(message), content);
        assert.deepEqual(parse(content), parse(message));
    }
    for (const content of vectors.notShort) assert.equal(parse(content), undefined, content);
});

test("the old and the new format can't be mixed up", () => {
    const old = toBase64(createRandom("old")(60));
    assert.equal(parse(old), undefined);
    assert.equal(isHidden(old), false);
    assert.equal(readFileHeader(hex("5643454e43010000".padEnd(60, "0"))), undefined);
    // The phone plugin 1.3.0 marks texts that fit this as "not decrypted"
    const ENCRYPTED = /^(?:[\w+/-]{4}){9,}(?:[\w+/-]{4}|[\w+/-]{3}=|[\w+/-]{2}==)$/;
    assert.match(vectors.texts[0].message, ENCRYPTED);
    assert.match(vectors.handshake.init, ENCRYPTED);
    // EncryptDMs doesn't try its passwords with the short ones, here and in all versions of the desktop plugin
    for (const { content } of vectors.short) for (const pattern of [ENCRYPTED, /^[\w+/=-]{36,}$/, /^[A-Za-z0-9+/]+=*$/]) assert.doesNotMatch(content, pattern);
});

const groupSetup = () => {
    const random = createRandom("group");
    const key = (name: string): MessageKey => ({ epoch: 1, keyId: toHex(createRandom(name)(8)), secret: createRandom(name)(32) });
    return { random, aliceBob: key("ab"), bobCarol: key("bc") };
};
const readGroup = (text: string, senderId: string) => {
    const { bytes, type } = parse(text)!;
    return readGroupKey(bytes, type, GROUP, senderId);
};
const current = (key: MessageKey) => ({ key, isCurrent: true });
const MEMBERS = [ALICE, BOB, CAROL];

test("group keys reach members through the keys with them, and others through a share", () => {
    const { random, aliceBob, bobCarol } = groupSetup();
    const { session, text } = createGroupKey({ channelId: GROUP, userId: ALICE, memberIds: [CAROL, BOB], allowedIds: [BOB, CAROL], dmKeys: { [BOB]: aliceBob } }, random);
    const message = readGroup(text, ALICE);
    const bob = openGroupKey(message, BOB, (partner, keyId) => partner === ALICE && keyId === aliceBob.keyId ? current(aliceBob) : undefined)!.session;
    assert.deepEqual(bob, session);
    assert.deepEqual(bob.allowedIds, MEMBERS);
    assert.equal(openGroupKey(message, CAROL, () => current(bobCarol)), undefined);

    const context = { userId: CAROL, time: 1, now: 1, start: [session.keyId] };
    const before = handleGroupKey(createGroup(), message, undefined, context);
    assert.equal(before.current, undefined);
    assert.equal(before.next!.keyId, session.keyId);
    const share = readGroup(shareGroupKey(GROUP, BOB, bob, { [CAROL]: bobCarol }), BOB);
    const opened = openGroupKey(share, CAROL, partner => partner === BOB ? current(bobCarol) : undefined)!;
    assert.deepEqual(opened.session.secret, session.secret);
    assert.equal(handleGroupShare(before, share, opened, context).current, opened.session);
    // Bob could have made this himself, and Discord could show it as sent by Alice
    assert.equal(openGroupKey(message, ALICE, () => current(aliceBob)), undefined);
});

test("group keys can't be moved, changed, replaced or sent by others", () => {
    const { random, aliceBob, bobCarol } = groupSetup();
    const { text, session } = createGroupKey({ channelId: GROUP, userId: ALICE, memberIds: [BOB, CAROL], allowedIds: [BOB], dmKeys: { [BOB]: aliceBob } }, random);
    const { bytes, type } = parse(text)!;
    const open = (message: ReturnType<typeof readGroupKey>) => openGroupKey(message, BOB, (partner, keyId) => partner === ALICE && keyId === aliceBob.keyId ? current(aliceBob) : undefined);
    assert.deepEqual(open(readGroupKey(bytes, type, GROUP, ALICE))!.session, session);
    assert.equal(open(readGroupKey(bytes, type, DM, ALICE)), undefined);
    // She is in the group, but wasn't let in
    assert.throws(() => readGroupKey(bytes, type, GROUP, CAROL), /Not let in/);
    for (let i = 7; i < bytes.length; i++) {
        const changed = bytes.slice();
        changed[i] ^= 1;
        let opened;
        try { opened = open(readGroupKey(changed, type, GROUP, ALICE)); } catch { }
        assert.equal(opened, undefined, `Byte ${i}`);
    }
    // Bob makes a copy for somebody who wasn't let in, and Discord shows it as sent by Alice
    const forged = new Uint8Array(bytes);
    forged.set(hex("0429d069189e0003"), bytes.length - 64);
    assert.throws(() => readGroupKey(forged, type, GROUP, ALICE), /Invalid copy/);
    const fake = shareGroupKey(GROUP, BOB, { ...session, allowedIds: MEMBERS, key: random(32) }, { [CAROL]: bobCarol });
    assert.throws(() => readGroup(fake, BOB), /Invalid copy/);
    const all = createGroupKey({ channelId: GROUP, userId: ALICE, memberIds: [BOB, CAROL], allowedIds: [BOB, CAROL], dmKeys: {} }, random).session;
    const wrongKey = shareGroupKey(GROUP, BOB, { ...all, key: random(32) }, { [CAROL]: bobCarol });
    assert.equal(openGroupKey(readGroup(wrongKey, BOB), CAROL, () => current(bobCarol)), undefined);
});

test("everybody uses the newest group key of somebody who was let in, and only sends if it is safe", () => {
    const { random, aliceBob } = groupSetup();
    const create = (creator: string, other: string, replaces?: { epoch: number; keyId: string; }, allowedIds = [other]) => {
        const { text, session } = createGroupKey({ channelId: GROUP, userId: creator, memberIds: MEMBERS.filter(id => id !== creator), allowedIds, dmKeys: { [other]: aliceBob }, replaces }, random);
        const message = readGroup(text, creator);
        return { session, message, open: (isCurrent: boolean) => openGroupKey(message, other, () => ({ key: aliceBob, isCurrent })) };
    };
    const a = create(ALICE, BOB);
    const context = { userId: BOB, time: 1, now: 1, start: [a.session.keyId] };
    const first = handleGroupKey(createGroup(), a.message, a.open(true), context);
    assert.equal(first.current!.creatorId, ALICE);
    // Without knowing that this is the only chat, the user has to choose it
    const unclear = handleGroupKey(createGroup(), a.message, a.open(true), { ...context, start: [] });
    assert.deepEqual([unclear.current, unclear.next, unclear.isUnclear, unclear.others[0].makerId], [undefined, undefined, true, ALICE]);

    // Both replaced the first key, and the one that is later in the chat counts
    const [b, c] = [create(ALICE, BOB, a.session), create(ALICE, BOB, a.session)];
    const state = [b, c].reduce((group, { message, open }) => handleGroupKey(group, message, open(true), context), first);
    assert.equal(state.current!.keyId, c.session.keyId);
    // Repeating an old one doesn't bring it back
    assert.equal(handleGroupKey(state, a.message, a.open(true), context), state);
    assert.equal(handleGroupKey(state, b.message, b.open(true), context), state);
    // A start by somebody who didn't know that there was one already
    const other = create(ALICE, BOB);
    assert.equal(handleGroupKey(state, other.message, other.open(true), context).current, state.current);
    // Somebody with an old key could have made it, so nothing can be sent
    const old = create(ALICE, BOB, state.current);
    const waiting = handleGroupKey(state, old.message, old.open(false), context);
    assert.equal(waiting.next!.keyId, old.session.keyId);
    assert(waiting.keys.some(({ keyId }) => keyId === old.session.keyId));
    // Carol wasn't let in
    const foreign = create(CAROL, BOB, state.current, [ALICE, BOB]);
    assert.equal(handleGroupKey(state, foreign.message, foreign.open(true), context).current, state.current);
    // The number can't be used up
    const high = create(ALICE, BOB, { ...a.session, epoch: 2 ** 31 });
    assert.equal(high.message.epoch, 2 ** 31);
    assert.equal(handleGroupKey(state, high.message, high.open(true), context).current, state.current);
});

test("the biggest messages of a group fit in one message", () => {
    const { random, aliceBob } = groupSetup();
    const members = Array.from({ length: 19 }, (_, i) => String(BigInt(CAROL) + BigInt(i)));
    const keys = Object.fromEntries(members.map(member => [member, aliceBob]));
    const { text, session } = createGroupKey({ channelId: GROUP, userId: ALICE, memberIds: members, allowedIds: members, dmKeys: keys }, random);
    assert.equal(session.allowedIds.length, 20);
    const init = createInit({ channelId: GROUP, userId: ALICE, partnerId: "0" }, undefined, random);
    const reply = createReply({ channelId: GROUP, userId: BOB, partnerId: ALICE }, undefined, readInit(init.init), random);
    const old = Array.from({ length: 60 }, (_, i) => ({ epoch: i + 1, keyId: toHex(random(8)), secret: random(32), until: 1 }));
    for (const message of [
        text,
        shareGroupKey(GROUP, ALICE, session, keys),
        toText(createJoin(GROUP, ALICE, session.keyId, init.init, keys)),
        createPair(ALICE, BOB, init.init, session),
        createPair(BOB, ALICE, reply.bytes, session),
        createHistory(GROUP, ALICE, BOB, aliceBob, old, random)
    ]) assert(message.length <= MAX_LENGTH, String(message.length));
});

test("the vectors of groups can be opened", () => {
    const { join, group, pairWithProof, groupTransfer } = vectors;
    const bytesOf = (text: string) => parse(text)!.bytes;
    const wish = readJoin(bytesOf(join.message));
    const bobCarol = { epoch: 1, keyId: group.bobAndCarolKey.keyId, secret: hex(group.bobAndCarolKey.history) };
    assert(hasJoinKey(wish, GROUP, CAROL, BOB, [bobCarol]));
    assert(!hasJoinKey(wish, GROUP, CAROL, ALICE, [bobCarol]));
    const reply = readPair(bytesOf(join.reply), BOB);
    const session = acceptReply({ channelId: GROUP, userId: CAROL, partnerId: BOB, isPair: true }, undefined, { init: wish.init, base: NO_KEY_ID, previous: NO_KEY_ID, seed: hex(join.seed) }, reply.bytes)!;
    assert.equal(toHex(session.root), join.session.root);
    const opened = openGroupKey(readGroup(join.groupKey.message, BOB), CAROL, () => current(session))!.session;
    assert.equal(toHex(opened.secret), join.groupKey.history);
    const history = openHistory(readHistory(bytesOf(join.groupHistory)), GROUP, BOB, session);
    assert.deepEqual(history.map(({ keyId, secret, sharedBy }) => [keyId, toHex(secret), sharedBy]), [[group.keyId, group.history, BOB]]);

    const pair = readPair(bytesOf(pairWithProof.message), ALICE);
    const reader = { ...createGroup(), proofKeys: [opened.keyId], keys: [{ ...opened, until: 0 }] };
    assert.equal(checkProof(reader, pair.proof!, ALICE, CAROL, pair.bytes), pairWithProof.proofKeyId);
    assert.equal(checkProof(reader, pair.proof!, BOB, CAROL, pair.bytes), undefined);
    assert.equal(checkProof({ ...reader, proofKeys: [] }, pair.proof!, ALICE, CAROL, pair.bytes), undefined);

    const transfer = readTransfer(hex(groupTransfer.bytes));
    assert.deepEqual(transfer.chats.map(chat => isPairOf(transfer, chat)), [false, true]);
    const linkKey = hex(vectors.linkKeyOfAlice);
    const devices = bytesOf(groupTransfer.devicesForPair);
    assert.deepEqual(openDevicesMessage(devices, linkKey, BOB, GROUP, CAROL), transfer.chats[1].entries);
    assert.throws(() => openDevicesMessage(devices, linkKey, BOB, GROUP));
});

test("devices, QR codes and backups", () => {
    const linkKey = hex(vectors.linkKeyOfAlice);
    const transfer = readTransfer(hex(vectors.transfer.bytes));
    const { entries } = transfer.chats[0];
    assert.deepEqual(openDevicesMessage(parse(vectors.devices)!.bytes, linkKey, ALICE, DM), entries);
    assert.throws(() => openDevicesMessage(parse(vectors.devices)!.bytes, linkKey, ALICE, GROUP));
    const message = createDevicesMessage(linkKey, ALICE, DM, Array.from({ length: MAX_ENTRIES }, () => entries[0]), createRandom("devices"));
    assert(message.length <= MAX_LENGTH);

    const bytes = hex(vectors.transfer.bytes);
    assert.deepEqual(readQrTransfer(bytes, ALICE, transfer.time + 1000), transfer);
    assert.throws(() => readQrTransfer(bytes, BOB, transfer.time));
    assert.throws(() => readQrTransfer(bytes, ALICE, transfer.time + 11 * 60 * 1000));

    const big = createRandom("big")(5000);
    const codes = createQrCodes(big).reverse();
    assert(codes.length === 8 && codes.every(({ length }) => length < 1000));
    let progress: Parameters<typeof addQrCode>[0];
    let result: Uint8Array | undefined;
    for (const code of [codes[0], ...codes]) ({ progress, transfer: result } = addQrCode(progress, code));
    assert.deepEqual(result, new Uint8Array(big));

    const backup = fromBase64(vectors.backup.file);
    const { salt, iterations } = readBackupHeader(backup);
    const opened = openBackup(backup, deriveKey(vectors.backup.password, salt, iterations));
    assert.deepEqual(opened, { ...transfer, linkKey: undefined });
    assert.throws(() => openBackup(backup, deriveKey("wrong", salt, iterations)));
});
