/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Makes vectors.json, which every platform tests against: pnpm tsx src/plugins/secureChats/protocol/createVectors.ts

import { pbkdf2Sync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { concat, fromBase64, toBase64, toHex, toSnowflake,uint } from "./bytes";
import { hide, hideInSelectors, hideWithMagic, METHODS } from "./carrier";
import { Random, seal, sha256 } from "./crypto";
import { BACKUP_ITERATIONS, createDevicesMessage, createQrCodes, EntryKind, finishBackup, PasswordKind, startBackup, Transfer, writeTransfer } from "./devices";
import { createState, DmState, getOutbox, handle, rotate, start } from "./dm";
import { createGroupKey, createHistory, createJoin, createPair, shareGroupKey } from "./group";
import { acceptReply, Chat, createConfirm, createInit, createReply, getSafetyCode, NO_KEY_ID, readInit, Session } from "./handshake";
import { createRequest, encryptText, header, hexToBytes, startFile, toText, Wanted } from "./messages";
import { shorten } from "./short";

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

const createMessages = () => {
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
    const group = createGroupKey({ channelId: GROUP, userId: ALICE, memberIds: [BOB, CAROL], allowedIds: [BOB], dmKeys: { [BOB]: session } }, aliceRandom);
    // Carol asks, and Bob lets her in
    const carolRandom = createRandom("carol");
    const join = createInit({ channelId: GROUP, userId: CAROL, partnerId: "0" }, undefined, carolRandom);
    const [bobPair, carolPair]: Chat[] = [{ channelId: GROUP, userId: BOB, partnerId: CAROL, isPair: true }, { channelId: GROUP, userId: CAROL, partnerId: BOB, isPair: true }];
    const joinReply = createReply(bobPair, undefined, readInit(join.init), bobRandom);
    const pairSession = acceptReply(carolPair, undefined, join, joinReply.bytes)!;
    const joinConfirm = createConfirm(carolPair, pairSession, NO_KEY_ID, joinReply.bytes, carolRandom);
    const nextGroup = createGroupKey({ channelId: GROUP, userId: BOB, memberIds: [ALICE, CAROL], allowedIds: [ALICE, CAROL], dmKeys: { [ALICE]: session, [CAROL]: pairSession }, replaces: group.session }, bobRandom);
    const oldKey = { epoch: 1, keyId: group.session.keyId, secret: group.session.secret, until: TIME };
    // Alice and Carol don't have a key yet, and both can read
    const introduction = createInit({ channelId: GROUP, userId: ALICE, partnerId: CAROL }, undefined, createRandom("introduction"));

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
    const { epoch, keyId, key, secret } = nextGroup.session;
    const groupTransfer: Transfer = {
        linkKey, userId: BOB, time: TIME, passwords: [],
        chats: [{
            channelId: GROUP, partnerId: "0", entries: [
                { kind: EntryKind.ReadOnly, isVerified: false, isShared: true, epoch: 1, keyId: group.session.keyId, previous: NO_KEY_ID, until: TIME, secret: group.session.secret },
                { kind: EntryKind.ReadOnly, isVerified: false, epoch, keyId, previous: NO_KEY_ID, until: TIME, secret },
                { kind: EntryKind.Group, isVerified: false, epoch, keyId, previous: NO_KEY_ID, until: 0, secret: key }
            ]
        }, {
            channelId: GROUP, partnerId: CAROL,
            entries: [{ kind: EntryKind.Current, isVerified: false, epoch: 1, keyId: pairSession.keyId, previous: NO_KEY_ID, until: 0, secret: pairSession.root }]
        }]
    };
    const backupHead = startBackup(aliceRandom);
    const backupKey = deriveKey("a long backup password", backupHead.slice(12), BACKUP_ITERATIONS);

    const texts = [textVector("Hello 👋"), textVector("Edited", "700000000000000008")];
    const phrases = [...METHODS.map(method => ["Encrypted message", method] as const), ["👋", "dense"] as const, ["<:wave:123456789012345678> hi", "safe"] as const];
    return {
        users: { alice: ALICE, bob: BOB, carol: CAROL },
        channels: { dm: DM, bobAndCarol: BOB_CAROL_DM, group: GROUP },
        password: "correct horse",
        passwordKey: toHex(passwordKey),
        linkKeyOfAlice: toHex(linkKey),
        handshake: first.vector,
        rotation: second.vector,
        texts,
        hidden: phrases.map(([phrase, method]) => ({ phrase, method, message: texts[0].message, content: hide(texts[0].message, phrase, method)! })),
        hiddenWithMagic: phrases.map(([phrase, method]) => ({ phrase, method, message: texts[0].message, content: hideWithMagic(texts[0].message, phrase, method)! })),
        hiddenInSelectors: hideInSelectors(texts[0].message, "Encrypted message"),
        file: { filename: "höhle.txt", mimeType: "text/plain", content: "Hello file", time: TIME, file: toBase64(sealedFile) },
        group: {
            epoch: 1, keyId: group.session.keyId, key: toHex(group.session.key), history: toHex(group.session.secret),
            allowed: group.session.allowedIds,
            message: group.text,
            bobAndCarolKey: { keyId: bobCarolKey.keyId, history: toHex(bobCarolKey.secret) },
            shareByBob: shareGroupKey(GROUP, BOB, nextGroup.session, { [CAROL]: bobCarolKey })
        },
        join: {
            seed: toHex(join.seed),
            message: toText(createJoin(GROUP, CAROL, group.session.keyId, join.init, { [BOB]: bobCarolKey })),
            reply: createPair(BOB, CAROL, joinReply.bytes),
            confirm: createPair(CAROL, BOB, joinConfirm.bytes),
            session: describe(pairSession),
            groupKey: {
                epoch: 2, keyId: nextGroup.session.keyId, key: toHex(nextGroup.session.key), history: toHex(nextGroup.session.secret),
                allowed: nextGroup.session.allowedIds,
                message: nextGroup.text
            },
            groupHistory: createHistory(GROUP, BOB, CAROL, pairSession, [oldKey], bobRandom)
        },
        pairWithProof: { proofKeyId: nextGroup.session.keyId, message: createPair(ALICE, CAROL, introduction.init, nextGroup.session) },
        request: createRequest(Wanted.GroupKey, hexToBytes(group.session.keyId)),
        devices: createDevicesMessage(linkKey, ALICE, DM, transfer.chats[0].entries, aliceRandom),
        transfer: { bytes: toHex(writeTransfer(transfer)), qrCodes: createQrCodes(writeTransfer(transfer)) },
        groupTransfer: {
            bytes: toHex(writeTransfer(groupTransfer)),
            devicesForPair: createDevicesMessage(linkKey, BOB, GROUP, groupTransfer.chats[1].entries, createRandom("devices of a pair"), CAROL)
        },
        backup: { password: "a long backup password", file: toBase64(finishBackup(backupHead, backupKey, transfer, aliceRandom)) }
    };
};

/** What a text can look like if Discord or somebody changed it, or if something else is invisible */
const createHiddenCases = (texts: { message: string; }[], handshake: { confirm: string; }, request: string) => {
    const [first, second] = texts.map(({ message }) => message);
    const symbols = (text: string, method: typeof METHODS[number] = "dense") => hide(text, "x y", method)!.slice(2, -1);
    const dense = symbols(first);
    const change = (place: number, value: number) => {
        const bytes = fromBase64(first);
        bytes[place] = value;
        return toBase64(bytes);
    };
    // Somebody else's tool, which writes each bit as one symbol. The first letters are the type and the key number here
    const bits = Array.from("ကကကကကကကကကကကကကက", char => char.charCodeAt(0).toString(2).padStart(16, "0")).join("");
    return {
        // The last two are cut, and read as a message that can't be opened
        hiddenCases: [
            { message: first, content: `👩‍💻 ${dense}👩‍💻` },
            { message: first, content: `Encrypted ${dense}` },
            { message: first, content: `a ${dense}b ${symbols(second)}c` },
            { message: first, content: `a ${symbols(second)}b ${hideWithMagic(first, "x y", "dense")}` },
            { message: first, content: `More words before ${hideWithMagic(first, "x y", "safe")}` },
            { message: toBase64(fromBase64(first).slice(0, -1)), content: `Encrypted ${symbols(first, "safe").slice(0, -4)}message` },
            { message: toBase64(fromBase64(first).slice(0, -10)), content: `Encrypted ${symbols(first, "safe").slice(0, -40)}message` }
        ],
        // These stay as they are
        notHidden: [
            "Encrypted message", "👋 \u2800", "👩‍💻 hi", "می‌خواهم بروم", `x ${"\u200b".repeat(200)}y`,
            // Without the first symbol, without one in between, with one more, and with less than the shortest text
            `Encrypted ${dense.slice(1)}message`, `Encrypted ${dense.slice(0, 50)}${dense.slice(51)}message`, `Encrypted ${dense}\u200bmessage`, `Encrypted ${symbols(first, "safe").slice(0, 47 * 4)}message`,
            // Not directly behind the first space
            dense, `👋${dense}`, `👋${dense} \u2800`, `Not encrypted ${dense}message`, `Encrypted \u200d${dense}message`, `Encrypted ${dense.slice(0, 40)} ${dense.slice(40)}message`,
            // Other types, and key numbers 0 and 65536
            hide(handshake.confirm, "👋", "dense")!, hide(request, "👋", "safe")!, hide(change(6, 2), "👋", "dense")!, hide(change(10, 0), "👋", "safe")!, hide(change(8, 1), "👋", "tags")!,
            // Only the 4 symbols of "safe", but with the start of "dense", and then only 2 symbols
            `x \u200b\u200b\u200d${"\u200b".repeat(9)}${"\u200d\u200c\u2060\u200b".repeat(29)}y`,
            `x ${Array.from(bits, bit => bit === "0" ? "\u200b" : "\u200c").join("")}y`
        ]
    };
};

export function createVectors() {
    const vectors = createMessages();
    const { handshake, texts, group, join, pairWithProof, request, devices, groupTransfer } = vectors;
    // Made-up bytes, because this version doesn't know that type
    const roles = toText(concat(header(0x27), createRandom("roles")(1241)));
    const messages = [
        texts[0].message, texts[1].message, handshake.init, handshake.reply, handshake.confirm, request, join.reply, join.confirm, pairWithProof.message, groupTransfer.devicesForPair,
        group.message, join.groupKey.message, group.shareByBob, join.groupHistory, join.message, devices, roles
    ];
    const withoutMark = `.${devices.slice(8)}`;
    return {
        ...vectors,
        ...createHiddenCases(texts, handshake, request),
        short: messages.map(message => ({ message, content: shorten(message) })),
        // These are no messages, although they look like one
        notShort: [
            ".hidden", ".EwThatIsSoLong", `.E${"w".repeat(13)}`, `.EwE${"w".repeat(11)}`, `.${"M".repeat(40)}`, `.JQ${"q".repeat(126)}`, `.AQAA${"a".repeat(60)}`, `.EgAAAAAB${"o".repeat(229)}g`, `.J${"w".repeat(1655)}`, `.${roles.slice(8)}`, withoutMark, `.${request.slice(8, -2)}`, `${shorten(texts[0].message)}=`, `${shorten(texts[0].message)} `, `${shorten(handshake.confirm)}AAAA`, shorten(group.message).slice(0, -4),
            // A type that doesn't exist, and key number 0
            `.Fw${shorten(texts[0].message).slice(3)}`, `.AQAAAACO${shorten(texts[0].message).slice(9)}`
        ]
    };
}

if (process.argv[1].endsWith("createVectors.ts")) {
    // Nobody could see them in the file
    const text = JSON.stringify(createVectors(), null, 4).replace(/\udb40[\udc00-\uddef]|[\u200b-\u200d\u2060-\u2064\u2800]|[\ufe00-\ufe0f]/g, invisible =>
        Array.from({ length: invisible.length }, (_, i) => `\\u${invisible.charCodeAt(i).toString(16)}`).join(""));
    writeFileSync(join(dirname(process.argv[1]), "vectors.json"), text + "\n");
}
