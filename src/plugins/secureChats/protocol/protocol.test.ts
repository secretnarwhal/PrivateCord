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
import { ALICE, BOB, BOB_CAROL_DM, CAROL, createRandom, createVectors, deriveKey, DM, GROUP } from "./createVectors";
import { xwing } from "./crypto";
import { addQrCode, createDevicesMessage, createQrCodes, MAX_ENTRIES, openBackup, openDevicesMessage, readBackupHeader, readQrTransfer, readTransfer } from "./devices";
import { createGroupKey, getGroupSendKey, handleGroupKey, openGroupKey, readGroupKey, shareGroupKey } from "./group";
import { decryptText, encryptText, isHidden, MAX_LENGTH, MessageKey, parse, readFileHeader } from "./messages";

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
    const file = Buffer.from(vectors.file.file, "base64");
    const plainFile = decrypt(kdf(history, "file", u64(ALICE)), file.subarray(20), Buffer.concat([file.subarray(0, 20), u64(DM), u64(ALICE)]));
    const metaEnd = 8 + plainFile.readUInt16BE(6);
    assert.deepEqual(JSON.parse(plainFile.subarray(8, metaEnd).toString()), { filename: vectors.file.filename, mimeType: vectors.file.mimeType });
    assert.equal(plainFile.subarray(metaEnd).toString(), vectors.file.content);

    const groupBytes = Buffer.from(vectors.group.message, "base64");
    const head = groupBytes.subarray(0, 68);
    const groupHash = sha(label("group"), Buffer.from([0, 2, 2]), u64(GROUP), u64(ALICE), head);
    assert.equal(groupHash.subarray(0, 8).toString("hex"), vectors.group.keyId);
    const wrap = groupBytes.subarray(69);
    assert.deepEqual(wrap.subarray(0, 8), u64(BOB));
    const wrapKey = kdf(history, "group key", Buffer.concat([groupHash, u64(ALICE), u64(BOB)]));
    const cipher = createDecipheriv("aes-256-gcm", wrapKey, Buffer.alloc(12)).setAuthTag(wrap.subarray(48, 64));
    const key = Buffer.concat([cipher.update(wrap.subarray(16, 48)), cipher.final()]);
    assert.equal(key.toString("hex"), vectors.group.key);
    assert.deepEqual(kdf(key, "group commitment"), head.subarray(11, 43));
    assert.equal(kdf(key, "history", groupHash).toString("hex"), vectors.group.history);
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

test("the old and the new format can't be mixed up", () => {
    const old = toBase64(createRandom("old")(60));
    assert.equal(parse(old), undefined);
    assert.equal(isHidden(old), false);
    assert.equal(readFileHeader(hex("5643454e43010000".padEnd(60, "0"))), undefined);
    // The phone plugin 1.3.0 marks texts that fit this as "not decrypted"
    const ENCRYPTED = /^(?:[\w+/-]{4}){9,}(?:[\w+/-]{4}|[\w+/-]{3}=|[\w+/-]{2}==)$/;
    assert.match(vectors.texts[0].message, ENCRYPTED);
    assert.match(vectors.handshake.init, ENCRYPTED);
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

test("group keys reach members through 1:1 keys, and others through a share", () => {
    const { random, aliceBob, bobCarol } = groupSetup();
    const { session, text } = createGroupKey(GROUP, ALICE, [CAROL, BOB], { [BOB]: aliceBob }, undefined, random);
    const message = readGroup(text, ALICE);
    const bob = openGroupKey(message, BOB, (partner, keyId) => partner === ALICE && keyId === aliceBob.keyId ? current(aliceBob) : undefined)!;
    assert.deepEqual(bob, session);
    assert.deepEqual(bob.readerIds, [ALICE, BOB]);
    assert.equal(openGroupKey(message, CAROL, () => current(bobCarol)), undefined);

    const members = [ALICE, BOB, CAROL];
    const before = handleGroupKey(undefined, message, undefined, false, members);
    assert.equal(getGroupSendKey(before, members), undefined);
    const share = readGroup(shareGroupKey(GROUP, BOB, bob, { [CAROL]: bobCarol }), BOB);
    const carol = openGroupKey(share, CAROL, partner => partner === BOB ? current(bobCarol) : undefined)!;
    assert.deepEqual(carol.secret, session.secret);
    assert.equal(getGroupSendKey(handleGroupKey(before, share, carol, true, members), members), carol);
    // Another device of Alice uses the copy that is for Bob
    assert.deepEqual(openGroupKey(message, ALICE, partner => partner === BOB ? current(aliceBob) : undefined)!.secret, session.secret);
});

test("group keys can't be moved, changed, replaced or sent by others", () => {
    const { random, aliceBob, bobCarol } = groupSetup();
    const { text, session } = createGroupKey(GROUP, ALICE, [BOB, CAROL], { [BOB]: aliceBob }, undefined, random);
    const { bytes, type } = parse(text)!;
    const open = (message: ReturnType<typeof readGroupKey>) => openGroupKey(message, BOB, (partner, keyId) => partner === ALICE && keyId === aliceBob.keyId ? current(aliceBob) : undefined);
    assert.deepEqual(open(readGroupKey(bytes, type, GROUP, ALICE)), session);
    assert.equal(open(readGroupKey(bytes, type, DM, ALICE)), undefined);
    assert.equal(openGroupKey(readGroupKey(bytes, type, GROUP, CAROL), BOB, () => current(aliceBob)), undefined);
    assert.throws(() => readGroupKey(bytes, type, GROUP, BOB_CAROL_DM));
    for (let i = 7; i < bytes.length; i++) {
        const changed = bytes.slice();
        changed[i] ^= 1;
        let opened;
        try { opened = open(readGroupKey(changed, type, GROUP, ALICE)); } catch { }
        assert.equal(opened, undefined, `Byte ${i}`);
    }
    // Bob was in the group. He makes a copy for himself, and Discord shows it as sent by Alice
    const outsider = createGroupKey(GROUP, ALICE, [BOB, CAROL], { [BOB]: aliceBob }, undefined, random);
    const forged = parse(outsider.text)!.bytes.slice();
    const withoutBob = new Uint8Array([...forged.slice(0, 43), 2, ...forged.slice(44, 52), ...forged.slice(60)]);
    assert.throws(() => readGroupKey(withoutBob, type, GROUP, ALICE), /Invalid copy/);
    const fake = shareGroupKey(GROUP, BOB, { ...session, key: random(32) }, { [CAROL]: bobCarol });
    assert.equal(openGroupKey(readGroup(fake, BOB), CAROL, () => current(bobCarol)), undefined);
});

test("everybody uses the newest group key, and only sends if it is safe", () => {
    const { random, aliceBob } = groupSetup();
    const members = [ALICE, BOB];
    const create = (creator: string, other: string, state?: Parameters<typeof createGroupKey>[4]) => {
        const { text } = createGroupKey(GROUP, creator, [other], { [other]: aliceBob }, state, random);
        const message = readGroup(text, creator);
        return { message, open: (isCurrent: boolean) => openGroupKey(message, other, () => ({ key: aliceBob, isCurrent })) };
    };
    const a = create(ALICE, BOB);
    const b = create(BOB, ALICE);
    const state = handleGroupKey(handleGroupKey(undefined, a.message, a.open(true), false, members), b.message, b.open(true), false, members)!;
    assert.equal(getGroupSendKey(state, members)!.creatorId, BOB);
    // Repeating an old one doesn't bring it back
    assert.equal(handleGroupKey(state, a.message, a.open(true), false, members), state);
    assert.equal(getGroupSendKey(state, [...members, CAROL]), undefined);
    assert.equal(getGroupSendKey(state, [ALICE]), undefined);
    // Somebody with an old 1:1 key could have made it
    assert.equal(getGroupSendKey(handleGroupKey(undefined, a.message, a.open(false), false, members), members), undefined);
    assert.equal(handleGroupKey(state, a.message, a.open(true), false, [BOB]), state);
    // Somebody who wasn't in the group at that time
    const skipped = handleGroupKey(undefined, a.message, a.open(true), false, [BOB])!;
    assert.equal(getGroupSendKey(handleGroupKey(skipped, a.message, a.open(true), false, members), members), undefined);
    // The number can't be used up
    const last = { ...state, epoch: 2 ** 31 };
    assert.equal(create(ALICE, BOB, last).message.epoch, 2 ** 31);
});

test("the biggest group fits in one message", () => {
    const { random, aliceBob } = groupSetup();
    const members = Array.from({ length: 19 }, (_, i) => String(BigInt(CAROL) + BigInt(i)));
    const keys = Object.fromEntries(members.map(member => [member, aliceBob]));
    const { text, session } = createGroupKey(GROUP, ALICE, members, keys, undefined, random);
    assert(text.length <= MAX_LENGTH);
    assert(shareGroupKey(GROUP, ALICE, session, keys).length <= MAX_LENGTH);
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
