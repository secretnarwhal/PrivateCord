/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Who is in follows only from the chat, so every device that reads the same messages knows the same

import assert from "node:assert/strict";
import { test } from "node:test";

import { askToJoin, assertSecret, forgeAnswer, forgeJoin, forgeKey, getCurrent, getList, getLog, getPairKey, getWarnings, say } from "./attacker";
import { createRandom } from "./createVectors";
import { ROTATE_AFTER_MS } from "./dm";
import { ChatRecord } from "./engine";
import { createGroupKey, createPair, readGroupKey } from "./group";
import { createInit } from "./handshake";
import { parse, Type } from "./messages";
import { toRaw } from "./raw";
import { ALICE, BOB, CAROL, createDiscord, createGroup, DAVE, Device, Discord, ERIN, getGroup, getStates, GROUP, letIn, link, only, removeMember, startGroup } from "./simulation";
import { describeGroup, describeMember } from "./texts";

const countKeys = (discord: Discord) => discord.channels[GROUP].log.filter(({ text }) => parse(text)?.type === Type.GroupKey).length;
/** They don't do anything from now on, and somebody else uses what their device knew */
const capture = (device: Device) => {
    device.isOnline = false;
    device.engine.stop();
    return getCurrent(device);
};
const leave = (discord: Discord, userId: string, isSilent = false) => {
    if (isSilent) discord.leaveSilently(userId);
    else discord.channels[GROUP].userIds = discord.channels[GROUP].userIds.filter(id => id !== userId);
};
const comeBack = (discord: Discord, userId: string) => { discord.channels[GROUP].userIds = [...discord.channels[GROUP].userIds, userId]; };
const connect = async (discord: Discord, device: Device, ms?: number) => {
    device.isOnline = true;
    void device.engine.onConnected();
    await discord.pass(ms);
};
const getMember = (device: Device, memberId: string) => device.engine.getGroupView(GROUP).members.find(({ id }) => id === memberId)!;

test("somebody who left and came back can't take a newcomer with them", async () => {
    for (const isSilent of [false, true]) {
        const { discord, devices: [alice, bob, dave] } = createGroup(ALICE, BOB, DAVE);
        await startGroup(discord, alice, bob, dave);
        const old = capture(dave);
        // Nobody is there to make a key without him
        alice.isOnline = bob.isOnline = false;
        leave(discord, DAVE, isSilent);
        comeBack(discord, DAVE);
        comeBack(discord, CAROL);
        const carol = discord.addDevice(CAROL);
        await connect(discord, carol);

        const lock = forgeAnswer(discord, DAVE, CAROL);
        const forged = forgeKey(discord, { as: DAVE, allowedIds: [ALICE, BOB, CAROL], dmKeys: { [CAROL]: lock }, replaces: old });
        await discord.pass();
        assert.equal(getCurrent(carol), undefined);

        await connect(discord, alice);
        await letIn(discord, alice, CAROL);
        await discord.pass();
        await assertSecret(discord, forged, alice, carol);
        await assertSecret(discord, old, alice, carol);
    }
});

test("somebody who left and came back can't take a member who was offline with them", async () => {
    for (const isSilent of [false, true]) {
        const { discord, devices: [alice, bob, dave] } = createGroup(ALICE, BOB, DAVE);
        await startGroup(discord, alice, bob, dave);
        for (const device of [bob, dave]) await say(discord, device);
        await discord.pass();
        const lock = getPairKey(dave, BOB);
        const old = capture(dave);
        alice.isOnline = bob.isOnline = false;
        leave(discord, DAVE, isSilent);
        comeBack(discord, DAVE);
        const forged = forgeKey(discord, { as: DAVE, allowedIds: [ALICE, BOB], dmKeys: { [BOB]: lock }, replaces: old });
        await connect(discord, bob);
        assert.deepEqual(getList(bob), [ALICE, BOB]);
        await connect(discord, alice);
        for (const key of [old, forged]) await assertSecret(discord, key, alice, bob);
    }
});

test("there is a new key right after somebody left, without a message, and only one", async () => {
    for (const isSilent of [false, true]) {
        const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
        await startGroup(discord, alice, bob, carol);
        const before = countKeys(discord);
        leave(discord, CAROL, isSilent);
        // Nothing in the chat says that somebody left silently, so that is found with the next connection
        if (isSilent) await Promise.all([alice, bob].map(device => connect(discord, device)));
        await discord.pass();
        assert.equal(countKeys(discord), before + 1);
        for (const device of [alice, bob]) assert.deepEqual(getList(device), [ALICE, BOB]);
    }
});

test("everybody left and came back, so anybody can start again", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice);
    leave(discord, ALICE);
    comeBack(discord, ALICE);
    await discord.pass();
    assert.equal(alice.engine.getGroupView(GROUP).canStart, true);
    await startGroup(discord, alice);
    for (const device of [bob, carol]) await askToJoin(discord, device, device.engine.getGroupView(GROUP).others[0].id);
    for (const { userId } of [bob, carol]) await letIn(discord, alice, userId);
    await discord.pass();
    for (const device of [alice, bob, carol]) await say(discord, device);
    assert.equal(new Set([alice, bob, carol].map(device => getCurrent(device).keyId)).size, 1);
});

test("somebody who was removed isn't in again because there is a new start", async () => {
    const { discord, devices: [alice, bob, dave] } = createGroup(ALICE, BOB, DAVE);
    await discord.connect(alice, dave);
    await startGroup(discord, alice, bob);
    await removeMember(discord, alice, DAVE);
    await removeMember(discord, bob, ALICE);
    await discord.pass();
    await startGroup(discord, alice);
    assert.deepEqual(getList(alice), [ALICE]);
});

test("somebody is in again if the key without them was deleted", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    carol.isOnline = false;
    leave(discord, CAROL);
    await discord.pass();
    const { id } = getLog(discord, ALICE, Type.GroupKey).at(-1)!;
    comeBack(discord, CAROL);
    discord.remove(GROUP, id);
    await connect(discord, carol);
    await askToJoin(discord, carol);
    await letIn(discord, bob, CAROL);
    await discord.pass();
    assert.equal(carol.engine.getGroupView(GROUP).state, "in");
    await say(discord, carol);
});

test("the client and the servers of Discord describe messages differently", () => {
    const author = { id: ALICE };
    assert.deepEqual(toRaw({ id: "1", author, content: "x", type: 0, mentions: [{ id: BOB }], edited_timestamp: null }), { id: "1", senderId: ALICE, text: "x" });
    assert.deepEqual(toRaw({ id: "1", author, content: "x", edited_timestamp: "2027-01-01T00:00:00Z" }), { id: "1", senderId: ALICE, text: "x", isEdited: true });
    assert.deepEqual(toRaw({ id: "1", author, content: "x", type: 19, editedTimestamp: new Date(0) }), { id: "1", senderId: ALICE, text: "x", isEdited: true });
    for (const type of [1, 2]) for (const mention of [BOB, { id: BOB }]) {
        assert.deepEqual(toRaw({ id: "1", author, content: "", type, mentions: [mention], edited_timestamp: null }), { id: "1", senderId: ALICE, text: "", movedIds: [BOB] });
    }
    // Everybody can write that
    assert.deepEqual(toRaw({ id: "1", author, content: "alice removed bob from the group.", type: 0, mentions: [{ id: BOB }] }).movedIds, undefined);
});

test("an older message doesn't become part of an exchange because it was edited", async () => {
    const { discord, devices: [alice, bob, carol, dave] } = createGroup(ALICE, BOB, CAROL, DAVE);
    await startGroup(discord, alice, bob, carol, dave);
    for (const device of [bob, dave]) await say(discord, device);
    bob.isOnline = false;
    const own = await say(discord, dave);
    const lock = getPairKey(dave, BOB);
    const replaces = getCurrent(dave);
    await removeMember(discord, alice, DAVE);
    capture(dave);
    const memberIds = [ALICE, BOB, CAROL];
    const { session, text } = createGroupKey({ channelId: GROUP, userId: DAVE, memberIds, allowedIds: [BOB], dmKeys: { [BOB]: lock }, replaces }, createRandom("edited"));
    own.text = text;
    await connect(discord, bob);
    assert.equal(getCurrent(bob).keyId, getCurrent(alice).keyId);
    await assertSecret(discord, session, alice, bob, carol);

    // The same in a DM
    await discord.connect(alice, carol);
    const channelId = discord.getDm(ALICE, CAROL);
    const message = await discord.say(carol, channelId, "x");
    assert(typeof message === "object");
    await alice.engine.sync(channelId);
    alice.isOnline = false;
    const later = await discord.say(carol, channelId, "x");
    assert(typeof later === "object");
    later.text = createInit({ channelId, userId: CAROL, partnerId: ALICE }, undefined, createRandom("edited init")).text;
    await connect(discord, alice);
    assert.equal(alice.engine.getRecord(channelId)!.dm!.offer, undefined);
});

test("a newcomer's first message doesn't throw out somebody who was let in again", async () => {
    for (const isRemoved of [false, true]) {
        const { discord, devices: [alice, bob, carol, dave] } = createGroup(ALICE, BOB, CAROL, DAVE);
        carol.isOnline = false;
        await startGroup(discord, alice, bob, dave);
        if (isRemoved) await removeMember(discord, alice, DAVE);
        else leave(discord, DAVE);
        await discord.pass();
        if (!isRemoved) comeBack(discord, DAVE);
        await discord.pass();
        await askToJoin(discord, dave);
        await letIn(discord, alice, DAVE);
        await connect(discord, carol);
        await letIn(discord, alice, CAROL);
        await discord.pass();
        await say(discord, carol);
        await discord.pass();
        for (const device of [alice, bob, carol, dave]) assert.deepEqual(getList(device), [ALICE, BOB, CAROL, DAVE]);
    }
});

test("the user chooses if the search for the start had to stop", async () => {
    const { discord, devices: [alice, bob, erin] } = createGroup(ALICE, BOB, ERIN);
    erin.engine.stop();
    erin.isOnline = false;
    await startGroup(discord, alice, bob);
    for (let i = 0; i < 1000; i++) discord.send(GROUP, ERIN, "spam");
    forgeKey(discord, { as: ERIN, allowedIds: [ALICE, BOB] });
    comeBack(discord, CAROL);
    const carol = discord.addDevice(CAROL);
    await connect(discord, carol);
    const view = carol.engine.getGroupView(GROUP);
    assert.deepEqual([view.state, view.hasAsked, view.hasChat, view.others.length], ["out", false, false, 1]);
    assert.equal(describeGroup(view).title, "Do you want to join this secure chat?");
    // The rows don't say anything about a chat that the user didn't choose yet
    assert.equal(describeMember(getMember(carol, ERIN), view.state, view.hasChat).text, "Has SecureChats");
    await askToJoin(discord, carol, view.others[0].id);
    assert.equal(carol.engine.getGroupView(GROUP).hasAsked, true);
});

test("somebody who was removed can't hide that by deleting who they let in", async () => {
    // wasOut: Alice was removed once before, so Bob knows her
    for (const how of ["delete", "edit"]) for (const isStaying of [false, true]) for (const wasOut of [false, true]) {
        const { discord, devices: [alice, bob, dave] } = createGroup(ALICE, BOB, DAVE);
        await startGroup(discord, dave, bob, ...wasOut ? [alice] : []);
        if (wasOut) {
            await removeMember(discord, dave, ALICE);
            await askToJoin(discord, alice);
        }
        for (const device of [bob, dave]) await say(discord, device);
        bob.isOnline = false;
        await letIn(discord, dave, ALICE);
        await discord.pass();
        await say(discord, alice);
        const added = getLog(discord, DAVE, Type.GroupKey).at(-1)!;
        await removeMember(discord, alice, DAVE);
        await discord.pass();
        const old = capture(dave);
        if (how === "edit") added.text = "x";
        else discord.remove(GROUP, added.id);

        await connect(discord, bob);
        // Dave can also ask to be let in, but he still counts as somebody who can read Bob's chat
        forgeJoin(discord, DAVE, BOB, old.keyId);
        await discord.pass();
        const { state, others, hasChat, memberIds } = bob.engine.getGroupView(GROUP);
        assert.deepEqual([state, hasChat, others.map(({ makerId }) => makerId), getWarnings(bob)], ["choose", false, [ALICE], true]);
        assert(getStates(bob)[DAVE].startsWith("asks") && memberIds.includes(DAVE));
        assert.equal(await discord.say(bob, GROUP, "secret"), "blocked");

        if (isStaying) {
            void bob.engine.stay(GROUP, others.map(({ id }) => id));
            await discord.pass();
            await say(discord, bob);
            // The same person can't ask again
            const { session } = createGroupKey({ channelId: GROUP, userId: ALICE, memberIds: [BOB, DAVE], allowedIds: [BOB], dmKeys: {} }, createRandom("unseen"));
            forgeKey(discord, { as: ALICE, allowedIds: [BOB], replaces: session });
            await discord.pass();
            await say(discord, bob);
            continue;
        }
        await askToJoin(discord, bob, others[0].id);
        await letIn(discord, alice, BOB);
        await discord.pass();
        await assertSecret(discord, old, bob, alice);
        assert.equal(getCurrent(bob).keyId, getCurrent(alice).keyId);
        assert.deepEqual([getStates(bob)[ALICE], getStates(bob)[DAVE]], ["in", "asks-again"]);
    }
});

test("somebody who was removed can't let newcomers into their own chat without a question", async () => {
    const { discord, devices } = createGroup(ALICE, BOB, DAVE);
    const [alice, bob, dave] = devices;
    await only(discord, devices, bob, dave);
    await startGroup(discord, dave);
    await only(discord, devices, alice, dave);
    await askToJoin(discord, alice);
    await letIn(discord, dave, ALICE);
    await discord.pass();
    await say(discord, alice);
    const added = getLog(discord, DAVE, Type.GroupKey).at(-1)!;
    // His device goes on as if nothing happened
    dave.hides = ({ senderId, text }) => senderId === ALICE && parse(text)?.type === Type.GroupKey;
    await removeMember(discord, alice, DAVE);
    await discord.pass();
    discord.remove(GROUP, added.id);

    await only(discord, devices, bob, dave);
    assert.equal(bob.engine.getGroupView(GROUP).state, "out");
    await askToJoin(discord, bob);
    await letIn(discord, dave, BOB);
    await discord.pass();
    const { state, others } = bob.engine.getGroupView(GROUP);
    assert.deepEqual([state, others.map(({ makerId }) => makerId)], ["choose", [ALICE]]);
    assert.equal(await discord.say(bob, GROUP, "secret"), "blocked");

    await only(discord, devices, alice, bob, dave);
    await askToJoin(discord, bob, others[0].id);
    await letIn(discord, alice, BOB);
    await discord.pass();
    const message = await say(discord, bob);
    await discord.pass();
    assert.deepEqual([alice, dave].map(device => discord.see(device, GROUP, message)), ["secret", "missing"]);
});

test("an outsider can ask only once, and somebody who is in both chats answers it", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL, ERIN);
    await startGroup(discord, alice, bob);
    await say(discord, bob);
    const ask = async (i: number) => {
        const { session } = createGroupKey({ channelId: GROUP, userId: ERIN, memberIds: [ALICE, BOB, CAROL], allowedIds: [], dmKeys: {} }, createRandom(`unseen ${i}`));
        const forged = forgeKey(discord, { as: ERIN, allowedIds: [ALICE, BOB, CAROL], replaces: session });
        await discord.pass();
        return forged;
    };
    const first = await ask(0);
    // Nobody who isn't in there is asked
    assert.deepEqual([alice, bob, carol].map(({ engine }) => engine.getGroupView(GROUP).state), ["choose", "choose", "out"]);
    for (const device of [alice, bob]) {
        const answering = device.engine.stay(GROUP, device.engine.getGroupView(GROUP).others.map(({ id }) => id));
        await discord.pass();
        await answering;
    }
    for (let i = 1; i < 4; i++) await ask(i);
    for (const device of [alice, bob]) await assertSecret(discord, first, device);

    // Starting another chat doesn't take back the question
    const missed = createGroupKey({ channelId: GROUP, userId: CAROL, memberIds: [ALICE, BOB, ERIN], allowedIds: [], dmKeys: {} }, createRandom("missed carol")).session;
    for (const replaces of [missed, undefined]) {
        forgeKey(discord, { as: CAROL, allowedIds: [ALICE, BOB], replaces });
        await discord.pass();
        assert.equal(bob.engine.getGroupView(GROUP).state, "choose");
        assert.equal(await discord.say(bob, GROUP, "secret"), "blocked");
    }
    // Alice missed the question of somebody else, and Bob goes on with that chat
    const unseen = createGroupKey({ channelId: GROUP, userId: CAROL, memberIds: [ALICE, BOB, ERIN], allowedIds: [], dmKeys: {} }, createRandom("unseen carol")).session;
    const other = forgeKey(discord, { as: CAROL, allowedIds: [ALICE, BOB], replaces: unseen });
    await discord.pass();
    assert.equal(alice.engine.getGroupView(GROUP).state, "choose");
    forgeKey(discord, { as: BOB, allowedIds: [ALICE, CAROL], replaces: other });
    await discord.pass();
    assert.notEqual(alice.engine.getGroupView(GROUP).state, "choose");
});

test("the phone that somebody replaced doesn't come back with the 1:1 chat", async () => {
    for (const isNew of [true, false]) {
        const { discord, devices: [alice, old] } = createGroup(ALICE, BOB);
        await discord.connect(alice, old);
        await startGroup(discord, alice);
        await say(discord, old);
        old.isOnline = false;
        const phone = discord.addDevice(BOB, {}, "new phone");
        await connect(discord, phone);
        await askToJoin(discord, phone);
        await letIn(discord, alice, BOB);
        await discord.pass();
        await say(discord, phone);

        await discord.pass(ROTATE_AFTER_MS);
        await connect(discord, old);
        await discord.say(old, discord.getDm(ALICE, BOB), "x");
        await discord.pass();
        assert.equal(discord.see(old, GROUP, await say(discord, alice)), "missing");
        const { offer } = getMember(alice, BOB).exchange!.dm;
        assert.equal(offer?.kind, "previous");

        void (isNew ? alice.engine.decline : alice.engine.accept)(GROUP, offer!, BOB);
        await discord.pass();
        const message = await say(discord, alice);
        await discord.pass();
        assert.deepEqual([phone, old].map(device => discord.see(device, GROUP, message)), isNew ? ["secret", "missing"] : ["missing", "secret"]);
        assert.equal(getWarnings(alice), false);
    }
});

test("people who don't exist can't push out who was removed", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    await removeMember(discord, alice, CAROL);
    await discord.pass();
    let replaces = getCurrent(alice);
    for (let i = 0; i < 12; i++) {
        for (const count of [18, 0]) {
            const ids = Array.from({ length: count }, (_, k) => String(200_000_000_000_000_000n + BigInt(i * 20 + k)));
            const made = createGroupKey({ channelId: GROUP, userId: BOB, memberIds: [ALICE, ...ids], allowedIds: [ALICE, ...ids], dmKeys: {}, replaces }, createRandom(`made up ${i} ${count}`));
            replaces = made.session;
            discord.send(GROUP, BOB, made.text);
        }
    }
    await discord.pass();
    assert(CAROL in getGroup(alice).out);
    assert(Object.keys(getGroup(alice).out).length <= 200);
});

test("a key that the user gave up is nothing that somebody can ask with", async () => {
    const { discord, devices: [alice, oldBob] } = createGroup(ALICE, BOB);
    await startGroup(discord, alice, oldBob);
    await say(discord, oldBob);
    const stolen = getPairKey(oldBob, ALICE).keyId;
    oldBob.isOnline = false;
    const newBob = discord.addDevice(BOB, {}, "new device");
    await connect(discord, newBob);
    await askToJoin(discord, newBob);
    newBob.isOnline = false;
    await letIn(discord, alice, BOB);
    await discord.pass();

    await connect(discord, oldBob, 2 * 60 * 60 * 1000);
    for (let i = 0; i < 2; i++) {
        await askToJoin(discord, oldBob);
        assert.equal(getStates(alice)[BOB], i ? "in" : "asks-again");
        assert.equal(getMember(alice, BOB).exchange!.dm.offer, undefined);
        void alice.engine.ignore(GROUP, BOB);
        await discord.pass(2 * 60 * 60 * 1000);
    }
    await letIn(discord, alice, BOB);
    assert.notEqual(getPairKey(alice, BOB).keyId, stolen);
});

test("a repeated message doesn't cause a warning", async () => {
    const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob);
    await say(discord, bob);
    await discord.pass();
    await letIn(discord, bob, CAROL);
    await discord.pass();
    const old = getLog(discord, BOB, Type.GroupKey).at(-1)!;
    bob.isOnline = false;
    const read = forgeJoin(discord, BOB, ALICE);
    await discord.pass();
    await letIn(discord, alice, BOB);
    const { key } = read();
    discord.send(GROUP, BOB, old.text);
    await discord.pass();
    assert.equal(getWarnings(alice), false);
    assert.equal(getPairKey(alice, BOB).keyId, key.keyId);
});

test("there are no proofs while somebody who left has the key", async () => {
    const { discord, devices: [alice, bob, carol, dave] } = createGroup(ALICE, BOB, CAROL, DAVE);
    await startGroup(discord, alice, bob, dave);
    await say(discord, bob);
    await discord.pass();
    await letIn(discord, bob, CAROL);
    // Alice has no key with Carol yet
    carol.isOnline = bob.isOnline = false;
    await discord.pass();
    const known = capture(dave);
    leave(discord, DAVE);
    const { init } = createInit({ channelId: GROUP, userId: CAROL, partnerId: ALICE }, undefined, createRandom("proof"));
    discord.send(GROUP, CAROL, createPair(CAROL, ALICE, init, known));
    await discord.pass(1500);
    assert.deepEqual(getGroup(alice).proofKeys.includes(known.keyId), false);
    await discord.pass(600_000);
    assert.equal(getGroup(alice).pairs[CAROL]?.dm.session, undefined);
    assert.equal(Object.keys(getGroup(alice).pairs[CAROL]?.dm.replies ?? {}).length, 0);
});

test("somebody who left a group of version 1.1 isn't in because they came back", async () => {
    for (const isBefore of [false, true]) {
        const discord = createDiscord();
        discord.channels[GROUP].userIds = [ALICE, BOB, DAVE];
        const getDisk = (): Record<string, unknown> => ({ [GROUP]: { cursor: discord.send(GROUP, ALICE, "hello").id, posted: {}, requests: {}, group: { isSecure: true, keys: [], state: { seen: [], session: { readerIds: [ALICE, BOB, DAVE] } } } } });
        const people = [ALICE, BOB, DAVE].map(id => discord.addDevice(id));
        const [oldAlice, oldBob, dave] = people;
        await discord.connect(oldAlice, dave);
        await discord.connect(oldAlice, oldBob);
        const lock = dave.engine.getRecord(discord.getDm(ALICE, DAVE))!.dm!.session!;
        for (const device of [oldAlice, oldBob]) {
            device.isOnline = false;
            device.engine.stop();
        }
        dave.isOnline = false;
        const move = () => {
            leave(discord, DAVE);
            comeBack(discord, DAVE);
        };
        // Also if that was before the update
        if (isBefore) move();
        const [alice, bob] = [oldAlice, oldBob].map(({ userId, disk }) => discord.addDevice(userId, {}, `new ${userId}`, { ...disk, ...getDisk() }));
        for (const device of [alice, bob]) void device.engine.sync(GROUP);
        if (!isBefore) move();
        await discord.pass();
        const forged = forgeKey(discord, { as: DAVE, allowedIds: [ALICE, BOB], dmKeys: { [ALICE]: lock } });
        await discord.pass();
        await assertSecret(discord, forged, alice);
        assert.deepEqual(getList(alice), [ALICE, BOB]);
    }
});

test("if nobody has the key anymore, somebody can start again after a day", async () => {
    const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB);
    await startGroup(discord, alice, bob);
    await say(discord, bob);
    for (const device of [alice, bob]) capture(device);
    const [newAlice, newBob] = [ALICE, BOB].map(id => discord.addDevice(id, {}, `new ${id}`));
    for (const device of [newAlice, newBob]) {
        await connect(discord, device);
        await askToJoin(discord, device);
    }
    assert.equal(newAlice.engine.getGroupView(GROUP).canStart, false);
    await discord.pass(24 * 60 * 60 * 1000);
    assert.equal(newAlice.engine.getGroupView(GROUP).canStart, true);
    await startGroup(discord, newAlice);
    // He asked already
    await letIn(discord, newAlice, BOB);
    await discord.pass();
    for (const device of [newAlice, newBob]) await say(discord, device);
    assert.equal(getCurrent(newAlice).keyId, getCurrent(newBob).keyId);
});

test("letting in somebody who is on the list already is a new decision for everybody", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    for (const device of [bob, carol]) await say(discord, device);
    await discord.pass(600_000);
    const old = capture(bob);
    const before = getLog(discord, ALICE, Type.GroupKey).length;
    const other = discord.addDevice(BOB, {}, "new device");
    await connect(discord, other);
    await askToJoin(discord, other);
    await letIn(discord, alice, BOB);
    await discord.pass();
    const lists = getLog(discord, ALICE, Type.GroupKey).slice(before).map(({ text }) => readGroupKey(parse(text)!.bytes, Type.GroupKey, GROUP, ALICE).allowedIds);
    assert.deepEqual(lists, [[ALICE, CAROL], [ALICE, BOB, CAROL]]);
    for (const device of [alice, carol, other]) await say(discord, device);
    await assertSecret(discord, old, alice, carol);
});

test("a real wish to join takes the place of a fake one", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    await say(discord, bob);
    await discord.pass(600_000);
    forgeJoin(discord, BOB, ALICE);
    await discord.pass();
    assert.equal(getStates(alice)[BOB], "asks-again");
    await removeMember(discord, carol, BOB);
    await discord.pass(2 * 60 * 60 * 1000);
    await askToJoin(discord, bob);
    assert.equal(getStates(alice)[BOB], "asks");
    await letIn(discord, alice, BOB);
    await discord.pass();
    await say(discord, bob);
});

test("nobody starts a chat next to one that they are in", async () => {
    const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB);
    await startGroup(discord, alice, bob);
    for (let i = 0; i < 1000; i++) discord.send(GROUP, ALICE, "hello");
    await discord.pass(ROTATE_AFTER_MS);
    await say(discord, alice);
    bob.isOnline = false;
    const other = discord.addDevice(BOB, {}, "new device");
    await connect(discord, other);
    const view = other.engine.getGroupView(GROUP);
    assert.deepEqual([view.state, view.canStart, view.others.length], ["out", false, 1]);
    await Promise.all([assert.rejects(other.engine.start(GROUP)), discord.pass()]);
    await askToJoin(discord, other, view.others[0].id);
    await letIn(discord, alice, BOB);
    await discord.pass();
    await say(discord, other);
});

test("the menu only says what this device knows", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL, ERIN);
    await startGroup(discord, alice, bob, carol);
    await say(discord, alice);
    await discord.pass();
    forgeKey(discord, { as: ALICE, allowedIds: [BOB, ERIN], replaces: getCurrent(alice) });
    await discord.pass(5000);
    const { state } = bob.engine.getGroupView(GROUP);
    assert.deepEqual([state, getStates(bob)[ALICE], getStates(bob)[ERIN]], ["no-copy", "in", "listed"]);
    assert.equal(describeMember(getMember(bob, ERIN), state).text, "Should be able to read this chat");
});

test("somebody who was let in by others isn't connected with the user yet", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob);
    await say(discord, bob);
    await discord.pass();
    carol.isOnline = false;
    await letIn(discord, bob, CAROL);
    await discord.pass();
    assert.equal(describeMember(getMember(alice, CAROL), "in").text, "Let in, but not connected with you yet");
    await connect(discord, carol, 600_000);
    for (const device of [alice, carol]) await say(discord, device);
    await discord.pass(600_000);
    assert.equal(describeMember(getMember(alice, CAROL), "in").text, "Can read this chat");
});

test("a device that was installed again finds a chat behind many unencrypted messages before it sends", async () => {
    const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB, ERIN);
    await startGroup(discord, alice, bob);
    await say(discord, alice);
    for (let i = 0; i < 300; i++) discord.send(GROUP, ERIN, "hello");
    bob.isOnline = false;
    let count = 0;
    const other = discord.addDevice(BOB, {}, "new device");
    await connect(discord, other);
    assert.notEqual(await discord.say(other, GROUP, "x"), "plain");
    assert.equal(other.engine.isSecure(GROUP), true);

    // It looks only once if there is nothing, also after a restart
    const empty = createGroup(ALICE);
    for (let i = 0; i < 500; i++) empty.discord.send(GROUP, ALICE, "hello");
    const fetch = async (_: string, after: string | undefined, limit: number, before?: string) => {
        count++;
        return empty.discord.channels[GROUP].log.filter(({ id }) => (!after || BigInt(id) > BigInt(after)) && (!before || BigInt(id) < BigInt(before))).slice(-limit).reverse();
    };
    const device = empty.discord.addDevice(ALICE, { fetch }, "new device");
    const counts: number[] = [];
    for (const isRestarted of [false, false, true]) {
        if (isRestarted) await device.restart();
        count = 0;
        assert.equal(await empty.discord.say(device, GROUP, "x"), "plain");
        counts.push(count);
    }
    assert(counts[0] >= 5 && counts[1] <= 1 && counts[2] <= 2, `${counts} requests`);
});

test("an exchange that somebody finishes by letting the user in keeps what was before it", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    await discord.pass();
    const before = getPairKey(bob, ALICE).keyId;
    await removeMember(discord, alice, BOB);
    // The key with Alice was given up, for example because somebody else had it
    const { group } = bob.disk[GROUP] as ChatRecord;
    const { dm } = group!.pairs[ALICE];
    group!.pairs[ALICE].dm = { ...dm, session: undefined, history: [{ ...dm.session!, previous: "0", until: 0, isRevoked: true }, ...dm.history] };
    await Promise.all([bob.restart(), discord.pass()]);
    await askToJoin(discord, bob);
    await letIn(discord, alice, BOB);
    await discord.pass();
    assert.equal(bob.engine.getGroupView(GROUP).state, "in");
    assert.deepEqual(getGroup(bob).pairs[ALICE].dm.history.map(({ keyId, isRevoked }) => [keyId, isRevoked])[0], [before, true]);
});

test("another device of the user doesn't change who somebody is without a warning", async () => {
    const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB);
    await startGroup(discord, alice, bob);
    await say(discord, bob);
    await discord.pass(600_000);
    const phone = discord.addDevice(ALICE, {}, "phone");
    await link(discord, alice, phone);
    await say(discord, alice);
    void alice.engine.verify(GROUP, getPairKey(alice, BOB).keyId, BOB);
    await discord.pass();
    assert.deepEqual([alice, phone].map(device => getStates(device)[BOB]), ["verified", "verified"]);

    bob.isOnline = false;
    await removeMember(discord, phone, BOB);
    const other = discord.addDevice(BOB, {}, "new device");
    await connect(discord, other);
    await askToJoin(discord, other);
    other.isOnline = false;
    await letIn(discord, phone, BOB);
    await discord.pass();
    assert.deepEqual([alice, phone].map(device => getStates(device)[BOB]), ["in", "in"]);
    assert.equal(getMember(alice, BOB).exchange!.dm.offer?.kind, "device");
});
