/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Whole chats with several people and devices, in a simulated Discord with its own clock

import assert from "node:assert/strict";
import { test } from "node:test";

import { concat, MAGIC, toBase64 } from "./bytes";
import { createRandom } from "./createVectors";
import { addQrCode, createQrCodes, readQrTransfer, writeTransfer } from "./devices";
import { ROTATE_AFTER_MS } from "./dm";
import { RawMessage } from "./engine";
import { createRequest, header, isHidden, toText, Wanted } from "./messages";
import { shorten } from "./short";
import { ALICE, BOB, CAROL, createDiscord, DAVE, Device, getGroup, getStates, GROUP, letIn, link, startGroup } from "./simulation";

const getKeyId = ({ engine }: Device, channelId: string) => engine.getRecord(channelId)?.dm?.session?.keyId;

test("one tap starts a secure chat, and it rotates by itself", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    assert.equal(await discord.say(alice, dm, "hi"), "plain");
    await discord.connect(alice, bob);
    assert.equal(discord.channels[dm].log.length, 3);
    const first = await discord.say(alice, dm, "hello");
    assert.equal(discord.see(bob, dm, first), "hello");
    assert.equal(discord.see(alice, dm, first), "hello");

    const keyId = getKeyId(alice, dm);
    await discord.pass(ROTATE_AFTER_MS);
    await discord.say(bob, dm, "a week later");
    await discord.pass();
    assert.notEqual(getKeyId(alice, dm), keyId);
    assert.equal(getKeyId(alice, dm), getKeyId(bob, dm));
    assert.equal(discord.see(bob, dm, first), "hello");
    assert.deepEqual([alice.errors, bob.errors], [[], []]);
});

test("rotates after many messages", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    for (let i = 0; i < 301; i++) await discord.say(i % 2 ? alice : bob, dm, `${i}`);
    await discord.pass();
    assert.equal(alice.engine.getRecord(dm)!.dm!.session!.epoch, 2);
    assert.equal(getKeyId(alice, dm), getKeyId(bob, dm));
    assert(Object.values(alice.engine.getRecord(dm)!.requests).every(({ count }) => count === 0));
});

test("somebody who was offline catches up, also after a restart", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    bob.isOnline = false;
    await discord.pass(ROTATE_AFTER_MS);
    const messages: (RawMessage | string)[] = [];
    for (let i = 0; i < 250; i++) messages.push(await discord.say(alice, dm, `${i}`));
    assert.equal(alice.engine.getRecord(dm)!.dm!.session!.epoch, 1);
    bob.isOnline = true;
    const restarted = bob.restart();
    await discord.pass();
    await restarted;
    await discord.pass();
    assert.equal(alice.engine.getRecord(dm)!.dm!.session!.epoch, 2);
    assert.equal(getKeyId(alice, dm), getKeyId(bob, dm));
    assert.equal(discord.see(bob, dm, messages[249]), "249");
});

test("deleted exchange messages are posted again", async () => {
    for (const isOffline of [false, true]) {
        const discord = createDiscord();
        const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
        const dm = discord.getDm(ALICE, BOB);
        bob.isOnline = false;
        await discord.connect(alice, bob);
        alice.isOnline = !isOffline;
        discord.remove(dm, discord.channels[dm].log[0].id);
        alice.isOnline = bob.isOnline = true;
        // Happens when he opens the chat
        await bob.engine.sync(dm);
        if (isOffline) {
            // Another message of this version shows that the partner has the plugin
            discord.send(dm, BOB, createRequest(Wanted.Confirm, new Uint8Array(8)));
        }
        await discord.pass(300_000);
        assert(getKeyId(alice, dm));
        assert.equal(getKeyId(alice, dm), getKeyId(bob, dm));
    }
});

test("a changed key stops sending until the user decides", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    bob.isOnline = false;
    const newBob = discord.addDevice(BOB);
    await discord.connect(newBob, alice);
    const { offer } = alice.engine.getRecord(dm)!.dm!;
    assert.equal(offer?.kind, "new");
    assert.equal(await discord.say(alice, dm, "secret"), "blocked");
    await alice.engine.accept(dm, offer!);
    await discord.pass();
    assert.equal(discord.see(newBob, dm, await discord.say(alice, dm, "secret")), "secret");
});

test("messages from before anybody was let in can be shared with everybody who is let in later", async () => {
    const discord = createDiscord();
    const alice = discord.addDevice(ALICE);
    await startGroup(discord, alice);
    const first = await discord.say(alice, GROUP, "first");
    const { keyId } = getGroup(alice).current!;
    await discord.pass(ROTATE_AFTER_MS + 1);
    const second = await discord.say(alice, GROUP, "second");
    assert.notEqual(getGroup(alice).current!.keyId, keyId);

    // They install it much later, and one after the other
    const [bob, carol] = [BOB, CAROL].map(id => discord.addDevice(id));
    void bob.engine.onConnected();
    void carol.engine.onConnected();
    await discord.pass(120_000);
    assert.deepEqual([bob, carol].map(({ engine }) => engine.getProblem(GROUP)), ["not-let-in", "not-let-in"]);
    await letIn(discord, alice, BOB, true);
    await letIn(discord, alice, CAROL);
    await discord.pass(60_000);
    for (const [message, text] of [[first, "first"], [second, "second"]] as const) {
        assert.deepEqual([alice, bob, carol].map(device => discord.see(device, GROUP, message)), [text, text, "missing"]);
    }

    // Once everybody left, the one who stays can go on
    for (const id of [BOB, CAROL]) {
        void alice.engine.removeMember(GROUP, id);
        await discord.pass(60_000);
    }
    const last = await discord.say(alice, GROUP, "last");
    assert.deepEqual([alice, bob, carol].map(device => discord.see(device, GROUP, last)), ["last", "missing", "missing"]);
});

test("two people who are alone in their own chats see that, and can join each other", async () => {
    const discord = createDiscord();
    const [alice, bob] = [ALICE, BOB].map(id => discord.addDevice(id));
    await startGroup(discord, alice);
    assert.equal(alice.engine.getAttention(GROUP).isSplit, undefined);
    void bob.engine.start(GROUP);
    await discord.pass(120_000);
    assert.deepEqual([alice, bob].map(({ engine }) => engine.getAttention(GROUP).isSplit), [true, true]);

    void bob.engine.askToJoin(GROUP, bob.engine.getGroupView(GROUP).others[0].id);
    await discord.pass(60_000);
    await letIn(discord, alice, BOB, true);
    await discord.pass(60_000);
    assert.deepEqual([alice, bob].map(({ engine }) => engine.getAttention(GROUP).isSplit), [undefined, undefined]);
    assert.equal(discord.see(bob, GROUP, await discord.say(alice, GROUP, "together")), "together");
});

test("a group starts without any 1:1 chat, and people who leave don't get the next key", async () => {
    const discord = createDiscord();
    const [alice, bob, carol, dave] = [ALICE, BOB, CAROL, DAVE].map(id => discord.addDevice(id));
    assert.equal(await discord.say(alice, GROUP, "hi"), "plain");
    await startGroup(discord, alice);
    assert.equal(alice.engine.getProblem(GROUP), undefined);
    const alone = await discord.say(alice, GROUP, "hi");
    assert.equal(discord.see(alice, GROUP, alone), "hi");
    assert.equal(bob.engine.getProblem(GROUP), "not-let-in");
    assert.equal(await discord.say(bob, GROUP, "hi"), "not-let-in");
    assert.deepEqual(getStates(alice), { [BOB]: "asks", [CAROL]: "asks", [DAVE]: "asks" });
    assert.equal(alice.engine.getAttention(GROUP).count, 3);

    await letIn(discord, alice, BOB);
    await letIn(discord, alice, CAROL);
    const hello = await discord.say(alice, GROUP, "hello");
    assert.deepEqual([bob, carol, dave].map(device => discord.see(device, GROUP, hello)), ["hello", "hello", "missing"]);
    assert.deepEqual([bob, carol, dave].map(device => discord.see(device, GROUP, alone)), ["missing", "missing", "missing"]);
    assert.equal(discord.see(carol, GROUP, await discord.say(bob, GROUP, "answer")), "answer");

    discord.channels[GROUP].userIds = [ALICE, BOB, DAVE];
    const secret = await discord.say(bob, GROUP, "without carol");
    await discord.pass();
    assert.deepEqual([alice, carol, dave].map(device => discord.see(device, GROUP, secret)), ["without carol", "missing", "missing"]);
    assert.deepEqual([alice, bob, carol, dave].map(({ errors }) => errors), [[], [], [], []]);
    // Nothing of this is in the 1:1 chats
    assert(Object.entries(discord.channels).every(([id, { log }]) => id === GROUP || !log.length));
});

test("two people make a group key at once", async () => {
    const discord = createDiscord();
    const [alice, bob, carol] = [ALICE, BOB, CAROL].map(id => discord.addDevice(id));
    await discord.connect(alice, bob);
    await discord.connect(alice, carol);
    await discord.connect(bob, carol);
    const starting = [alice, bob].map(({ engine }) => engine.start(GROUP));
    await discord.pass();
    await Promise.all(starting);
    const [a, b] = [await discord.say(alice, GROUP, "a"), await discord.say(bob, GROUP, "b")];
    assert.deepEqual([bob, carol].map(device => discord.see(device, GROUP, a)), ["a", "a"]);
    assert.deepEqual([alice, carol].map(device => discord.see(device, GROUP, b)), ["b", "b"]);
    assert.equal(alice.engine.getRecord(GROUP)!.group!.current!.keyId, bob.engine.getRecord(GROUP)!.group!.current!.keyId);
});

test("a phone is linked with codes, gets old and new keys, and can be unlinked", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    const started = alice.engine.start(GROUP);
    await discord.pass();
    await started;
    const [old, groupOld] = [await discord.say(bob, dm, "old"), await discord.say(alice, GROUP, "group")];

    const phone = discord.addDevice(ALICE);
    await alice.engine.prepareLink();
    let progress: ReturnType<typeof addQrCode> | undefined;
    for (const code of createQrCodes(writeTransfer(alice.engine.getTransfer()))) progress = addQrCode(progress?.progress, code);
    await phone.engine.importTransfer(readQrTransfer(progress!.transfer!, ALICE, discord.getNow()));
    await discord.pass();
    assert.equal(discord.see(phone, dm, old), "old");
    assert.equal(discord.see(phone, GROUP, groupOld), "group");

    await discord.pass(ROTATE_AFTER_MS);
    await discord.say(phone, dm, "from my phone");
    await discord.pass();
    assert.equal(alice.engine.getRecord(dm)!.dm!.session!.epoch, 2);
    assert.equal(getKeyId(phone, dm), getKeyId(alice, dm));
    const fromPhone = await discord.say(phone, GROUP, "me too");
    await discord.pass(3000);
    assert.equal(discord.see(alice, GROUP, fromPhone), "me too");

    const unlinking = alice.engine.unlinkDevices();
    await discord.pass();
    await unlinking;
    await discord.pass();
    assert.notEqual(getKeyId(phone, dm), getKeyId(alice, dm));
    assert.equal(alice.engine.getRecord(dm)!.unsafe, undefined);
    assert.equal(discord.see(phone, dm, await discord.say(bob, dm, "private")), "missing");
    assert.equal(discord.see(phone, GROUP, await discord.say(alice, GROUP, "private")), "missing");
});

test("a lost device goes on with a backup", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    const old = await discord.say(bob, dm, "old");
    const transfer = { ...alice.engine.getTransfer(), linkKey: undefined };
    alice.isOnline = false;
    const newAlice = discord.addDevice(ALICE);
    await newAlice.engine.importTransfer(transfer);
    await discord.pass();
    assert.equal(discord.see(newAlice, dm, old), "old");
    assert.equal(discord.see(bob, dm, await discord.say(newAlice, dm, "I'm back")), "I'm back");
});

test("if a key was replaced after the backup, the other side is asked and then the chat works again", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    const transfer = { ...alice.engine.getTransfer(), linkKey: undefined };
    // The new device sees this exchange in the chat, and must not wait for its end
    await discord.pass(ROTATE_AFTER_MS);
    await discord.say(bob, dm, "new key");
    await discord.pass();
    assert.equal(alice.engine.getRecord(dm)!.dm!.session!.epoch, 2);

    alice.isOnline = false;
    const newAlice = discord.addDevice(ALICE);
    await newAlice.engine.importTransfer(transfer);
    await discord.pass();
    const getOffer = (device: Device) => device.engine.getRecord(dm)!.dm!.offer;
    for (let i = 0; i < 3 && !getOffer(bob); i++) {
        await discord.say(bob, dm, "are you there?");
        await discord.pass(24 * 3600 * 1000);
    }
    assert.equal(getOffer(bob)?.kind, "old");
    for (const device of [bob, newAlice]) {
        await device.engine.accept(dm, getOffer(device)!);
        await discord.pass();
    }
    assert.equal(discord.see(bob, dm, await discord.say(newAlice, dm, "I'm back")), "I'm back");
    assert.equal(discord.see(newAlice, dm, await discord.say(bob, dm, "good")), "good");
});

test("nothing is posted before it is saved", async () => {
    const discord = createDiscord();
    let isBroken = false;
    const bob = discord.addDevice(BOB);
    const disk: Record<string, unknown> = {};
    const alice = discord.addDevice(ALICE, { save: async (name, value) => {
        if (isBroken) throw new Error("Disk is full");
        disk[name] = value;
    } });
    isBroken = true;
    await assert.rejects(alice.engine.start(discord.getDm(ALICE, BOB)));
    await discord.pass();
    assert.equal(discord.channels[discord.getDm(ALICE, BOB)].log.length, 0);
    assert.equal(getKeyId(bob, discord.getDm(ALICE, BOB)), undefined);
});

/** People write, go offline, restart and delete messages in DMs and a group. In the end everybody can read what the others write */
test("a failed load is tried again, so a changed key isn't missed", async () => {
    const discord = createDiscord();
    let isBroken = false;
    const alice = discord.addDevice(ALICE);
    const bob = discord.addDevice(BOB, {
        fetch: async (channelId, after, limit) => {
            if (isBroken) throw new Error("Failed to load");
            const log = discord.channels[channelId].log.filter(({ id }) => !after || BigInt(id) > BigInt(after));
            return (after ? log.slice(0, limit) : log.slice(-limit)).reverse();
        }
    });
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    alice.isOnline = false;
    const other = discord.addDevice(ALICE);
    isBroken = true;
    await other.engine.start(dm);
    await discord.pass(10_000);
    assert.equal(await discord.say(bob, dm, "hi").catch(() => "failed"), "failed");
    isBroken = false;
    for (let i = 0; i < 5; i++) {
        discord.send(dm, ALICE, "plain");
        await discord.pass(60_000);
    }
    assert(bob.engine.getRecord(dm)!.dm!.offer);
    assert.equal(await discord.say(bob, dm, "hi"), "blocked");
});

test("a failed post is tried again", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    alice.isOnline = false;
    await alice.engine.start(dm);
    await discord.pass(5000);
    assert.equal(discord.channels[dm].log.length, 0);
    alice.isOnline = true;
    await discord.pass(600_000);
    assert(getKeyId(alice, dm));
    assert.equal(getKeyId(alice, dm), getKeyId(bob, dm));
    assert.equal(alice.events.filter(event => event === "failed").length, 1);
});

test("a device without the key never sends unencrypted", async () => {
    const discord = createDiscord();
    const [alice, bob, carol] = [ALICE, BOB, CAROL].map(id => discord.addDevice(id));
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    const starting = alice.engine.start(GROUP);
    await discord.pass();
    await starting;
    const other = discord.addDevice(ALICE);

    for (const [device, channelId] of [[other, dm], [carol, GROUP]] as const) {
        const message = await discord.say(bob, channelId, "secret");
        assert(typeof message === "object");
        device.engine.onShown(channelId, [message]);
        assert(!["plain", "object"].includes(await discord.say(device, channelId, "hi").then(sent => typeof sent === "object" ? "object" : sent)));
        assert(device.engine.isSecure(channelId));
        // It is remembered
        await device.restart();
        assert(device.engine.isSecure(channelId));
    }
});

test("a linked device that missed the start finds the key", async () => {
    const discord = createDiscord();
    const [pc, phone, bob] = [ALICE, ALICE, BOB].map(id => discord.addDevice(id));
    const dm = discord.getDm(ALICE, BOB);
    await pc.engine.prepareLink();
    let result: ReturnType<typeof addQrCode> | undefined;
    for (const code of createQrCodes(writeTransfer(pc.engine.getTransfer()))) result = addQrCode(result?.progress, code);
    await phone.engine.importTransfer(readQrTransfer(result!.transfer!, ALICE, discord.getNow()));

    phone.isOnline = false;
    await discord.connect(pc, bob);
    for (let i = 0; i < 250; i++) await discord.say(i % 2 ? pc : bob, dm, `${i}`);
    phone.isOnline = true;
    const message = await discord.say(bob, dm, "now");
    assert(typeof message === "object");
    phone.engine.onShown(dm, [message]);
    await discord.pass();
    assert.equal(getKeyId(phone, dm), getKeyId(pc, dm));
    assert.equal(discord.see(phone, dm, message), "now");
    assert.equal(discord.see(bob, dm, await discord.say(phone, dm, "hi")), "hi");
});

test("nothing is sent if a secure chat isn't loaded", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    delete discord.channels[dm];
    await assert.rejects(alice.engine.prepareSend(dm));
});

test("a message of a type that only newer versions read is hidden and changes nothing", async () => {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = [ALICE, BOB];
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    await discord.connect(alice, bob);
    await startGroup(discord, alice, bob);
    const roles = toText(concat(header(0x27), createRandom("roles")(1241)));
    assert.notEqual(shorten(roles), roles);
    for (const channelId of [GROUP, discord.getDm(ALICE, BOB)]) for (const text of [roles, shorten(roles)]) {
        assert(isHidden(text));
        const getState = () => {
            const { dm, group } = bob.engine.getRecord(channelId)!;
            return structuredClone({ dm, group, events: bob.events, errors: bob.errors });
        };
        await discord.say(alice, channelId, "x");
        await discord.pass();
        const before = getState();
        const count = discord.channels[channelId].log.length;
        const message = discord.send(channelId, ALICE, text);
        await discord.pass();
        assert.deepEqual(getState(), before);
        assert.equal(discord.channels[channelId].log.length, count + 1);
        assert.equal(discord.see(bob, channelId, message), "hidden");
        assert.equal(discord.see(bob, channelId, await discord.say(alice, channelId, "after that")), "after that");
    }
});

test("a stopped engine doesn't save", async () => {
    const discord = createDiscord();
    const [alice, bob] = [discord.addDevice(ALICE), discord.addDevice(BOB)];
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(alice, bob);
    const before = structuredClone(alice.disk);
    const preparing = alice.engine.prepareSend(dm);
    alice.engine.stop();
    await assert.rejects(preparing);
    await discord.pass();
    assert.deepEqual(alice.disk, before);
});

test("a linked device works if the other one's clock is wrong", async () => {
    for (const difference of [300_000, 0, -300_000]) {
        const discord = createDiscord();
        const pc = discord.addDevice(ALICE, { now: () => discord.getNow() + difference });
        const bob = discord.addDevice(BOB);
        const dm = discord.getDm(ALICE, BOB);
        await discord.connect(pc, bob);
        const starting = pc.engine.start(GROUP);
        await discord.pass(5000);
        await starting;
        const phone = discord.addDevice(ALICE);
        await link(discord, pc, phone, 5000);
        assert.equal(discord.see(bob, GROUP, await discord.say(phone, GROUP, "hi")), "hi");
        assert.equal(discord.see(bob, dm, await discord.say(phone, dm, "hi")), "hi");
        assert.deepEqual([phone, pc, bob].map(({ events }) => events.includes("warning")), [false, false, false]);

        const { log } = discord.channels[dm];
        const before = log.length;
        await phone.engine.start(dm);
        await discord.pass(120_000);
        assert(log.length - before <= 5, `${log.length - before} posts`);
    }
});

test("what never shows up in the chat isn't posted forever", async () => {
    const discord = createDiscord();
    let count = 0;
    const alice = discord.addDevice(ALICE, { post: async () => { count++; } });
    await alice.engine.start(discord.getDm(ALICE, BOB));
    await discord.pass(3_600_000);
    assert(count <= 3, `${count} posts`);
});

test("another device that isn't linked doesn't warn about the first exchange", async () => {
    const discord = createDiscord();
    const [pc, bob, phone] = [ALICE, BOB, ALICE].map(id => discord.addDevice(id));
    phone.isOnline = false;
    const dm = discord.getDm(ALICE, BOB);
    await discord.connect(bob, pc);
    const message = await discord.say(bob, dm, "hello");
    assert(typeof message === "object");
    phone.isOnline = true;
    phone.engine.onShown(dm, [message]);
    await discord.pass();
    assert(!phone.events.includes("warning"));
    assert.equal(await discord.say(phone, dm, "hi"), "blocked");
    await link(discord, pc, phone);
    assert.equal(discord.see(bob, dm, await discord.say(phone, dm, "hi")), "hi");
});

test("messages wait until the chat is loaded", async () => {
    const discord = createDiscord();
    const [pc, bob, phone] = [ALICE, BOB, ALICE].map(id => discord.addDevice(id));
    const dm = discord.getDm(ALICE, BOB);
    await link(discord, pc, phone);
    phone.isOnline = false;
    await discord.connect(pc, bob);
    phone.isOnline = true;
    const syncing = phone.engine.sync(dm);
    assert.equal(typeof await phone.engine.prepareSend(dm), "object");
    await syncing;
});

test("a slow load that fails doesn't hide a changed key", async () => {
    const discord = createDiscord();
    let fail: (() => void) | undefined;
    let isSlow = false;
    const alice = discord.addDevice(ALICE);
    const dm = discord.getDm(ALICE, BOB);
    const bob = discord.addDevice(BOB, {
        fetch: (channelId, after, limit) => {
            if (isSlow) return new Promise((_, reject) => { fail = () => reject(new Error("Timed out")); });
            const log = discord.channels[channelId].log.filter(({ id }) => !after || BigInt(id) > BigInt(after));
            return Promise.resolve((after ? log.slice(0, limit) : log.slice(-limit)).reverse());
        }
    });
    await discord.connect(alice, bob);
    alice.isOnline = false;
    isSlow = true;
    await discord.addDevice(ALICE).engine.start(dm);
    for (let i = 0; i < 4; i++) {
        await discord.pass(70_000);
        discord.send(dm, ALICE, "plain");
    }
    isSlow = false;
    fail!();
    await discord.pass(300_000);
    assert(bob.engine.getRecord(dm)!.dm!.offer);
});

test("encryption that was off is turned on again once", async () => {
    const discord = createDiscord();
    const [alice, bob, carol] = [ALICE, BOB, CAROL].map(id => discord.addDevice(id));
    await discord.connect(alice, bob);
    const starting = alice.engine.start(GROUP);
    await discord.pass();
    await starting;
    const count = (device: Device, name: string) => device.events.filter(event => event === name).length;
    assert.equal(count(bob, "secured"), 2);
    assert.equal(count(bob, "group-secured"), 1);
    assert.equal(count(alice, "group-secured"), 0);
    assert.equal(count(carol, "secured"), 1);
});

test("a fake text doesn't make a chat secure", async () => {
    const discord = createDiscord();
    const alice = discord.addDevice(ALICE);
    const dm = discord.getDm(ALICE, BOB);
    const fake = toBase64(new Uint8Array([...MAGIC, 1, 0, 0, 0, 1, ...new Uint8Array(8), 1, 2]));
    alice.engine.onShown(dm, [discord.send(dm, BOB, fake)]);
    await discord.pass();
    assert.equal(await discord.say(alice, dm, "hi"), "plain");
});

const runRandom = async (seed: number) => {
    const random = createRandom(`run ${seed}`);
    const next = (max: number) => (random(2)[0] * 256 + random(2)[1]) % max;
    const discord = createDiscord();
    const devices = [ALICE, BOB, CAROL].map(id => discord.addDevice(id, {}, `${seed} ${id}`));
    discord.channels[GROUP].userIds = [ALICE, BOB, CAROL];
    const dms = [[0, 1], [0, 2], [1, 2]].map(([a, b]) => discord.getDm(devices[a].userId, devices[b].userId));
    const canUse = (device: Device, channelId: string) => discord.channels[channelId].userIds.includes(device.userId);
    const say = async (device: Device, channelId: string, text: string) => {
        const wasSecure = device.engine.isSecure(channelId);
        const message = await discord.say(device, channelId, text).catch(error => `failed: ${error.message}`);
        assert(!wasSecure || message !== "plain", "Sent without a key");
        return message;
    };

    for (let i = 20 + next(40); i > 0; i--) {
        const device = devices[next(3)];
        const channelId = [...dms, GROUP][next(4)];
        switch (next(8)) {
            case 0: {
                if (!device.isOnline || !canUse(device, channelId) || device.engine.isSecure(channelId)) break;
                const starting = device.engine.start(channelId).catch(() => { });
                await discord.pass(next(20_000));
                if (next(2)) await discord.pass();
                void starting;
                break;
            }
            case 1:
                device.isOnline = !device.isOnline;
                if (device.isOnline) void (next(2) ? device.restart() : device.engine.onConnected());
                break;
            case 2: if (device.isOnline) void device.restart(); break;
            case 3: {
                const { log } = discord.channels[channelId];
                const message = log.at(-1 - next(3));
                // Only people who are online notice that
                if (message && devices.every(({ isOnline }) => isOnline)) discord.remove(channelId, message.id);
                break;
            }
            case 4: await discord.pass(next(2) ? next(86_400_000) : ROTATE_AFTER_MS); break;
            default: {
                if (!device.isOnline || !canUse(device, channelId)) break;
                await say(device, channelId, "x");
            }
        }
        await discord.pass(next(3000));
    }

    devices.forEach(device => { device.isOnline = true; });
    for (let round = 0; round < 4; round++) {
        devices.forEach(({ engine }) => void engine.onConnected());
        await discord.pass(200_000);
        for (const device of devices) for (const channelId of dms) if (canUse(device, channelId)) {
            void device.engine.sync(channelId);
            await say(device, channelId, "y");
            await discord.pass(100_000);
        }
    }
    for (const channelId of [...dms, GROUP]) {
        const people = devices.filter(device => canUse(device, channelId));
        for (const device of people) {
            const message = await say(device, channelId, "end");
            await discord.pass(60_000);
            if (typeof message === "string") {
                // Two exchanges that crossed each other can need the user
                const isWaiting = people.some(({ engine }) => { const { dm } = engine.getRecord(channelId) ?? {}; return dm?.offer || dm?.pending; });
                assert(message === "plain" || message === "blocked" && isWaiting || channelId === GROUP && ["not-let-in", "no-copy"].includes(message), message);
                continue;
            }
            const readers = people.filter(({ engine }) => channelId !== GROUP || engine.getRecord(GROUP)?.group?.current?.keyId === device.engine.getRecord(GROUP)?.group?.current?.keyId);
            readers.forEach(reader => assert.equal(discord.see(reader, channelId, message), "end"));
            if (channelId !== GROUP) assert.equal(readers.length, 2);
        }
    }
};

test("random chats", { timeout: 300_000 }, async () => {
    const end = Date.now() + Number(process.env.SECONDS ?? 3) * 1000;
    const first = Number(process.env.SEED ?? 1);
    let seed = first;
    for (; Date.now() < end; seed++) {
        try {
            await runRandom(seed);
        } catch (error) {
            throw new Error(`Seed ${seed}: ${(error as Error).stack}`);
        }
    }
    console.log(`${seed - first} random engine runs`);
});
