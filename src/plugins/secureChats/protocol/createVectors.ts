/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Makes vectors.json, which every platform tests against: pnpm tsx src/plugins/secureChats/protocol/createVectors.ts

import { pbkdf2Sync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { concat, toBase64, toHex, toSnowflake,uint } from "./bytes";
import { Random, seal, sha256 } from "./crypto";
import { BACKUP_ITERATIONS, createDevicesMessage, createQrCodes, EntryKind, finishBackup, PasswordKind, startBackup, Transfer, writeTransfer } from "./devices";
import { createState, DmState, getOutbox, handle, rotate, start } from "./dm";
import { createGroupKey, shareGroupKey } from "./group";
import { Chat, getSafetyCode, NO_KEY_ID, Session } from "./handshake";
import { createRequest, encryptText, startFile, toText, Wanted } from "./messages";

/** Predictable, only for tests */
export const createRandom = (name: string): Random => {
    let count = 0;
    return length => {
        const blocks = Array.from({ length: Math.ceil(length / 32) }, () => sha256(new TextEncoder().encode(`${name} ${count++}`)));
        return new Uint8Array(concat(...blocks).slice(0, length));
    };
};

export const ALICE = "100000000000000001";
export const BOB = "200000000000000002";
export const CAROL = "300000000000000003";
export const DM = "400000000000000004";
export const BOB_CAROL_DM = "500000000000000005";
export const GROUP = "600000000000000006";
const TIME = 1_798_761_600_000;

const describe = ({ epoch, keyId, root, secret, password }: Session) =>
    ({ epoch, keyId, root: toHex(root), history: toHex(secret), safetyCode: getSafetyCode({ root } as Session), password });

export const deriveKey = (password: string, salt: Uint8Array, iterations: number) =>
    new Uint8Array(pbkdf2Sync(password, salt, iterations, 32, "sha256"));

export function createVectors() {
    const passwordKey = deriveKey("correct horse", new TextEncoder().encode("vencord-baseconv-v1"), 100_000);
    const linkKey = createRandom("link key")(32);
    const aliceChat: Chat = { channelId: DM, userId: ALICE, partnerId: BOB, linkKey, passwordKey };
    const bobChat: Chat = { channelId: DM, userId: BOB, partnerId: ALICE, passwordKey };
    const aliceRandom = createRandom("alice");
    const bobRandom = createRandom("bob");

    let messages = 0;
    const exchange = (starter: DmState, partner: DmState, isRotation: boolean) => {
        let alice = isRotation ? rotate(starter, aliceChat, aliceRandom) : start(starter, aliceChat, aliceRandom);
        let bob = partner;
        const initiatorSeed = toHex(alice.pending!.seed);
        const post = (sender: "alice" | "bob") => {
            const text = toText(getOutbox(sender === "alice" ? alice : bob)[0]);
            const message = { id: String(BigInt(toSnowflake(TIME)) + BigInt(messages++)), senderId: sender === "alice" ? ALICE : BOB, text };
            alice = handle(alice, aliceChat, message, TIME, aliceRandom).state;
            bob = handle(bob, bobChat, message, TIME, bobRandom).state;
            return text;
        };
        const [init, reply, confirm] = [post("alice"), post("bob"), post("alice")];
        return { alice, bob, vector: { initiatorSeed, init, reply, confirm, session: describe(alice.session!) } };
    };
    const first = exchange(createState(), createState(), false);
    const second = exchange(first.alice, first.bob, true);
    const session = second.alice.session!;

    const place = { channelId: DM, senderId: ALICE };
    const textVector = (text: string, editedId?: string) => ({
        text, time: TIME, messageId: editedId ?? "700000000000000007", isEdit: editedId !== undefined,
        message: encryptText(text, TIME, session, place, aliceRandom, editedId)
    });
    const file = startFile(session, place);
    const meta = new TextEncoder().encode(JSON.stringify({ filename: "höhle.txt", mimeType: "text/plain" }));
    const content = new TextEncoder().encode("Hello file");
    const sealedFile = concat(file.head, seal(file.key, concat(uint(TIME, 6), uint(meta.length, 2), meta, content), file.aad, aliceRandom));

    const bobCarolKey = { epoch: 1, keyId: "0123456789abcdef", secret: createRandom("bob and carol")(32) };
    const group = createGroupKey(GROUP, ALICE, [BOB, CAROL], { [BOB]: session }, undefined, aliceRandom);

    const transfer: Transfer = {
        linkKey, userId: ALICE, time: TIME,
        chats: [{
            channelId: DM, partnerId: BOB, entries: [
                { kind: EntryKind.ReadOnly, isVerified: false, epoch: 1, keyId: first.alice.session!.keyId, previous: NO_KEY_ID, until: TIME, secret: first.alice.session!.secret },
                { kind: EntryKind.Current, isVerified: true, epoch: 2, keyId: session.keyId, previous: session.base, until: 0, secret: session.root }
            ]
        }],
        passwords: [{ kind: PasswordKind.Shared, id: "0", password: "correct horse" }, { kind: PasswordKind.User, id: BOB, password: "pässword" }]
    };
    const backupHead = startBackup(aliceRandom);
    const backupKey = deriveKey("a long backup password", backupHead.slice(12), BACKUP_ITERATIONS);

    return {
        users: { alice: ALICE, bob: BOB, carol: CAROL },
        channels: { dm: DM, bobAndCarol: BOB_CAROL_DM, group: GROUP },
        password: "correct horse",
        passwordKey: toHex(passwordKey),
        linkKeyOfAlice: toHex(linkKey),
        handshake: first.vector,
        rotation: second.vector,
        texts: [textVector("Hello 👋"), textVector("Edited", "700000000000000008")],
        file: { filename: "höhle.txt", mimeType: "text/plain", content: "Hello file", time: TIME, file: toBase64(sealedFile) },
        group: {
            epoch: 1, keyId: group.session.keyId, key: toHex(group.session.key), history: toHex(group.session.secret),
            message: group.text,
            bobAndCarolKey: { keyId: bobCarolKey.keyId, history: toHex(bobCarolKey.secret) },
            shareByBob: shareGroupKey(GROUP, BOB, group.session, { [CAROL]: bobCarolKey })
        },
        request: createRequest(Wanted.GroupKey, new Uint8Array(group.session.keyId.match(/../g)!.map(it => parseInt(it, 16)))),
        devices: createDevicesMessage(linkKey, ALICE, DM, transfer.chats[0].entries, aliceRandom),
        transfer: { bytes: toHex(writeTransfer(transfer)), qrCodes: createQrCodes(writeTransfer(transfer)) },
        backup: { password: "a long backup password", file: toBase64(finishBackup(backupHead, backupKey, transfer, aliceRandom)) }
    };
}

if (process.argv[1].endsWith("createVectors.ts")) {
    writeFileSync(join(dirname(process.argv[1]), "vectors.json"), JSON.stringify(createVectors(), null, 4) + "\n");
}
