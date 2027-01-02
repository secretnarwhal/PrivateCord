/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// What outsiders, removed members and a Discord that lies can't do in a group

import assert from "node:assert/strict";
import { test } from "node:test";

import { askToJoin, assertSecret, forgeAnswer, forgeJoin, forgeKey, getCurrent, getList, getLog, getPairKey, getWarnings, readWith, say } from "./attacker";
import { createRandom } from "./createVectors";
import { EntryKind, finishBackup, openBackup, startBackup } from "./devices";
import { DmState, getLockKey, ROTATE_AFTER_MS, start } from "./dm";
import { ChatRecord } from "./engine";
import { createHistory, createJoin, readGroupKey } from "./group";
import { createInit } from "./handshake";
import { parse, toText, Type } from "./messages";
import { ALICE, BOB, CAROL, createDiscord, createGroup, DAVE, Device, Discord, ERIN, getGroup, getStates, GROUP, letIn, link, only, removeMember, startGroup } from "./simulation";

test("a group key that Discord shows as the user's own doesn't count", async () => {
    for (const hasDm of [false, true]) {
        const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
        if (hasDm) await discord.connect(alice, carol);
        await startGroup(discord, alice, bob, ...hasDm ? [] : [carol]);
        const stolen = hasDm ? carol.engine.getRecord(discord.getDm(ALICE, CAROL))!.dm!.session! : getPairKey(carol, ALICE);
        await removeMember(discord, alice, CAROL);
        await discord.pass();
        carol.isOnline = false;
        const forged = forgeKey(discord, { as: ALICE, allowedIds: [BOB, CAROL], dmKeys: { [CAROL]: stolen }, replaces: getCurrent(alice) });
        await discord.pass(300_000);
        await assertSecret(discord, forged, alice, bob);
        assert.deepEqual([alice, bob].map(getList), [[ALICE, BOB], [ALICE, BOB]]);
        assert.equal(getCurrent(alice).keyId, getCurrent(bob).keyId);
    }
});

/** Carol was in with the first key, and Alice's decision to remove her is finished */
const withOldKey = async () => {
    const { discord, devices } = createGroup(ALICE, BOB, CAROL, DAVE, ERIN);
    const [alice, bob, carol] = devices;
    devices[4].isOnline = false;
    await startGroup(discord, alice, bob, carol);
    const key = getCurrent(carol);
    const message = getLog(discord, ALICE, Type.GroupKey).at(-1)!;
    await removeMember(discord, alice, CAROL);
    await discord.pass(300_000);
    await letIn(discord, bob, DAVE);
    await discord.pass(300_000);
    carol.isOnline = false;
    return { discord, alice, bob, key, message };
};

test("a replaced key never comes back, no matter how many keys an outsider makes", async () => {
    const { discord, alice, bob, key, message } = await withOldKey();
    for (let i = 0; i < 505; i++) forgeKey(discord, { as: ERIN, allowedIds: [] });
    await discord.pass();
    discord.send(GROUP, ALICE, message.text);
    await discord.pass();
    await assertSecret(discord, key, alice, bob);
    assert.equal(getGroup(alice).seen.length < 10, true);
});

test("a device that was just linked doesn't go back to a replaced key", async () => {
    const { discord, bob, key, message } = await withOldKey();
    const phone = discord.addDevice(BOB);
    await link(discord, bob, phone, 20_000);
    bob.isOnline = false;
    discord.send(GROUP, ALICE, message.text);
    // An older message for linked devices doesn't help either
    for (const { text } of getLog(discord, BOB, Type.Devices)) discord.send(GROUP, BOB, text);
    await discord.pass();
    assert.notEqual(getCurrent(phone)?.keyId, key.keyId);
    await discord.say(phone, GROUP, "x").then(message => assert(typeof message === "string" || readWith(key, message) === undefined));
});

test("somebody who was removed can't make a key for a member that waits for a copy of the one without them", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob);
    await letIn(discord, bob, CAROL);
    await discord.pass(60_000);
    assert.equal(getGroup(carol).pairs[ALICE]?.dm.session, undefined);
    await removeMember(discord, alice, BOB);
    bob.isOnline = false;
    const { next } = getGroup(carol);
    assert.deepEqual(next!.allowedIds, [ALICE, CAROL]);
    const forged = forgeKey(discord, { as: BOB, allowedIds: [ALICE, CAROL], dmKeys: { [CAROL]: getPairKey(bob, CAROL) }, replaces: next });
    await discord.pass(3000);
    assert.equal(getGroup(carol).next!.keyId, next!.keyId);
    const message = await discord.say(carol, GROUP, "secret");
    assert(typeof message === "string" || readWith(forged, message) === undefined);
});

test("somebody who was removed is only let in by who is in now", async () => {
    // By an outsider, and by somebody who was removed after they asked
    for (const isOutsider of [true, false]) {
        const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL, DAVE);
        await startGroup(discord, alice, bob, carol);
        for (const device of [bob, carol]) await discord.say(device, GROUP, "x");
        await discord.pass(600_000);
        await removeMember(discord, alice, CAROL);
        const attacker = isOutsider ? DAVE : BOB;
        if (isOutsider) {
            discord.devices[3].isOnline = false;
            forgeKey(discord, { as: DAVE, allowedIds: [], replaces: getCurrent(alice) });
            await discord.pass();
        }
        await askToJoin(discord, carol);
        if (!isOutsider) {
            bob.isOnline = false;
            await removeMember(discord, alice, BOB);
            await discord.pass();
        }
        const key = isOutsider ? forgeAnswer(discord, DAVE, CAROL) : getPairKey(bob, CAROL);
        const forged = forgeKey(discord, { as: attacker, allowedIds: [ALICE, BOB, CAROL], dmKeys: { [CAROL]: key }, replaces: getCurrent(alice) });
        await discord.pass();
        assert.equal(getGroup(carol).current, undefined);
        assert.equal(await discord.say(carol, GROUP, "x"), "not-let-in");
        // At most it is there to choose, with who says so
        const others = carol.engine.getGroupView(GROUP).others.map(({ id, makerId }) => [id, makerId]);
        assert.deepEqual(others, isOutsider ? [[forged.keyId, DAVE]] : []);
    }
});

test("joining another chat is about the one that the user saw", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    bob.isOnline = false;
    await startGroup(discord, alice);
    const first = forgeKey(discord, { as: BOB, allowedIds: [CAROL] });
    await discord.pass();
    assert.deepEqual(carol.engine.getGroupView(GROUP).others, [{ id: first.keyId, makerId: BOB, memberIds: [BOB, CAROL] }]);
    forgeKey(discord, { as: BOB, allowedIds: [CAROL] });
    await discord.pass();
    await assert.rejects(askToJoin(discord, carol, first.keyId), /changed in the meantime/);
    assert.deepEqual(getGroup(carol).next!.allowedIds, [ALICE]);
});

test("a newcomer finds the chat that is used, even if it started long ago", async () => {
    for (const isKeyFirst of [true, false]) {
        const { discord, devices } = createGroup(ALICE, BOB, CAROL, DAVE);
        const [alice, bob, carol] = devices;
        await only(discord, devices, alice, bob);
        await startGroup(discord, alice, bob);
        for (let i = 0; i < 110; i++) await say(discord, alice, `m${i}`);
        if (isKeyFirst) forgeKey(discord, { as: DAVE, allowedIds: [] });
        await only(discord, devices, alice, bob, carol);
        if (!isKeyFirst) forgeKey(discord, { as: DAVE, allowedIds: [] });
        await discord.pass();
        assert.deepEqual(getGroup(carol).next!.allowedIds, [ALICE, BOB]);
        const key = forgeAnswer(discord, DAVE, CAROL);
        const forged = forgeKey(discord, { as: DAVE, allowedIds: [ALICE, BOB, CAROL], dmKeys: { [CAROL]: key }, replaces: getCurrent(alice) });
        await discord.pass();
        assert.equal(getGroup(carol).current, undefined);
        await letIn(discord, alice, CAROL);
        await discord.pass();
        await assertSecret(discord, forged, alice, bob, carol);
        assert.equal(getCurrent(carol).keyId, getCurrent(alice).keyId);
    }
});

test("a newcomer chooses if it isn't clear which chat is used", async () => {
    // The start is too long ago, was deleted, or somebody else has another chat
    for (const reason of ["long ago", "deleted", "rival"]) {
        const { discord, devices } = createGroup(ALICE, BOB, CAROL, DAVE);
        const [alice, bob, carol] = devices;
        await only(discord, devices, alice, bob);
        await startGroup(discord, alice, bob);
        const { log } = discord.channels[GROUP];
        const text = await say(discord, alice, "x");
        if (reason === "long ago") {
            for (let i = 0; i < 1000; i++) discord.send(GROUP, ALICE, "plain");
            log.push({ ...text, id: String(BigInt(log.at(-1)!.id) + 1n) });
        }
        if (reason === "deleted") log.splice(log.findIndex(message => parse(message.text)?.type === Type.GroupKey), 1);
        if (reason === "rival") forgeKey(discord, { as: DAVE, allowedIds: [], replaces: { epoch: 3, keyId: "1".repeat(16) } });
        await only(discord, devices, alice, bob, carol);
        carol.engine.onShown(GROUP, log.slice(-50));
        await discord.pass();
        const view = carol.engine.getGroupView(GROUP);
        assert.deepEqual([view.state, view.hasChat, view.hasAsked, getLog(discord, CAROL, Type.Join).length], ["out", false, false, 0], reason);
        assert.equal(await discord.say(carol, GROUP, "x"), "not-let-in");

        // Dave's chat could be what theirs became, so they are asked once
        for (const { engine } of [alice, bob]) {
            const { state, others } = engine.getGroupView(GROUP);
            assert.equal(state, reason === "rival" ? "choose" : "in");
            void engine.stay(GROUP, others.map(({ id }) => id));
        }
        // The next key shows a chat to choose
        await discord.pass(ROTATE_AFTER_MS);
        await say(discord, alice);
        await discord.pass();
        const other = carol.engine.getGroupView(GROUP).others.find(({ makerId }) => makerId === ALICE)!;
        assert.deepEqual(other.memberIds, [ALICE, BOB]);
        await askToJoin(discord, carol, other.id);
        await letIn(discord, alice, CAROL);
        await discord.pass();
        assert.equal(getCurrent(carol).keyId, getCurrent(alice).keyId, reason);
    }
});

test("Discord can't answer a wish to join as somebody who never let the user in", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob);
    bob.isOnline = false;
    const first = forgeAnswer(discord, BOB, CAROL);
    await letIn(discord, alice, CAROL);
    await discord.pass();
    const keys = [first, forgeAnswer(discord, BOB, CAROL)];
    await discord.pass(ROTATE_AFTER_MS);
    await say(discord, carol);
    await discord.pass();
    // Her key has no copy for him, because they never met
    const copies = readGroupKey(parse(getLog(discord, CAROL, Type.GroupKey).at(-1)!.text)!.bytes, Type.GroupKey, GROUP, CAROL).wraps;
    assert.deepEqual(copies.map(({ recipientId }) => recipientId), [ALICE]);
    assert(keys.every(({ keyId }) => getGroup(carol).pairs[BOB].dm.session?.keyId !== keyId));
    bob.isOnline = true;
    void bob.engine.onConnected();
    await discord.pass(600_000);
    assert.equal(getCurrent(bob).keyId, getCurrent(carol).keyId);
    assert.equal(getPairKey(bob, CAROL).keyId, getPairKey(carol, BOB).keyId);
});

test("a second answer never replaces the key with somebody who let the user in", async () => {
    const { discord, devices } = createGroup(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob);
    await only(discord, devices, alice);
    await letIn(discord, alice, CAROL);
    await discord.pass(20_000);
    const forged = forgeAnswer(discord, ALICE, CAROL);
    await only(discord, devices, carol);
    assert.equal(getCurrent(carol).keyId, getCurrent(alice).keyId);
    assert.notEqual(getPairKey(carol, ALICE).keyId, forged.keyId);
    await only(discord, devices, alice, carol);
    await discord.pass();
    assert.equal(getPairKey(alice, CAROL).keyId, getPairKey(carol, ALICE).keyId);
});

test("somebody with a changed key isn't verified, and there is no code for the old one", async () => {
    for (const hasDm of [false, true]) {
        const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB, CAROL);
        if (hasDm) await discord.connect(alice, bob);
        const channelId = hasDm ? discord.getDm(ALICE, BOB) : GROUP;
        if (hasDm) await discord.pass(ROTATE_AFTER_MS - 24 * 3_600_000);
        await startGroup(discord, alice, ...hasDm ? [] : [bob]);
        const getMember = () => alice.engine.getGroupView(GROUP).members.find(({ id }) => id === BOB)!;
        void alice.engine.verify(channelId, getMember().exchange!.dm.session!.keyId, hasDm ? undefined : BOB);
        await discord.pass();
        assert.deepEqual([getMember().state, getMember().canCompare], ["verified", true]);

        bob.isOnline = false;
        const readAnswer = forgeJoin(discord, BOB, ALICE, getCurrent(alice).keyId);
        await discord.pass();
        assert.equal(getMember().state, "asks-again");
        await letIn(discord, alice, BOB);
        await discord.pass();
        // The user tapped, so this is who has the key now
        const { session } = readAnswer();
        assert.equal(readWith(session, await say(discord, alice)), "secret");
        assert.deepEqual([getMember().state, getMember().canCompare], ["in", false]);

        if (!hasDm) continue;
        // The real one goes on with the 1:1 chat, so the user has to decide. Then it counts again, and the group gets a new key as well
        bob.isOnline = true;
        bob.hides = ({ senderId }) => senderId === BOB;
        await discord.pass(25 * 3_600_000);
        await discord.say(alice, channelId, "x");
        await discord.pass();
        assert.notEqual(getMember().state, "verified");
        const { offer } = getMember().exchange!.dm;
        assert.equal(offer?.kind, "previous");
        void alice.engine.accept(GROUP, offer!, BOB);
        await discord.pass();
        await assertSecret(discord, session, alice);
        assert.equal(getMember().state, "verified");
    }
});

test("a closed DM still counts", async () => {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = [ALICE, BOB, CAROL];
    let isClosed = false;
    const alice = discord.addDevice(ALICE, { getDm: id => isClosed && id === BOB ? undefined : discord.getDm(ALICE, id) });
    const bob = discord.addDevice(BOB);
    await discord.connect(alice, bob);
    bob.isOnline = false;
    isClosed = true;
    await alice.restart();
    await startGroup(discord, alice);
    assert.deepEqual(getList(alice), [ALICE, BOB]);
    forgeJoin(discord, BOB, ALICE);
    await discord.pass();
    assert.equal(getStates(alice)[BOB], "asks-again");
});

/** Discord doesn't show this device what happens now */
const withoutShowing = async (discord: Discord, device: Device, action: () => Promise<unknown>) => {
    const { log } = discord.channels[GROUP];
    const { hides } = device;
    const start = log.length;
    device.isOnline = false;
    await action();
    const hidden = new Set(log.slice(start).map(({ id }) => id));
    device.hides = message => hides(message) || hidden.has(message.id);
    device.isOnline = true;
};

test("somebody who was removed isn't in again because Discord hid that from another member", async () => {
    // Bob only makes a new key, or he let Carol in before that and thinks that this was lost
    for (const isLetInByBob of [false, true]) {
        const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
        await startGroup(discord, alice, bob, ...isLetInByBob ? [] : [carol]);
        if (isLetInByBob) await letIn(discord, bob, CAROL);
        await discord.pass(300_000);
        await withoutShowing(discord, bob, () => removeMember(discord, alice, CAROL));
        await discord.pass(ROTATE_AFTER_MS);
        if (isLetInByBob) {
            await say(discord, alice, "a week later");
            await discord.pass();
        } else {
            await withoutShowing(discord, bob, () => say(discord, alice, "a week later").then(() => discord.pass()));
        }
        assert.deepEqual(getGroup(alice).changes, {});
        await discord.say(bob, GROUP, "hello");
        await discord.pass(300_000);
        const posted = getLog(discord, ALICE, Type.GroupKey).length + getLog(discord, BOB, Type.GroupKey).length;
        for (const device of [alice, bob]) assert.equal(discord.see(carol, GROUP, await say(discord, device)), "missing");
        await discord.pass(300_000);
        // And it doesn't go on forever
        for (const device of [alice, bob]) await say(discord, device);
        assert(getLog(discord, ALICE, Type.GroupKey).length + getLog(discord, BOB, Type.GroupKey).length <= posted + 1);
        assert.equal(getCurrent(alice).keyId, getCurrent(bob).keyId);

        // A new decision counts for everybody
        await askToJoin(discord, carol);
        await letIn(discord, bob, CAROL);
        await discord.pass();
        for (const device of [alice, bob]) assert.equal(discord.see(carol, GROUP, await say(discord, device)), "secret");
        assert.deepEqual(getGroup(alice).out, {});
    }
});

test("somebody who was removed isn't trusted again because a made-up key ends the question which chat is right", async () => {
    // Discord shows a key that lets Dave in again: of somebody who Bob knows, also after one of Alice, or only of Alice
    for (const makers of [[CAROL], [ALICE, CAROL], [ALICE]]) {
        const { discord, devices: [alice, bob, carol, dave] } = createGroup(ALICE, BOB, CAROL, DAVE);
        await startGroup(discord, dave, bob, carol);
        for (const device of [bob, carol, dave]) await say(discord, device);
        await discord.pass();
        bob.isOnline = false;
        await letIn(discord, dave, ALICE);
        await discord.pass();
        const added = getLog(discord, DAVE, Type.GroupKey).at(-1)!;
        await removeMember(discord, alice, DAVE);
        await discord.pass();
        const removed = getCurrent(alice);
        const lock = getPairKey(dave, BOB);
        dave.isOnline = false;
        dave.engine.stop();
        discord.remove(GROUP, added.id);
        bob.isOnline = true;
        void bob.engine.onConnected();
        await discord.pass(5000);
        assert.equal(bob.engine.getGroupView(GROUP).state, "choose");

        let last = removed;
        for (const as of makers) last = forgeKey(discord, { as, allowedIds: [ALICE, BOB, CAROL, DAVE], replaces: last });
        const forged = forgeKey(discord, { as: DAVE, allowedIds: [ALICE, BOB, CAROL], dmKeys: { [BOB]: lock }, replaces: last });
        await discord.pass(5000);
        assert.notEqual(getCurrent(bob).keyId, forged.keyId, `After ${makers.length} keys`);
        for (let i = 0; i < 3; i++) {
            const message = await discord.say(bob, GROUP, "secret");
            assert(typeof message === "string" || readWith(forged, message) === undefined);
            await discord.pass(300_000);
        }
        await assertSecret(discord, forged, bob, carol);
        assert.deepEqual([bob, carol].map(getList), Array(2).fill([BOB, CAROL]));
        // Bob's device can't know whether Alice is in, so she has to ask
        assert.equal(await discord.say(alice, GROUP, "secret"), "not-let-in");
        await askToJoin(discord, alice);
        await letIn(discord, bob, ALICE);
        await discord.pass();
        await assertSecret(discord, forged, alice, bob, carol);
        assert.deepEqual([alice, bob, carol].map(getList), Array(3).fill([ALICE, BOB, CAROL]));
    }
});

test("somebody who left and came back isn't in without a tap", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    await discord.say(carol, GROUP, "x");
    await discord.pass(300_000);
    discord.channels[GROUP].userIds = [ALICE, BOB];
    [alice, bob].forEach(({ engine }) => void engine.sync(GROUP));
    await discord.pass();
    discord.channels[GROUP].userIds = [ALICE, BOB, CAROL];
    carol.isOnline = false;
    const dmKeys = { [ALICE]: getPairKey(carol, ALICE), [BOB]: getPairKey(carol, BOB) };
    const forged = forgeKey(discord, { as: CAROL, allowedIds: [ALICE, BOB], dmKeys, replaces: getCurrent(carol) });
    await discord.pass();
    await assertSecret(discord, forged, alice, bob);
    await assertSecret(discord, getCurrent(carol), alice, bob);

    // The real Carol asks, and one tap is enough
    carol.isOnline = true;
    void carol.engine.onConnected();
    await discord.pass();
    await askToJoin(discord, carol);
    await letIn(discord, alice, CAROL);
    await discord.pass();
    for (const device of [alice, bob, carol]) await say(discord, device);
    assert.equal(new Set([alice, bob, carol].map(device => getCurrent(device).keyId)).size, 1);
});

test("only people who had a key from before make the first new one", async () => {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = [ALICE, BOB, CAROL];
    const secret = new Uint8Array(32).fill(7);
    const keyId = "0123456789abcdef";
    const ids = [ALICE, BOB, CAROL];
    const state = { epoch: 3, keyId, memberIds: ids, seen: [keyId], session: { epoch: 3, keyId, secret, creatorId: ALICE, memberIds: ids, readerIds: [ALICE, BOB], key: secret, head: new Uint8Array(8), canSend: true } };
    const record = { posted: {}, requests: {}, secureSince: 1, cursor: "1", group: { keys: [{ epoch: 3, keyId, secret, until: 0 }], made: [], isSecure: true, isStale: false, since: discord.getNow(), messages: 5, state } } as unknown as ChatRecord;
    const [alice, bob] = [ALICE, BOB].map(id => discord.addDevice(id, {}, undefined, { [GROUP]: record }));
    const carol = discord.addDevice(CAROL);
    for (const other of [alice, bob]) await discord.connect(carol, other);
    await discord.connect(alice, bob);
    const keyWith = (id: string) => carol.engine.getRecord(discord.getDm(CAROL, id))!.dm!.session!;
    carol.isOnline = false;
    const forged = forgeKey(discord, { as: CAROL, allowedIds: [ALICE, BOB], dmKeys: { [ALICE]: keyWith(ALICE), [BOB]: keyWith(BOB) } });
    await discord.pass();
    await assertSecret(discord, forged, alice, bob);
    assert.deepEqual(getList(bob), [ALICE, BOB]);
});

test("the private key of a wish to join doesn't stay", async () => {
    const isSaved = (device: Device) => ((device.disk[GROUP] as ChatRecord).group!.join?.pending.length ?? 0) > 0;
    // Let in
    const { discord, devices } = createGroup(ALICE, BOB, CAROL);
    const [alice, bob, carol] = devices;
    await startGroup(discord, alice, bob);
    assert.equal(isSaved(carol), true);
    await letIn(discord, bob, CAROL);
    await discord.pass();
    assert.equal(isSaved(carol), false);

    // Waiting for a copy, and then back in with one
    await only(discord, devices, alice);
    await discord.pass(ROTATE_AFTER_MS);
    await say(discord, alice);
    await only(discord, devices, carol);
    await only(discord, devices, alice, bob, carol);
    await discord.pass(600_000);
    await say(discord, carol);
    assert.equal(isSaved(carol), false);

    // Nobody ever answers, also if the device was off when it ended
    await removeMember(discord, alice, CAROL);
    await askToJoin(discord, carol);
    assert.equal(isSaved(carol), true);
    carol.engine.stop();
    carol.isOnline = false;
    await discord.pass(31 * 24 * 3_600_000);
    carol.isOnline = true;
    void carol.restart();
    await discord.pass();
    assert.equal(isSaved(carol), false);
});

test("being let in turns encryption on again", async () => {
    let isOff = false;
    const discord = createDiscord();
    discord.channels[GROUP].userIds = [ALICE, BOB];
    const alice = discord.addDevice(ALICE);
    const bob = discord.addDevice(BOB, { isOff: () => isOff });
    await startGroup(discord, alice);
    await discord.pass();
    isOff = true;
    const start = bob.events.length;
    await letIn(discord, alice, BOB);
    await discord.pass();
    assert.deepEqual(bob.events.slice(start), ["secured", "let-in"]);
});

test("a device that lost its keys can't start again over the heads of the others", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    bob.isOnline = false;
    bob.engine.stop();
    const fresh = discord.addDevice(BOB);
    void fresh.engine.onConnected();
    await discord.pass();
    assert.equal(fresh.engine.getGroupView(GROUP).state, "lost");
    await assert.rejects(Promise.all([fresh.engine.start(GROUP), discord.pass()]), /in this chat already/);
    // Not with a modified plugin either
    const forged = forgeKey(discord, { as: BOB, allowedIds: [BOB] });
    await discord.pass();
    await assertSecret(discord, forged, alice, carol);
    assert.deepEqual(getList(alice), [ALICE, BOB, CAROL]);
});

test("a backup doesn't have the key that a group uses now", async () => {
    const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB);
    await startGroup(discord, alice, bob);
    const old = await say(discord, bob, "old");
    const random = createRandom("backup");
    const key = random(32);
    const transfer = openBackup(finishBackup(startBackup(random), key, alice.engine.getTransfer(), random), key);
    assert.equal(transfer.chats.flatMap(({ entries }) => entries).filter(({ kind }) => kind === EntryKind.Group).length, 0);
    alice.isOnline = false;
    const fresh = discord.addDevice(ALICE);
    await fresh.engine.importTransfer(transfer);
    await discord.pass();
    assert.equal(discord.see(fresh, GROUP, old), "old");
});

test("one person can't be annoying with many wishes to join", async () => {
    const { discord, devices: [alice, bob] } = createGroup(ALICE, BOB);
    bob.isOnline = false;
    await startGroup(discord, alice);
    // This public key can't be used
    const { init } = createInit({ channelId: GROUP, userId: BOB, partnerId: ALICE }, undefined, createRandom("invalid"));
    discord.send(GROUP, BOB, toText(createJoin(GROUP, BOB, getCurrent(alice).keyId, init.slice().fill(255, 20, 1200), {})));
    await discord.pass();
    assert.equal(alice.engine.getAttention(GROUP).count, 0);

    const getCount = () => alice.events.filter(event => event === "wants-in").length;
    for (let i = 0; i < 20; i++) {
        forgeJoin(discord, BOB, ALICE);
        await discord.pass(2000);
    }
    assert.deepEqual([getCount(), alice.engine.getAttention(GROUP).count], [1, 1]);
    // After an answer it is news again
    await letIn(discord, alice, BOB);
    await removeMember(discord, alice, BOB);
    await discord.pass();
    forgeJoin(discord, BOB, ALICE);
    await discord.pass();
    assert.equal(getCount(), 2);
});

test("accepting the new key of somebody who let the user in finishes the exchange", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    for (const device of [bob, carol]) await say(discord, device);
    await discord.pass(600_000);
    await removeMember(discord, carol, BOB);
    alice.isOnline = false;
    alice.engine.stop();
    const fresh = discord.addDevice(ALICE);
    void fresh.engine.onConnected();
    await discord.pass();
    await askToJoin(discord, fresh);
    await letIn(discord, carol, ALICE);
    await discord.pass();
    await askToJoin(discord, bob);
    await letIn(discord, fresh, BOB);
    await discord.pass();
    const { offer } = bob.engine.getGroupView(GROUP).members.find(({ id }) => id === ALICE)!.exchange!.dm;
    assert.equal(offer?.kind, "answer");
    assert.equal(getWarnings(bob), true);
    void bob.engine.accept(GROUP, offer, ALICE);
    await discord.pass(600_000);
    const states = [getGroup(fresh).pairs[BOB].dm, getGroup(bob).pairs[ALICE].dm] as DmState[];
    assert.equal(states[0].session!.keyId, states[1].session!.keyId);
    await say(discord, bob);
    assert.equal(getCurrent(bob).keyId, getCurrent(fresh).keyId);
});

test("nobody can use up the numbers of the keys", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    const dmKeys = { [ALICE]: getPairKey(carol, ALICE) };
    forgeKey(discord, { as: CAROL, allowedIds: [ALICE, BOB], dmKeys, replaces: { epoch: 2 ** 31, keyId: getCurrent(alice).keyId } });
    await discord.pass();
    assert(getCurrent(alice).epoch < 10);
    await withoutShowing(discord, bob, () => removeMember(discord, alice, CAROL));
    await say(discord, alice);
    await discord.pass(10_000);
    assert(getGroup(bob).next);
});

test("a wrong shared key doesn't hide the right one", async () => {
    const { discord, devices: [alice, bob, carol, dave] } = createGroup(ALICE, BOB, CAROL, DAVE);
    await startGroup(discord, alice, bob, carol);
    const old = await say(discord, alice, "old");
    const { epoch, keyId, secret } = getCurrent(alice);
    await letIn(discord, alice, DAVE);
    await discord.pass();
    await say(discord, bob);
    await discord.pass(300_000);
    const share = (from: Device, shared: Uint8Array) => discord.send(GROUP, from.userId,
        createHistory(GROUP, from.userId, DAVE, getPairKey(from, DAVE), [{ epoch, keyId, secret: shared, until: discord.getNow() }], createRandom(from.userId)));
    share(bob, new Uint8Array(32).fill(1));
    await discord.pass();
    assert.equal(discord.see(dave, GROUP, old), "invalid");
    share(alice, secret);
    await discord.pass();
    assert.equal(discord.see(dave, GROUP, old), "old");
});

test("new group keys aren't locked with what an unlinked device has", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    const phone = discord.addDevice(ALICE);
    await link(discord, alice, phone, 300_000);
    bob.isOnline = false;
    const stolen = getPairKey(phone, BOB);
    phone.isOnline = false;
    phone.engine.stop();
    void alice.engine.unlinkDevices();
    await discord.pass(300_000);
    await say(discord, alice);
    const { bytes } = parse(getLog(discord, ALICE, Type.GroupKey).at(-1)!.text)!;
    assert(readGroupKey(bytes, Type.GroupKey, GROUP, ALICE).wraps.every(({ dmKeyId }) => dmKeyId !== stolen.keyId));
    const getMember = (id: string) => alice.engine.getGroupView(GROUP).members.find(member => member.id === id)!;
    assert.deepEqual([BOB, CAROL].map(id => getMember(id).isUnsafe), [true, false]);

    bob.isOnline = true;
    void bob.engine.onConnected();
    await discord.pass(600_000);
    assert.equal(getMember(BOB).isUnsafe, false);
    assert.equal(getCurrent(bob).keyId, getCurrent(alice).keyId);
});

test("a key that can't be opened doesn't let somebody in again", async () => {
    const { discord, devices: [alice, bob, , dave] } = createGroup(ALICE, BOB, CAROL, DAVE);
    await startGroup(discord, alice, bob, dave);
    const stolen = getPairKey(dave, ALICE);
    bob.isOnline = false;
    // Bob removed Dave, but the copy for Alice is missing
    const first = forgeKey(discord, { as: BOB, allowedIds: [ALICE, BOB], replaces: getCurrent(alice) });
    await discord.pass(1000);
    forgeKey(discord, { as: BOB, allowedIds: [ALICE, BOB, DAVE], replaces: first });
    await discord.pass(120_000);
    await say(discord, alice);
    assert(!getList(alice)!.includes(DAVE));
    await assertSecret(discord, stolen, alice, bob);
});

test("an answer that nobody uses doesn't bring back an older key", async () => {
    for (const wasAlice of [false, true]) {
        const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
        await startGroup(discord, alice, bob, carol);
        for (const device of [bob, carol]) await say(discord, device);
        await discord.pass(600_000);
        const before = getPairKey(bob, ALICE).keyId;
        alice.isOnline = false;
        const read = forgeJoin(discord, ALICE, BOB);
        await discord.pass();
        assert.equal(getStates(bob)[ALICE], "asks-again");
        await letIn(discord, bob, ALICE);
        await discord.pass();
        const { key: forged, session } = read();
        assert.equal(getPairKey(bob, ALICE).keyId, forged.keyId);

        // The real Alice still uses the key from before
        forgeKey(discord, { as: ALICE, allowedIds: [BOB, CAROL], dmKeys: { [BOB]: getPairKey(alice, BOB) }, replaces: getCurrent(bob) });
        await discord.pass(1000);
        const getExchange = () => bob.engine.getGroupView(GROUP).members.find(({ id }) => id === ALICE)!.exchange!;
        const { offer } = getExchange().dm;
        assert.equal(offer?.kind, "previous");
        // Until Bob decides, nobody gets anything from him, and nothing is lost
        assert.equal(getPairKey(bob, ALICE), undefined);
        assert(Object.values(getExchange().dm.replies).some(reply => reply.session.keyId === forged.keyId));
        const message = await discord.say(bob, GROUP, "x");
        assert(typeof message !== "object" || readWith(session, message) === undefined);

        void (wasAlice ? bob.engine.decline : bob.engine.accept)(GROUP, offer!, ALICE);
        await discord.pass(600_000);
        assert.equal(getPairKey(bob, ALICE).keyId, wasAlice ? forged.keyId : before);
        if (wasAlice) continue;
        await discord.pass(24 * 60 * 60 * 1000);
        await say(discord, bob);
        await discord.pass(600_000);
        await assertSecret(discord, session, bob, carol);
    }
});

test("somebody whose 1:1 chat was replaced by a fake answer can be let in again", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await discord.connect(alice, bob);
    await startGroup(discord, alice, bob, carol);
    bob.isOnline = false;
    const read = forgeJoin(discord, BOB, ALICE);
    await discord.pass();
    await letIn(discord, alice, BOB);
    await discord.pass();
    const { session } = read();
    bob.isOnline = true;
    void bob.engine.onConnected();
    await discord.pass(2 * 60 * 60 * 1000);
    await askToJoin(discord, bob);
    assert.equal(getStates(alice)[BOB], "asks-again");
    await letIn(discord, alice, BOB);
    await discord.pass(600_000);
    for (const device of [alice, bob]) await say(discord, device);
    assert.equal(getCurrent(alice).keyId, getCurrent(bob).keyId);
    await assertSecret(discord, session, alice, bob, carol);
});

test("somebody can be let in while an exchange with them waits", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    await removeMember(discord, alice, BOB);
    const { group } = alice.disk[GROUP] as ChatRecord;
    group!.pairs[BOB].dm = start(group!.pairs[BOB].dm, { channelId: GROUP, userId: ALICE, partnerId: BOB }, createRandom("start"));
    await alice.restart();
    await askToJoin(discord, bob);
    assert.equal(getLockKey(getGroup(alice).pairs[BOB].dm), undefined);
    await letIn(discord, alice, BOB);
    await discord.pass(600_000);
    assert(getList(alice)!.includes(BOB));
    await say(discord, alice);
    await discord.pass(600_000);
    assert(getWarnings(bob) || getCurrent(bob).keyId === getCurrent(alice).keyId);
});

test("somebody who asks with an older key is let in again with a new one", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice, bob, carol);
    const before = getPairKey(bob, ALICE).keyId;
    alice.isOnline = false;
    forgeJoin(discord, ALICE, BOB);
    await discord.pass();
    await letIn(discord, bob, ALICE);
    await discord.pass(600_000);

    alice.isOnline = true;
    void alice.engine.onConnected();
    await discord.pass(2 * 60 * 60 * 1000);
    await askToJoin(discord, alice);
    // Her wish has the key from before, which Bob gave up
    assert.equal(getStates(bob)[ALICE], "asks-again");
    await letIn(discord, bob, ALICE);
    await discord.pass(600_000);
    assert.notEqual(getPairKey(bob, ALICE).keyId, before);
    const { exchange } = alice.engine.getGroupView(GROUP).members.find(({ id }) => id === BOB)!;
    assert.equal(exchange!.dm.offer?.kind, "answer");
    void alice.engine.accept(GROUP, exchange!.dm.offer!, BOB);
    await discord.pass(600_000);
    await say(discord, bob);
    await discord.pass(600_000);
    assert.equal(getPairKey(bob, ALICE).keyId, getPairKey(alice, BOB).keyId);
    assert.equal(getCurrent(alice).keyId, getCurrent(bob).keyId);
});

test("somebody else gives the copy if the first one can't be opened", async () => {
    const { discord, devices: [alice, bob, carol] } = createGroup(ALICE, BOB, CAROL, DAVE);
    await startGroup(discord, alice, bob, carol);
    for (const device of [alice, bob, carol]) {
        await say(discord, device);
        await discord.pass(300_000);
    }
    // Carol's device lost the key that Alice uses for it
    const { group } = carol.disk[GROUP] as ChatRecord;
    group!.pairs[ALICE].dm.session!.keyId = "0".repeat(16);
    await carol.restart();
    await letIn(discord, alice, DAVE);
    await discord.pass(600_000);
    for (let i = 0; i < 4 && getCurrent(carol).keyId !== getCurrent(alice).keyId; i++) {
        await say(discord, bob);
        await discord.pass(3_600_000);
    }
    assert.equal(getCurrent(carol).keyId, getCurrent(alice).keyId);
    assert(getLog(discord, BOB, Type.GroupShare).length);
});

test("nobody makes a key that maybe no one can open", async () => {
    const { discord, devices: [alice, , carol] } = createGroup(ALICE, BOB, CAROL);
    await startGroup(discord, alice);
    carol.isOnline = false;
    await letIn(discord, alice, CAROL);
    await discord.pass(300_000);
    // Carol never said that she has the key of Alice's answer, and now there is a group key without a copy for Alice
    forgeKey(discord, { as: CAROL, allowedIds: [ALICE, CAROL], replaces: getCurrent(alice) });
    await discord.pass(3_600_000);
    const count = getLog(discord, ALICE, Type.GroupKey).length;
    assert.equal(await discord.say(alice, GROUP, "secret"), "no-copy");
    assert.equal(getLog(discord, ALICE, Type.GroupKey).length, count);
    assert(alice.engine.getGroupView(GROUP).canAsk);
});
