/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Groups with up to five people in the simulated Discord

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromBase64, toHex } from "./bytes";
import { createRandom } from "./createVectors";
import { ROTATE_AFTER_MS } from "./dm";
import { ChatRecord, RawMessage } from "./engine";
import { createGroupKey, createHistory, createJoin, createPair, readGroupKey, readJoin, shareGroupKey } from "./group";
import { createInit, createReply, readInit } from "./handshake";
import { createRequest, encryptText, parse, toText, Type, Wanted } from "./messages";
import { ALICE, BOB, CAROL, createDiscord, DAVE, Device, Discord, ERIN, getGroup, getStates, GROUP, letIn, link, show, startGroup } from "./simulation";

const names: Record<string, string> = { [ALICE]: "alice", [BOB]: "bob", [CAROL]: "carol", [DAVE]: "dave", [ERIN]: "erin" };
const getKeyId = (device: Device) => getGroup(device)?.current?.keyId;
const getTypes = (discord: Discord, channelId = GROUP) => discord.channels[channelId].log.map(({ text }) => parse(text)?.type);
const count = (discord: Discord, type: number, channelId = GROUP) => getTypes(discord, channelId).filter(it => it === type).length;
const withoutErrors = (...devices: Device[]) => devices.forEach(({ userId, errors }) => assert.deepEqual(errors, [], names[userId]));

/** Everybody who was let in uses the same key and can read the others */
const assertSame = async (discord: Discord, ...devices: Device[]) => {
    for (const sender of devices) {
        const message = await discord.say(sender, GROUP, `from ${names[sender.userId]}`);
        await discord.pass(5000);
        for (const reader of devices) assert.equal(discord.see(reader, GROUP, message), `from ${names[sender.userId]}`, `${names[reader.userId]} reads ${names[sender.userId]}`);
    }
    assert.equal(new Set(devices.map(getKeyId)).size, 1);
};
const create = (...ids: string[]) => {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = ids;
    return { discord, devices: ids.map(id => discord.addDevice(id)) };
};
/** Only these are connected. Whoever comes back loads what they missed */
const only = async (discord: Discord, all: Device[], ...online: Device[]) => {
    all.forEach(device => { device.isOnline = online.includes(device); });
    online.forEach(({ engine }) => void engine.onConnected());
    await discord.pass(120_000);
};
const remove = async (discord: Discord, device: Device, memberId: string) => {
    const removing = device.engine.removeMember(GROUP, memberId);
    await discord.pass(3000);
    await removing;
};

test("people who are never online at the same time get in, each with one visit", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await only(discord, devices, alice);
    await startGroup(discord, alice);
    await only(discord, devices, bob);
    await only(discord, devices, carol);
    assert.equal(count(discord, Type.Join), 2);

    await only(discord, devices, alice);
    assert.equal(alice.engine.getAttention(GROUP).count, 2);
    await letIn(discord, alice, BOB, true);
    await letIn(discord, alice, CAROL);
    const hello = await discord.say(alice, GROUP, "hello");

    await only(discord, devices, bob);
    assert.equal(discord.see(bob, GROUP, hello), "hello");
    const fromBob = await discord.say(bob, GROUP, "hi from bob");
    await only(discord, devices, carol);
    assert.deepEqual([hello, fromBob].map(message => discord.see(carol, GROUP, message)), ["hello", "hi from bob"]);
    const fromCarol = await discord.say(carol, GROUP, "hi from carol");
    await only(discord, devices, alice);
    assert.deepEqual([fromBob, fromCarol].map(message => discord.see(alice, GROUP, message)), ["hi from bob", "hi from carol"]);
    withoutErrors(...devices);
});

test("a week of alternating visits, with new keys, never leaves anybody out", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await only(discord, devices, alice);
    await startGroup(discord, alice);
    await only(discord, devices, bob);
    await only(discord, devices, carol);
    await only(discord, devices, alice);
    await letIn(discord, alice, BOB);
    await letIn(discord, alice, CAROL);
    for (let round = 0; round < 4; round++) {
        for (const device of [carol, bob, alice]) {
            await only(discord, devices, device);
            const message = await discord.say(device, GROUP, "visit");
            assert(typeof message === "object", `${names[device.userId]} in round ${round}: ${message}`);
            await discord.pass(ROTATE_AFTER_MS / 3);
        }
    }
    await only(discord, devices, ...devices);
    await assertSame(discord, ...devices);
    withoutErrors(...devices);
});

test("whoever can gives a copy to people that the maker of a key has no key with", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await only(discord, devices, alice, bob);
    await startGroup(discord, alice, bob);
    await only(discord, devices, carol);
    await only(discord, devices, alice);
    await letIn(discord, alice, CAROL);
    await discord.pass(ROTATE_AFTER_MS);
    // He doesn't have a key with her yet
    await only(discord, devices, bob);
    const message = await discord.say(bob, GROUP, "x");
    await only(discord, devices, alice);
    await only(discord, devices, carol);
    assert.equal(discord.see(carol, GROUP, message), "x");
    assert.equal(count(discord, Type.Request), 0);
    withoutErrors(...devices);
});

test("two people start at the same time, and one of them asks the other", async () => {
    const { discord, devices } = create(ALICE, BOB);
    const [alice, bob] = devices;
    const starting = devices.map(({ engine }) => engine.start(GROUP));
    await discord.pass();
    await Promise.all(starting);
    assert.deepEqual([alice, bob].map(({ engine }) => engine.getGroupView(GROUP).state).sort(), ["in", "out"]);
    const [first, second] = alice.engine.getGroupView(GROUP).state === "in" ? [alice, bob] : [bob, alice];
    await letIn(discord, first, second.userId);
    await discord.pass();
    await assertSame(discord, ...devices);
    withoutErrors(...devices);
});

test("somebody who installs it later asks by themselves, with or without the older messages", async () => {
    for (const withHistory of [false, true]) {
        const { discord, devices: [alice, bob] } = create(ALICE, BOB, CAROL);
        await startGroup(discord, alice, bob);
        const old = [await discord.say(alice, GROUP, "first key")];
        await discord.pass(ROTATE_AFTER_MS);
        old.push(await discord.say(bob, GROUP, "second key"));

        discord.devices.find(({ userId }) => userId === CAROL)!.isOnline = false;
        const carol = discord.addDevice(CAROL);
        void carol.engine.onConnected();
        await discord.pass();
        assert.deepEqual(old.map(message => discord.see(carol, GROUP, message)), ["missing", "missing"]);
        assert.equal(carol.engine.getGroupView(GROUP).state, "out");
        await letIn(discord, bob, CAROL, withHistory);
        await discord.pass();

        assert.deepEqual(old.map(message => discord.see(carol, GROUP, message)), withHistory ? ["first key", "second key"] : ["missing", "missing"]);
        assert.equal(count(discord, Type.GroupHistory), withHistory ? 1 : 0);
        if (withHistory) {
            const result = carol.engine.read(GROUP, old[0] as any, discord.getNow());
            assert(result?.kind === "text" && result.sharedBy === BOB);
        }
        await assertSame(discord, alice, bob, carol);
        const own = carol.engine.read(GROUP, await discord.say(alice, GROUP, "new") as any, discord.getNow());
        assert(own?.kind === "text" && !own.sharedBy);
    }
});

test("two people let in different people at once", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL, DAVE);
    const [alice, bob, carol, dave] = devices;
    await startGroup(discord, alice, bob);
    const letting = [alice.engine.letIn(GROUP, CAROL, true), bob.engine.letIn(GROUP, DAVE, false)];
    await discord.pass(300_000);
    await Promise.all(letting);
    await assertSame(discord, alice, bob, carol, dave);
    assert.equal(count(discord, Type.GroupHistory), 1);
    withoutErrors(...devices);
});

test("two people let in the same person at once", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob);
    const letting = [alice.engine.letIn(GROUP, CAROL, false), bob.engine.letIn(GROUP, CAROL, false)];
    await discord.pass(300_000);
    await Promise.all(letting);
    await assertSame(discord, alice, bob, carol);
    assert.deepEqual([alice, bob].map(({ engine }) => engine.getAttention(GROUP)), [{ count: 0, hasWarning: false }, { count: 0, hasWarning: false }]);
    // The private key isn't needed anymore
    await discord.pass(1_200_000);
    assert.equal(getGroup(carol).join, undefined);
    withoutErrors(...devices);
});

test("removing somebody while somebody else makes a new key", async () => {
    for (const isRemovalFirst of [true, false]) {
        const { discord, devices } = create(ALICE, BOB, CAROL);
        const [alice, bob, carol] = devices;
        await startGroup(discord, alice, bob, carol);
        await discord.pass(ROTATE_AFTER_MS);
        const actions = [() => alice.engine.removeMember(GROUP, CAROL), () => bob.engine.prepareSend(GROUP)];
        const running = (isRemovalFirst ? actions : actions.reverse()).map(action => action());
        await discord.pass(300_000);
        await Promise.all(running);

        const secret = await discord.say(bob, GROUP, "without carol");
        assert.equal(discord.see(alice, GROUP, secret), "without carol");
        assert.equal(discord.see(carol, GROUP, secret), "missing");
        assert.equal(await discord.say(carol, GROUP, "hi"), "not-let-in");
        assert.equal(carol.engine.getGroupView(GROUP).state, "removed");
        // Somebody who was removed doesn't ask again by themselves
        assert.equal(alice.engine.getAttention(GROUP).count, 0);
        void carol.engine.askToJoin(GROUP);
        await discord.pass();
        assert.equal(getStates(alice)[CAROL], "asks");
        await letIn(discord, bob, CAROL);
        await discord.pass();
        assert.equal(discord.see(carol, GROUP, secret), "missing");
        await assertSame(discord, ...devices);
        withoutErrors(...devices);
    }
});

test("somebody who leaves and comes back has to be let in again", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    discord.channels[GROUP].userIds = [ALICE, BOB];
    const without = await discord.say(alice, GROUP, "gone");
    await discord.pass();
    discord.channels[GROUP].userIds = [ALICE, BOB, CAROL];
    void carol.engine.onConnected();
    const back = await discord.say(bob, GROUP, "back");
    await discord.pass();
    assert.deepEqual([without, back].map(message => discord.see(carol, GROUP, message)), ["missing", "missing"]);
    assert.deepEqual([without, back].map(message => discord.see(alice, GROUP, message)), ["gone", "back"]);
    void carol.engine.askToJoin(GROUP);
    await discord.pass();
    await letIn(discord, alice, CAROL);
    await assertSame(discord, ...devices);
});

test("somebody who wasn't let in can't make a key that others use", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await discord.connect(carol, bob);
    await discord.connect(carol, alice);
    carol.isOnline = false;
    // She has a 1:1 chat with them, so she was in from the start
    await startGroup(discord, alice);
    await remove(discord, alice, CAROL);
    await letIn(discord, alice, BOB);
    await discord.pass();
    const before = getKeyId(alice);

    // Everybody has a 1:1 chat with her, so they could open copies of it
    const random = createRandom("mallory");
    const keyOf = (id: string) => carol.engine.getRecord(discord.getDm(CAROL, id))!.dm!.session!;
    for (const replaces of [undefined, alice.engine.getRecord(GROUP)!.group!.current!]) {
        const { text } = createGroupKey({ channelId: GROUP, userId: CAROL, memberIds: [ALICE, BOB], allowedIds: [ALICE, BOB], dmKeys: { [ALICE]: keyOf(ALICE), [BOB]: keyOf(BOB) }, replaces }, random);
        discord.send(GROUP, CAROL, text);
        await discord.pass();
        // A share of it doesn't help either
        const { session } = createGroupKey({ channelId: GROUP, userId: CAROL, memberIds: [ALICE, BOB], allowedIds: [ALICE, BOB], dmKeys: {}, replaces }, random);
        discord.send(GROUP, CAROL, shareGroupKey(GROUP, CAROL, session, { [ALICE]: keyOf(ALICE) }));
        await discord.pass();
    }
    assert.equal(getKeyId(alice), before);
    const secret = await discord.say(alice, GROUP, "secret");
    assert.equal(discord.see(carol, GROUP, secret), "missing");
});

test("only somebody who is in can let others in", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await only(discord, devices, alice);
    await startGroup(discord, alice);
    await only(discord, devices, bob);
    // Carol wasn't let in, and is faster than Alice
    const random = createRandom("carol");
    const wish = readJoin(fromBase64(discord.channels[GROUP].log.find(({ senderId, text }) => senderId === BOB && parse(text)?.type === Type.Join)!.text));
    const { session, bytes } = createReply({ channelId: GROUP, userId: CAROL, partnerId: BOB }, undefined, readInit(wish.init), random);
    discord.send(GROUP, CAROL, createPair(CAROL, BOB, bytes));
    for (const replaces of [undefined, getGroup(alice).current]) {
        discord.send(GROUP, CAROL, createGroupKey({ channelId: GROUP, userId: CAROL, memberIds: [ALICE, BOB], allowedIds: [BOB], dmKeys: { [BOB]: session }, replaces }, random).text);
    }
    await only(discord, devices, bob);
    assert.equal(getGroup(bob).current, undefined);
    assert.equal(await discord.say(bob, GROUP, "x"), "not-let-in");
    await only(discord, devices, alice);
    await letIn(discord, alice, BOB);
    await only(discord, devices, alice, bob);
    await assertSame(discord, alice, bob);
    void carol;
});

test("repeated and forged messages change nothing", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    await letIn(discord, alice, BOB).catch(() => { });
    await discord.pass(ROTATE_AFTER_MS);
    await discord.say(carol, GROUP, "new key, and an exchange with bob");
    await discord.pass(600_000);
    await remove(discord, alice, CAROL);
    await discord.pass(600_000);
    await assertSame(discord, alice, bob);
    const before = [alice, bob].map(getKeyId);
    const hidden = discord.channels[GROUP].log.filter(({ text }) => parse(text)!.type >= 0x10);
    assert(new Set(hidden.map(({ text }) => parse(text)!.type)).size >= 3);

    const repeat = async (...senders: (string | undefined)[]) => {
        for (const sender of senders) {
            for (const { senderId, text } of hidden) discord.send(GROUP, sender ?? senderId, text);
            await discord.pass(300_000);
        }
        assert.deepEqual([alice, bob].map(getKeyId), before);
    };
    await repeat(undefined, CAROL);
    assert.equal(alice.engine.getAttention(GROUP).count, 0);
    assert.deepEqual([alice, bob].map(({ events }) => events.includes("warning")), [false, false]);
    const secret = await discord.say(bob, GROUP, "still secret");
    assert.equal(discord.see(alice, GROUP, secret), "still secret");
    assert.equal(discord.see(carol, GROUP, secret), "missing");

    // Discord itself can pretend that others wrote something. That can cause a warning, but it doesn't change who can read
    await repeat(ALICE, BOB);
    for (const sender of [alice, bob]) assert.equal(discord.see(carol, GROUP, await discord.say(sender, GROUP, "x")), "missing");
});

test("every changed byte makes a message of the group invalid", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    carol.isOnline = false;
    await startGroup(discord, alice, bob);
    await discord.pass(ROTATE_AFTER_MS);
    await only(discord, devices, alice);
    const { log } = discord.channels[GROUP];
    const start = log.length;
    await discord.say(alice, GROUP, "x");
    const key = log.slice(start).find(({ text }) => parse(text)!.type === Type.GroupKey)!;
    const bytes = fromBase64(key.text);
    const message = readGroupKey(bytes, Type.GroupKey, GROUP, ALICE);
    discord.channels[GROUP].log = log.slice(0, start);
    const old = getKeyId(bob);
    for (let i = 7; i < bytes.length; i += 3) {
        const changed = new Uint8Array(bytes);
        changed[i] ^= 1;
        discord.channels[GROUP].log.push({ id: String(BigInt(key.id) + BigInt(i)), senderId: ALICE, text: toText(changed) });
    }
    await only(discord, devices, bob);
    // Discord can keep him from writing, but it can't make him use another key
    assert.equal(getKeyId(bob), old);
    assert.notEqual(getKeyId(bob), message.keyId);
});

test("a key for somebody else can't be used as one for this user", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    const answers = discord.channels[GROUP].log.filter(({ text }) => parse(text)?.type === Type.Pair);
    const swap = (text: string, partnerId: string) => {
        const bytes = fromBase64(text);
        bytes.set(Uint8Array.from(partnerId === BOB ? [0x01, 0x63, 0x45, 0x78, 0x5d, 0x8a, 0, 2] : [0x01, 0x63, 0x45, 0x78, 0x5d, 0x8a, 0, 3]), 7);
        return toText(bytes);
    };
    const before = [bob, carol].map(device => JSON.stringify(Object.values(getGroup(device).pairs).flatMap(({ dm }) => dm.session?.keyId ?? [])));
    for (const { senderId, text } of answers) for (const partnerId of [BOB, CAROL]) if (partnerId !== senderId) discord.send(GROUP, senderId, swap(text, partnerId));
    await discord.pass(300_000);
    assert.deepEqual([bob, carol].map(device => JSON.stringify(Object.values(getGroup(device).pairs).flatMap(({ dm }) => dm.session?.keyId ?? []))), before);
    await assertSame(discord, alice, bob, carol);
});

test("members that somebody else let in get a key by themselves, and only with a proof", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    assert.equal(getGroup(bob).pairs[CAROL], undefined);

    // Discord tries to be the other side, without the group key
    const fake = createRandom("discord");
    const { init } = createInit({ channelId: GROUP, userId: BOB, partnerId: CAROL }, undefined, fake);
    const old = getGroup(alice).keys[0];
    for (const proof of [undefined, { ...old, secret: new Uint8Array(32).fill(1) }]) discord.send(GROUP, BOB, createPair(BOB, CAROL, init, proof));
    await discord.pass();
    assert.equal(getGroup(carol).pairs[BOB]?.dm.session, undefined);
    assert(!carol.engine.getAttention(GROUP).hasWarning);

    await discord.say(bob, GROUP, "hi");
    await discord.pass();
    const keys = [getGroup(bob).pairs[CAROL], getGroup(carol).pairs[BOB]].map(({ dm }) => dm.session?.keyId);
    assert(keys[0]);
    assert.equal(keys[0], keys[1]);
    assert.equal(getStates(bob)[CAROL], "in");
    withoutErrors(...devices);
});

test("an answer without a proof isn't taken for an exchange that had one", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    carol.isOnline = false;
    await discord.say(bob, GROUP, "hi");
    await discord.pass();
    const sent = discord.channels[GROUP].log.filter(({ senderId, text }) => senderId === BOB && parse(text)!.type === Type.Pair).at(-1)!;
    const init = fromBase64(sent.text).slice(7 + 8 + 32);
    const reply = createReply({ channelId: GROUP, userId: CAROL, partnerId: BOB }, undefined, readInit(init), createRandom("discord")).bytes;
    discord.send(GROUP, CAROL, createPair(CAROL, BOB, reply));
    discord.send(GROUP, CAROL, createPair(CAROL, BOB, reply, { epoch: 1, keyId: getKeyId(bob)!, secret: new Uint8Array(32) }));
    await discord.pass();
    assert.equal(getGroup(bob).pairs[CAROL].dm.session, undefined);
    assert(getGroup(bob).pairs[CAROL].dm.pending);
    void carol;
});

test("a forged answer to a wish to join doesn't replace a key without a warning", async () => {
    for (const hasDm of [false, true]) {
        const { discord, devices } = create(ALICE, BOB);
        const [alice, bob] = devices;
        if (hasDm) await discord.connect(alice, bob);
        await startGroup(discord, alice, ...hasDm ? [] : [bob]);
        await discord.pass();
        const getLock = () => bob.engine.getGroupView(GROUP).members[0].exchange!.dm;
        const before = getLock().session!.keyId;
        alice.isOnline = false;
        void bob.engine.askToJoin(GROUP);
        await discord.pass(5000);
        // It doesn't matter what the tags say, because Discord can't read them
        const init = readInit(readJoin(fromBase64(discord.channels[GROUP].log.at(-1)!.text)).init);
        const { session, bytes } = createReply({ channelId: GROUP, userId: ALICE, partnerId: BOB }, undefined, init, createRandom("discord"));
        discord.send(GROUP, ALICE, createPair(ALICE, BOB, bytes));
        const forged = createGroupKey({ channelId: GROUP, userId: ALICE, memberIds: [BOB], allowedIds: [ALICE, BOB], dmKeys: { [BOB]: session }, replaces: getGroup(bob).current }, createRandom("discord 2"));
        discord.send(GROUP, ALICE, forged.text);
        await discord.pass();
        assert.equal(getLock().session!.keyId, before);
        assert.equal(bob.engine.getAttention(GROUP).hasWarning, !hasDm);
        await discord.say(bob, GROUP, "x");
        assert(getGroup(bob).keys.every(({ keyId }) => keyId !== forged.session.keyId));
    }
});

test("somebody who still has their key doesn't cause a warning when they ask again", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    await remove(discord, alice, CAROL);
    await discord.pass();
    void carol.engine.askToJoin(GROUP);
    await discord.pass();
    const before = getGroup(alice).pairs[CAROL].dm.session!.keyId;
    // He has no key with her, so he doesn't know
    assert.deepEqual([alice, bob].map(device => getStates(device)[CAROL]), ["asks", "asks"]);
    await letIn(discord, alice, CAROL);
    await discord.pass();
    assert.equal(getGroup(alice).pairs[CAROL].dm.session!.keyId, before);
    await assertSame(discord, ...devices);

    void carol.engine.askToJoin(GROUP);
    await discord.pass();
    assert.equal(alice.engine.getAttention(GROUP).count, 0);
    await assertSame(discord, ...devices);
});

test("deleted messages don't stop anybody from getting in", async () => {
    for (const type of [Type.Join, Type.Pair, Type.GroupKey]) {
        const { discord, devices } = create(ALICE, BOB, CAROL);
        const [alice, bob, carol] = devices;
        const removeLast = (wanted: number) => {
            const message = discord.channels[GROUP].log.findLast(({ text }) => parse(text)?.type === wanted);
            if (message) discord.remove(GROUP, message.id);
        };
        await only(discord, devices, alice, bob);
        await startGroup(discord, alice, bob);
        await only(discord, devices, alice, bob, carol);
        if (type === Type.Join) removeLast(type);
        await discord.pass();
        await letIn(discord, alice, CAROL);
        if (type !== Type.Join) removeLast(type);
        await discord.pass(600_000);
        for (let i = 0; i < 3; i++) for (const device of devices) {
            await discord.say(device, GROUP, "x");
            await discord.pass(200_000);
        }
        await assertSame(discord, ...devices);
    }
});

test("somebody who missed a deleted key asks for it and doesn't go on with the old one", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    await discord.say(bob, GROUP, "x");
    await discord.pass();
    await only(discord, devices, alice, carol);
    await remove(discord, alice, CAROL);
    const { log } = discord.channels[GROUP];
    discord.remove(GROUP, log.findLast(({ text }) => parse(text)?.type === Type.GroupKey)!.id);
    const secret = await discord.say(alice, GROUP, "without carol");
    await only(discord, devices, alice, bob, carol);
    const answer = await discord.say(bob, GROUP, "answer");
    await discord.pass();
    assert.equal(discord.see(bob, GROUP, secret), "without carol");
    assert.equal(discord.see(alice, GROUP, answer), "answer");
    assert.equal(discord.see(carol, GROUP, answer), "missing");
});

test("linked devices share a group, also if it was started without anybody else", async () => {
    const { discord, devices: [pc, bob] } = create(ALICE, BOB);
    await startGroup(discord, pc);
    const phone = discord.addDevice(ALICE);
    await link(discord, pc, phone);
    await discord.pass();
    assert.equal(getKeyId(phone), getKeyId(pc));
    assert(phone.engine.getAttention(GROUP).count === 1);
    // From the phone, and the computer goes on with it
    await letIn(discord, phone, BOB);
    await discord.pass();
    await assertSame(discord, pc, phone, bob);
    await discord.pass(ROTATE_AFTER_MS);
    await discord.say(pc, GROUP, "x");
    await discord.pass();
    await assertSame(discord, bob, pc, phone);

    await discord.pass();
    const unlinking = pc.engine.unlinkDevices();
    await discord.pass(300_000);
    await unlinking;
    await discord.pass(300_000);
    const secret = await discord.say(bob, GROUP, "private");
    await discord.pass();
    const own = await discord.say(pc, GROUP, "private too");
    assert.equal(discord.see(bob, GROUP, own), "private too");
    assert.equal(discord.see(phone, GROUP, own), "missing");
    void secret;
});

test("a lost device is let in again after a warning", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    const old = await discord.say(carol, GROUP, "old");
    carol.isOnline = false;
    const newCarol = discord.addDevice(CAROL);
    void newCarol.engine.onConnected();
    await discord.pass();
    // Her other device could still be in, so this one doesn't ask by itself
    assert.equal(newCarol.engine.getGroupView(GROUP).state, "lost");
    assert.equal(alice.engine.getAttention(GROUP).count, 0);
    void newCarol.engine.askToJoin(GROUP);
    await discord.pass();
    assert.equal(getStates(alice)[CAROL], "asks-again");
    await letIn(discord, alice, CAROL);
    await discord.pass(300_000);
    await assertSame(discord, alice, bob, newCarol);
    const secret = await discord.say(alice, GROUP, "for the new one");
    assert.equal(discord.see(newCarol, GROUP, old), "missing");
    assert.equal(discord.see(newCarol, GROUP, secret), "for the new one");
});

test("a lost device with an old 1:1 chat gets in at the second try", async () => {
    const { discord, devices: [alice, bob] } = create(ALICE, BOB);
    await discord.connect(alice, bob);
    bob.isOnline = false;
    const newBob = discord.addDevice(BOB);
    await startGroup(discord, alice);
    await discord.pass(300_000);
    // The copy is locked with a key that he lost
    if (getStates(alice)[BOB] === "asks") await letIn(discord, alice, BOB);
    await discord.pass(300_000);
    if (newBob.engine.getGroupView(GROUP).state === "lost") void newBob.engine.askToJoin(GROUP);
    await discord.pass(300_000);
    assert.equal(getStates(alice)[BOB], "asks-again");
    await letIn(discord, alice, BOB);
    await discord.pass(300_000);
    await assertSame(discord, alice, newBob);
});

test("a changed key of a 1:1 chat isn't avoided in the group", async () => {
    const { discord, devices } = create(ALICE, BOB);
    const [alice, bob] = devices;
    await discord.connect(alice, bob);
    await startGroup(discord, alice);
    await assertSame(discord, alice, bob);
    bob.isOnline = false;
    // Somebody has his account, and posts an exchange in the group
    const thief = discord.addDevice(BOB);
    void thief.engine.askToJoin(GROUP);
    await discord.pass(300_000);
    assert.equal(getStates(alice)[BOB], "asks-again");
    const secret = await discord.say(alice, GROUP, "secret");
    assert.equal(discord.see(thief, GROUP, secret), "missing");
});

test("ignored people aren't shown, and others can still let them in", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob] = devices;
    await startGroup(discord, alice, bob);
    assert.deepEqual([alice, bob].map(({ engine }) => engine.getAttention(GROUP).count), [1, 1]);
    await alice.engine.ignore(GROUP, CAROL);
    assert.deepEqual([alice, bob].map(({ engine }) => engine.getAttention(GROUP).count), [0, 1]);
    assert.equal(getStates(alice)[CAROL], "ignored");
    await alice.restart();
    assert.equal(alice.engine.getAttention(GROUP).count, 0);
    await letIn(discord, bob, CAROL);
    await discord.pass();
    assert.equal(bob.engine.getAttention(GROUP).count, 0);
    await assertSame(discord, ...devices);
});

test("nobody asks in a group where they turned encryption off", async () => {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = [ALICE, BOB];
    let isOff = true;
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB, { isOff: () => isOff })];
    await startGroup(discord, alice);
    assert.equal(count(discord, Type.Join), 0);
    isOff = false;
    void bob.engine.sync(GROUP);
    await discord.pass();
    assert.equal(count(discord, Type.Join), 1);
});

test("a restart at any point of letting somebody in", async () => {
    for (let point = 0; point < 16; point++) {
        for (const who of [0, 1, 2]) {
            const { discord, devices } = create(ALICE, BOB, CAROL);
            const [alice, bob, carol] = devices;
            await startGroup(discord, alice, bob);
            await discord.say(bob, GROUP, "old");
            void alice.engine.letIn(GROUP, CAROL, true).catch(() => { });
            await discord.pass(point * 400);
            void devices[who].restart();
            await discord.pass(300_000);
            // A restart before anything was saved means that the tap is lost, like when the menu is still loading
            if (getStates(alice)[CAROL] === "asks") await letIn(discord, alice, CAROL, true);
            await discord.pass(300_000);
            await assertSame(discord, alice, bob, carol);
            assert(getGroup(carol).keys.some(({ sharedBy }) => sharedBy === ALICE), `no history after ${point * 400} ms`);
        }
    }
});

test("keys from before stay readable, and everybody with a copy is in", async () => {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = [ALICE, BOB, CAROL];
    const secret = new Uint8Array(32).fill(7);
    const keyId = "0123456789abcdef";
    const old = { keys: [{ epoch: 3, keyId, secret, until: 0 }], made: [], isSecure: true, isStale: false, since: discord.getNow(), messages: 5, state: { epoch: 3, keyId, memberIds: [ALICE, BOB, CAROL], seen: [keyId], session: { epoch: 3, keyId, secret, creatorId: ALICE, memberIds: [ALICE, BOB, CAROL], readerIds: [ALICE, BOB], key: secret, head: new Uint8Array(8), canSend: true } } };
    const record = { posted: {}, requests: {}, secureSince: 1, cursor: "1", group: old } as unknown as ChatRecord;
    const [alice, bob] = [ALICE, BOB].map(id => discord.addDevice(id, {}, undefined, { [GROUP]: record }));
    const carol = discord.addDevice(CAROL);
    await discord.connect(alice, bob);
    const text = encryptText("before", discord.getNow(), { epoch: 3, keyId, secret }, { channelId: GROUP, senderId: ALICE }, createRandom("old"));
    const before = discord.send(GROUP, ALICE, text);
    assert.equal(discord.see(bob, GROUP, before), "before");
    assert.equal(alice.engine.getGroupView(GROUP).state, "in");

    await assertSame(discord, alice, bob);
    assert.equal(discord.see(alice, GROUP, before), "before");
    assert.deepEqual(getGroup(bob).current!.allowedIds, [ALICE, BOB]);
    await discord.pass();
    assert.equal(getStates(alice)[CAROL], "asks");
    await letIn(discord, alice, CAROL, true);
    await discord.pass();
    assert.equal(discord.see(carol, GROUP, before), "before");
});

test("a group that was encrypted long ago is found when it is opened", async () => {
    const { discord, devices } = create(ALICE, BOB);
    const [alice, bob] = devices;
    await only(discord, devices, alice);
    await startGroup(discord, alice);
    await discord.pass(40 * 24 * 60 * 60 * 1000);
    await only(discord, devices, alice, bob);
    assert.equal(bob.engine.isSecure(GROUP), false);
    bob.engine.onShown(GROUP, discord.channels[GROUP].log);
    assert.equal(await discord.say(bob, GROUP, "x"), "not-let-in");
});

test("old types of group keys are ignored", async () => {
    const { discord, devices } = create(ALICE, BOB);
    const [alice, bob] = devices;
    await startGroup(discord, alice, bob);
    const before = getKeyId(alice);
    const key = fromBase64(discord.channels[GROUP].log.find(({ text }) => parse(text)?.type === Type.GroupKey)!.text);
    for (const type of [0x20, 0x21]) {
        const old = new Uint8Array(key);
        old[6] = type;
        discord.send(GROUP, BOB, toText(old));
    }
    await discord.pass();
    assert.equal(getKeyId(alice), before);
    await assertSame(discord, ...devices);
});

test("a group of five, where everybody meets everybody in the end", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL, DAVE, ERIN);
    const [alice, bob, carol, dave] = devices;
    await startGroup(discord, alice, bob, carol);
    await letIn(discord, bob, DAVE);
    await discord.pass();
    await letIn(discord, dave, ERIN, true);
    await discord.pass(300_000);
    await assertSame(discord, ...devices);
    for (let i = 0; i < 3; i++) for (const device of devices) {
        await discord.say(device, GROUP, "x");
        await discord.pass(60_000);
    }
    for (const device of devices) assert.equal(Object.values(getGroup(device).pairs).filter(({ dm }) => dm.session).length, 4, names[device.userId]);
    await discord.pass(ROTATE_AFTER_MS);
    await assertSame(discord, ...devices);
    withoutErrors(...devices);
});

test("somebody who can't read anything anymore starts again, and others can join that", async () => {
    const { discord, devices: [alice, bob, carol] } = create(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob);
    alice.isOnline = bob.isOnline = false;
    void carol.engine.onConnected();
    const starting = carol.engine.start(GROUP);
    await discord.pass();
    await starting;
    assert.equal(carol.engine.getGroupView(GROUP).state, "in");
    alice.isOnline = bob.isOnline = true;
    void alice.engine.onConnected();
    void bob.engine.onConnected();
    await discord.pass();
    // Nobody is moved over there without a tap
    const secret = await discord.say(alice, GROUP, "secret");
    assert.equal(discord.see(bob, GROUP, secret), "secret");
    assert.equal(discord.see(carol, GROUP, secret), "missing");
    void bob.engine.askToJoin(GROUP);
    await discord.pass();
    await letIn(discord, carol, BOB);
    await discord.pass();
    await assertSame(discord, carol, bob);
});

test("shared history only adds keys for reading", async () => {
    const { discord, devices } = create(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob, carol);
    const before = getGroup(carol).keys.map(({ keyId, secret }) => [keyId, toHex(secret)]);
    const lock = getGroup(alice).pairs[CAROL].dm.session!;
    const evil = new Uint8Array(32).fill(9);
    const fake = [{ epoch: 9, keyId: getKeyId(carol)!, secret: evil, until: 5 }, { epoch: 9, keyId: "00000000000000aa", secret: evil, until: 5 }];
    discord.send(GROUP, ALICE, createHistory(GROUP, ALICE, CAROL, lock, fake, createRandom("h")));
    // As somebody else, and for somebody else
    discord.send(GROUP, BOB, createHistory(GROUP, BOB, CAROL, lock, [{ ...fake[1], keyId: "00000000000000bb" }], createRandom("h2")));
    await discord.pass();
    const after = getGroup(carol).keys;
    assert.deepEqual(after.filter(({ sharedBy }) => !sharedBy).map(({ keyId, secret }) => [keyId, toHex(secret)]), before);
    assert.deepEqual(after.filter(({ sharedBy }) => sharedBy).map(({ keyId, sharedBy }) => [keyId, sharedBy]), [["00000000000000aa", ALICE]]);
    await assertSame(discord, ...devices);
});

test("a wish to join that isn't valid is ignored", async () => {
    const { discord, devices: [alice] } = create(ALICE, BOB);
    await startGroup(discord, alice);
    const asked = getGroup(alice).asked[BOB].hash;
    const { init } = createInit({ channelId: GROUP, userId: BOB, partnerId: ALICE }, undefined, createRandom("x"));
    const broken = createJoin(GROUP, BOB, getKeyId(alice)!, init, {});
    broken[20] ^= 1;
    discord.send(GROUP, BOB, toText(broken));
    discord.send(GROUP, BOB, toText(createJoin(GROUP, BOB, getKeyId(alice)!, init, {}).slice(0, -1)));
    discord.send(GROUP, BOB, createRequest(Wanted.GroupKey, new Uint8Array(8)));
    // From somebody who isn't in the group
    discord.send(GROUP, CAROL, toText(createJoin(GROUP, BOB, getKeyId(alice)!, init, {})));
    await discord.pass();
    assert.equal(getGroup(alice).asked[BOB].hash, asked);
    assert.equal(getGroup(alice).asked[CAROL], undefined);
});

test("the menu knows who wasn't online since they were let in, and letting in is about the wish that the user saw", async () => {
    const { discord, devices } = create(ALICE, BOB);
    const [alice] = devices;
    await startGroup(discord, alice);
    const getBob = () => alice.engine.getGroupView(GROUP).members.find(({ id }) => id === BOB)!;
    const { wish } = getBob();
    assert(wish && getBob().canLetIn && !getBob().isWaiting);
    assert.deepEqual(alice.engine.getAttention(GROUP), { count: 1, hasWarning: false });

    // Another one comes while the user looks at the first one
    const { init } = createInit({ channelId: GROUP, userId: BOB, partnerId: ALICE }, undefined, createRandom("other"));
    discord.send(GROUP, BOB, toText(createJoin(GROUP, BOB, getKeyId(alice)!, init, {})));
    await discord.pass();
    const letting = alice.engine.letIn(GROUP, BOB, false, wish);
    letting.catch(() => { });
    await discord.pass();
    await assert.rejects(letting, /asked again/);
    assert.equal(getStates(alice)[BOB], "asks");

    const second = create(ALICE, BOB);
    const [anna, ben] = second.devices;
    await startGroup(second.discord, anna);
    ben.isOnline = false;
    await letIn(second.discord, anna, BOB);
    const getBen = () => anna.engine.getGroupView(GROUP).members.find(({ id }) => id === BOB)!;
    assert.deepEqual([getBen().state, getBen().isWaiting], ["in", true]);
    assert.deepEqual(anna.engine.getAttention(GROUP), { count: 0, hasWarning: false });
    ben.isOnline = true;
    void ben.engine.onConnected();
    await second.discord.pass();
    assert.deepEqual([getBen().state, getBen().isWaiting], ["in", false]);
});

let current: Discord | undefined;
const runRandom = async (seed: number) => {
    const random = createRandom(`group ${seed}`);
    const next = (max: number) => (random(2)[0] * 256 + random(2)[1]) % max;
    const discord = createDiscord();
    current = discord;
    const channel = discord.channels[GROUP];
    const people = [ALICE, BOB, CAROL, DAVE];
    channel.userIds = [...people, ERIN];
    const devices = channel.userIds.map(id => discord.addDevice(id, {}, `${seed} ${id}`));
    const friends = devices.slice(0, 4);
    // Nobody ever lets her in
    const spy = devices[4];
    const sent: { message: RawMessage; allowedIds: string[]; }[] = [];
    const running: Promise<unknown>[] = [];
    const inGroup = ({ userId }: Device) => channel.userIds.includes(userId);

    const check = () => {
        for (const { message, allowedIds } of sent) for (const reader of devices) {
            const result = reader.engine.read(GROUP, message, discord.getNow());
            if (result?.kind !== "text") continue;
            assert(reader !== spy, "Somebody who wasn't let in can read");
            assert(allowedIds.includes(reader.userId) || result.sharedBy, `${names[reader.userId]} reads what wasn't for them`);
        }
    };
    const say = async (device: Device) => {
        device.engine.onShown(GROUP, channel.log.slice(-50));
        const wasSecure = device.engine.isSecure(GROUP);
        const message = await discord.say(device, GROUP, "x").catch(error => `failed: ${error.message}`);
        assert(!wasSecure || message !== "plain", "Sent without a key");
        if (typeof message === "object") {
            const allowedIds = discord.allowed.get(message.id);
            assert(allowedIds, "Sent with a key that isn't the current one");
            assert(allowedIds.every(id => channel.userIds.includes(id)), "Somebody who left gets the key");
            sent.push({ message, allowedIds });
        }
        return message;
    };

    if (next(2)) await discord.connect(friends[0], friends[1]);
    if (next(3) === 0) await discord.connect(friends[1], friends[2]);
    for (let i = 20 + next(40); i > 0; i--) {
        const device = friends[next(4)];
        const other = friends[next(4)];
        const canAct = device.isOnline && inGroup(device);
        switch (next(10)) {
            case 0: if (canAct && !device.engine.isSecure(GROUP)) running.push(device.engine.start(GROUP)); break;
            case 1:
                device.isOnline = !device.isOnline;
                if (device.isOnline) void (next(2) ? device.restart() : device.engine.onConnected());
                break;
            case 2: if (device.isOnline) void device.restart(); break;
            case 3: {
                const message = channel.log.at(-1 - next(4));
                if (message && devices.every(({ isOnline }) => isOnline)) discord.remove(GROUP, message.id);
                break;
            }
            case 4: await discord.pass(next(2) ? next(86_400_000) : ROTATE_AFTER_MS); break;
            case 5: {
                // Somebody leaves or comes back. Everybody else sees that
                if (next(3) || !inGroup(other) && !devices.some(inGroup)) break;
                channel.userIds = inGroup(other) ? channel.userIds.filter(id => id !== other.userId) : [...channel.userIds, other.userId];
                break;
            }
            case 6: if (canAct && other !== device) running.push(device.engine.removeMember(GROUP, other.userId)); break;
            case 7:
            case 8: if (canAct && getStates(device)[other.userId]?.startsWith("asks")) running.push(device.engine.letIn(GROUP, other.userId, next(2) === 0)); break;
            default: if (canAct) await say(device);
        }
        running.forEach(promise => promise.catch(() => { }));
        await discord.pass(next(3000));
        check();
    }

    channel.userIds = [...people, ERIN];
    devices.forEach(device => { device.isOnline = true; });
    for (let round = 0; round < 8; round++) {
        devices.forEach(({ engine }) => void engine.onConnected());
        // There is a limit for answers per day
        await discord.pass(86_400_000);
        // Also if only some saw a key before it was deleted
        void friends.find(({ engine }) => !engine.isSecure(GROUP))?.engine.start(GROUP).catch(() => { });
        await discord.pass();
        for (const device of friends) {
            await say(device);
            await discord.pass(70_000);
            const { state, otherId } = device.engine.getGroupView(GROUP);
            // Two groups of people that don't know each other's keys
            const isOther = otherId && device !== friends[round % 4];
            if (isOther || ["out", "removed", "lost"].includes(state)) void device.engine.askToJoin(GROUP).catch(() => { });
            await discord.pass(5000);
            const member = friends.find(({ userId }) => getStates(device)[userId]?.startsWith("asks"));
            if (member && state === "in") void device.engine.letIn(GROUP, member.userId, false).catch(() => { });
            await discord.pass(70_000);
            // A warning needs an answer
            for (const { userId } of friends) {
                const { exchange } = device.engine.getGroupView(GROUP).members.find(({ id }) => id === userId) ?? {};
                if (exchange?.dm.offer) void device.engine.accept(exchange.channelId, exchange.dm.offer, exchange.partnerId).catch(() => { });
            }
            await discord.pass(5000);
        }
    }
    const last: RawMessage[] = [];
    for (const device of friends) {
        const message = await say(device);
        assert(typeof message === "object", `${names[device.userId]}: ${message}`);
        await discord.pass(60_000);
        last.push(message);
    }
    check();
    for (const reader of friends) for (const message of last) assert.equal(discord.see(reader, GROUP, message), "x", `${names[reader.userId]} can't read ${names[message.senderId]}`);
    assert.equal(new Set(friends.map(getKeyId)).size, 1);
};

test("random groups", { timeout: 300_000 }, async () => {
    const end = Date.now() + Number(process.env.SECONDS ?? 3) * 1000;
    const first = Number(process.env.SEED ?? 1);
    let seed = first;
    for (; Date.now() < end; seed++) {
        try {
            await runRandom(seed);
        } catch (error) {
            if (process.env.SHOW && current) show(current, -Number(process.env.SHOW));
            throw new Error(`Seed ${seed}: ${(error as Error).stack}`);
        }
    }
    console.log(`${seed - first} random group runs`);
});
