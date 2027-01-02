/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Key exchanges between simulated devices in a simulated chat, with a fuzzer and attacks by Discord.
// Run with: pnpm tsx --test src/plugins/secureChats/protocol/chat.test.ts
// For more runs: SECONDS=50 SEED=1000000 pnpm tsx --test ...

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromBase64, toBase64, toHex, toSnowflake } from "./bytes";
import { ALICE, BOB, createRandom, deriveKey, DM } from "./createVectors";
import { accept, confirmByUse, createState, decline, DmEvent, DmState, findKey, getEntries, getOutbox, getRequests, getSendKey, handle, handleDeleted, handleDeviceKeys, restoreBackup, rotate, ROTATE_AFTER_MS, shouldRotate, start, verify } from "./dm";
import { Chat, getSafetyCode, hashInit } from "./handshake";
import { MAX_LENGTH, toText } from "./messages";

interface Message { id: string; senderId: string; text: string; }

interface Device {
    name: string;
    chat: Chat;
    state: DmState;
    events: DmEvent[];
    /** How many messages of the chat it has handled */
    position: number;
    inFlight: string[];
    random: ReturnType<typeof createRandom>;
    /** Messages that Discord hides from it */
    hidden: Set<string>;
}

const START = 1_798_761_600_000;
let devicesMade = 0;

const createServer = () => ({ log: [] as Message[], now: START });
type Server = ReturnType<typeof createServer>;

const createDevice = (userId: string, { linkKey, passwordKey }: Partial<Chat> = {}): Device => ({
    name: `${userId === ALICE ? "alice" : "bob"} ${devicesMade}`,
    chat: { channelId: DM, userId, partnerId: userId === ALICE ? BOB : ALICE, linkKey, passwordKey },
    state: createState(), events: [], position: 0, inFlight: [], random: createRandom(`device ${devicesMade++}`), hidden: new Set()
});

const post = (server: Server, senderId: string, text: string) => {
    server.now += 1000;
    const message = { id: String(BigInt(toSnowflake(server.now)) + BigInt(server.log.length)), senderId, text };
    server.log.push(message);
    return message;
};

const read = (server: Server, device: Device, count = Infinity) => {
    for (; device.position < server.log.length && count > 0; count--) {
        const message = server.log[device.position++];
        if (message.text === "" || device.hidden.has(message.id)) continue;
        const { state, events } = handle(device.state, device.chat, message, server.now, device.random);
        device.state = state;
        device.events.push(...events);
        if (message.senderId === device.chat.userId) device.inFlight = device.inFlight.filter(text => text !== message.text);
    }
};

const write = (server: Server, device: Device) => {
    const texts = getOutbox(device.state).map(toText).filter(text => !device.inFlight.includes(text));
    device.inFlight.push(...texts);
    return texts.map(text => post(server, device.chat.userId, text));
};

/** Everybody is online until nothing happens anymore. Returns whether that happened */
const settle = (server: Server, ...devices: Device[]) => {
    for (let round = 0; round < 60; round++) {
        const before = server.log.length;
        for (const device of devices) {
            read(server, device);
            write(server, device);
        }
        if (server.log.length === before) return true;
    }
    return false;
};

const settleWithRequests = (server: Server, ...devices: Device[]) => {
    for (let i = 0; i < 4; i++) {
        assert(settle(server, ...devices), "The devices never stop posting");
        devices.forEach(({ chat, state }) => getRequests(state).forEach(text => post(server, chat.userId, text)));
    }
    assert(settle(server, ...devices), "The devices never stop posting");
};

const begin = (device: Device) => { device.state = start(device.state, device.chat, device.random); };
const renew = (device: Device) => { device.state = rotate(device.state, device.chat, device.random); };
const acceptOffer = (server: Server, device: Device) => {
    device.state = accept(device.state, device.chat, device.state.offer!, server.now, device.random);
};

const assertSame = (...devices: Device[]) => {
    assert(devices[0].state.session, "No key");
    devices.forEach(({ name, state }) => assert.equal(state.session?.keyId, devices[0].state.session!.keyId, name));
};
const assertCanSend = (...devices: Device[]) => devices.forEach(({ name, state }) => assert.equal(getSendKey(state), state.session, name));

const link = (name: string) => ({ linkKey: createRandom(name)(32) });
const connect = (aliceCount = 1, bobCount = 1) => {
    const server = createServer();
    const devices = [
        ...Array.from({ length: aliceCount }, () => createDevice(ALICE, aliceCount > 1 ? link("alice") : {})),
        ...Array.from({ length: bobCount }, () => createDevice(BOB, bobCount > 1 ? link("bob") : {}))
    ];
    begin(devices[0]);
    settle(server, ...devices);
    assertSame(...devices);
    return { server, devices, alice: devices[0], bob: devices[aliceCount] };
};

/** Gives a device messages that only it sees, like a malicious Discord could */
const inject = (server: Server, victim: Device, senderId: string, text: string, others: Device[] = []) => {
    const message = post(server, senderId, text);
    others.forEach(({ hidden }) => hidden.add(message.id));
    read(server, victim);
    return message;
};

test("a handshake gives both the same key and code in three messages", () => {
    const { server, alice, bob } = connect();
    assert.equal(server.log.length, 3);
    server.log.forEach(({ text }) => assert(text.length <= MAX_LENGTH));
    assert.equal(getSafetyCode(alice.state.session!), getSafetyCode(bob.state.session!));
    assert.deepEqual([...alice.events, ...bob.events], ["established", "established"]);
    assertCanSend(alice, bob);
    assert(!JSON.stringify([alice.state, bob.state]).includes("seed"));
});

test("both start at once, or the friend installs the plugin later", () => {
    for (const isLate of [false, true]) {
        const server = createServer();
        const alice = createDevice(ALICE);
        const bob = createDevice(BOB);
        begin(alice);
        write(server, alice);
        if (isLate) {
            read(server, alice);
            bob.position = server.log.length;
        }
        begin(bob);
        write(server, bob);
        settleWithRequests(server, alice, bob);
        assertSame(alice, bob);
        assertCanSend(alice, bob);
    }
});

test("rotations keep the verification and wait for the partner", () => {
    const { server, alice, bob } = connect();
    const old = alice.state.session!;
    alice.state = verify(alice.state, old.keyId);
    bob.state = verify(bob.state, "other");
    assert(alice.state.isVerified && !bob.state.isVerified);
    bob.state = verify(bob.state, old.keyId);
    assert(!shouldRotate(alice.state, server.now) && shouldRotate(alice.state, server.now + ROTATE_AFTER_MS));

    renew(alice);
    settle(server, alice);
    server.now += 100 * ROTATE_AFTER_MS;
    assert.equal(alice.state.session, old);
    assertCanSend(alice);
    settle(server, alice, bob);
    assertSame(alice, bob);
    assert.equal(alice.state.session!.epoch, 2);
    assert(alice.state.isVerified && bob.state.isVerified);
    assert.notEqual(getSafetyCode(alice.state.session!), getSafetyCode(old));
    assert(!JSON.stringify(alice.state.history).includes("root"));
});

test("both rotate at once: the later one in the chat counts", () => {
    for (const isAliceFirst of [true, false]) {
        const { server, alice, bob } = connect();
        renew(alice);
        renew(bob);
        const [first, second] = isAliceFirst ? [alice, bob] : [bob, alice];
        write(server, first);
        write(server, second);
        settle(server, alice, bob);
        assertSame(alice, bob);
        assert.equal(alice.state.session!.epoch, 2);
        assert.equal(alice.state.session!.initiatorId, second.chat.userId);
    }
});

test("an init that was ignored is answered if it is posted again", () => {
    for (const isFirst of [true, false]) {
        const server = createServer();
        const [alice, bob] = isFirst ? [createDevice(ALICE), createDevice(BOB)] : connect().devices;
        alice.position = bob.position = 0;
        [alice, bob].forEach(isFirst ? begin : renew);
        // Alice sees it before hers is in the chat, and Bob never sees his own
        const [init] = write(server, bob);
        read(server, alice);
        init.text = "";
        bob.inFlight = [];
        write(server, alice);
        read(server, bob);
        settleWithRequests(server, alice, bob);
        assertSame(alice, bob);
        assertCanSend(alice, bob);
        assert.equal(alice.state.session!.epoch, isFirst ? 1 : 2);
    }
});

test("deleted messages are posted again", () => {
    for (const index of [0, 1, 2]) {
        for (const isNoticed of [true, false]) {
            const { server, alice, bob } = connect();
            renew(alice);
            const order = [alice, bob, alice];
            order.slice(0, index).forEach(device => {
                read(server, device);
                write(server, device);
            });
            read(server, order[index]);
            const [message] = write(server, order[index]);
            read(server, order[index]);
            const { text } = message;
            message.text = "";
            if (isNoticed) order[index].state = handleDeleted(order[index].state, text);
            settleWithRequests(server, alice, bob);
            // Nobody can know that there was an init. Its sender asks for the reply, and then finds out
            if (index === 0 && !isNoticed) {
                server.now += ROTATE_AFTER_MS;
                assert(shouldRotate(bob.state, server.now));
                renew(bob);
                settleWithRequests(server, alice, bob);
            }
            assertSame(alice, bob);
            assert.equal(alice.state.session!.epoch, 2);
        }
    }
});

test("a message with the new key makes up for a deleted confirmation", () => {
    const { server, alice, bob } = connect();
    renew(alice);
    write(server, alice);
    read(server, bob);
    write(server, bob);
    read(server, alice);
    const [confirm] = write(server, alice);
    read(server, alice);
    confirm.text = "";
    read(server, bob);
    const { keyId } = alice.state.session!;
    assert(findKey(bob.state, keyId, server.now));
    bob.state = confirmByUse(bob.state, bob.chat, keyId, confirm.id, server.now, bob.random).state;
    assertSame(alice, bob);
});

test("a new key of the partner blocks everything until it is accepted", () => {
    const { server, alice, bob } = connect();
    alice.state = verify(alice.state, alice.state.session!.keyId);
    const old = alice.state.session!;
    bob.state = createState();
    begin(bob);
    settleWithRequests(server, alice, bob);
    assert.equal(alice.state.offer?.kind, "new");
    assert.equal(getSendKey(alice.state), "blocked");
    assert.equal(bob.state.session, undefined);
    assert.equal(accept(alice.state, alice.chat, { kind: "unlinked" }, 0, alice.random), alice.state);

    acceptOffer(server, alice);
    assert.equal(getSendKey(alice.state), "blocked");
    settle(server, alice, bob);
    assertSame(alice, bob);
    assertCanSend(alice, bob);
    assert(!alice.state.isVerified);
    assert.equal(findKey(alice.state, old.keyId, server.now + 1000)!.isOutdated, true);
    assert.equal(findKey(alice.state, old.keyId, START)!.isOutdated, false);
});

test("a declined key keeps the old one, also after accepting one that nobody finishes", () => {
    for (const isAccepted of [false, true]) {
        const { server, alice, bob } = connect();
        const mallory = createDevice(BOB);
        begin(mallory);
        inject(server, alice, BOB, toText(getOutbox(mallory.state)[0]), [bob]);
        assert.equal(getSendKey(alice.state), "blocked");
        if (isAccepted) acceptOffer(server, alice);
        assert.equal(getSendKey(alice.state), "blocked");
        alice.state = decline(alice.state);
        settle(server, alice, bob);
        assertSame(alice, bob);
        assertCanSend(alice, bob);
        renew(alice);
        settle(server, alice, bob);
        assertSame(alice, bob);
    }
});

test("only the init that the user was asked about is accepted", () => {
    const { server, alice, bob } = connect();
    bob.state = createState();
    begin(bob);
    settle(server, alice, bob);
    const { offer } = alice.state;
    acceptOffer(server, alice);
    const mallory = createDevice(BOB);
    begin(mallory);
    inject(server, alice, BOB, toText(getOutbox(mallory.state)[0]), [bob]);
    assert.equal(alice.state.offer?.kind, "new");
    assert.notEqual(alice.state.offer, offer);
    const attack = getOutbox(alice.state).map(toText);
    attack.forEach(text => post(server, ALICE, text));
    read(server, mallory);
    getOutbox(mallory.state).forEach(bytes => inject(server, alice, BOB, toText(bytes)));
    assert.equal(getSendKey(alice.state), "blocked");
    assert.equal(alice.state.session!.epoch, 1);
});

test("both start from the beginning", () => {
    const { server, alice, bob } = connect();
    begin(alice);
    begin(bob);
    assert.equal(getSendKey(alice.state), "blocked");
    write(server, alice);
    write(server, bob);
    settleWithRequests(server, alice, bob);
    assertSame(alice, bob);
    assertCanSend(alice, bob);
});

test("starting again doesn't unblock the old key", () => {
    const { server, alice, bob } = connect();
    const mallory = createDevice(BOB);
    begin(mallory);
    inject(server, alice, BOB, toText(getOutbox(mallory.state)[0]), [bob]);
    begin(alice);
    assert.equal(getSendKey(alice.state), "blocked");
});

test("a rotation doesn't take back a warning", () => {
    const { server, alice, bob } = connect();
    renew(alice);
    write(server, alice);
    read(server, alice);
    const mallory = createDevice(BOB);
    begin(mallory);
    inject(server, alice, BOB, toText(getOutbox(mallory.state)[0]), [bob]);
    settle(server, alice, bob);
    assert.equal(alice.state.session!.epoch, 2);
    assert.equal(getSendKey(alice.state), "blocked");
});

test("an old backup of the partner leads to a warning", () => {
    const { server, alice, bob } = connect();
    const backup = bob.state;
    for (let i = 0; i < 2; i++) {
        renew(alice);
        settle(server, alice, bob);
    }
    bob.state = backup;
    renew(bob);
    settle(server, alice, bob);
    assert.equal(alice.state.offer?.kind, "old");
    acceptOffer(server, alice);
    settle(server, alice, bob);
    assert.equal(bob.state.offer?.kind, "new");
    acceptOffer(server, bob);
    settle(server, alice, bob);
    assertSame(alice, bob);
    assertCanSend(alice, bob);
});

test("a stolen old key can't replace one that was compared later", () => {
    const { server, alice, bob } = connect();
    const thief = createDevice(BOB);
    thief.state = bob.state;
    renew(thief);
    inject(server, alice, BOB, toText(getOutbox(thief.state)[0]), [bob]);
    const replies = getOutbox(alice.state).map(toText);
    replies.forEach(text => post(server, ALICE, text));
    thief.position = bob.position = server.log.length - 2;
    read(server, thief);
    const confirm = toText(getOutbox(thief.state)[0]);

    bob.position = server.log.length;
    renew(alice);
    settle(server, alice, bob);
    assertSame(alice, bob);
    alice.state = verify(alice.state, alice.state.session!.keyId);
    inject(server, alice, BOB, confirm);
    assertSame(alice, bob);
});

test("somebody in the middle leads to different codes", () => {
    const { alice } = connect();
    const { bob } = connect();
    assert.notEqual(getSafetyCode(alice.state.session!), getSafetyCode(bob.state.session!));
});

test("a shared password is checked", () => {
    for (const [password, result] of [["a", "matches"], ["b", "differs"], [undefined, "missing"]] as const) {
        const key = (text?: string) => text === undefined ? {} : { passwordKey: deriveKey(text, new Uint8Array(1), 1) };
        const server = createServer();
        const alice = createDevice(ALICE, key("a"));
        const bob = createDevice(BOB, key(password));
        begin(alice);
        settle(server, alice, bob);
        assertSame(alice, bob);
        assert.equal(alice.state.session!.password, result);
        assert.equal(bob.state.session!.password, password && result);
    }
});

// Linked devices

test("linked devices get every key", () => {
    const { server, devices } = connect(2, 2);
    devices.forEach(device => { device.state = verify(device.state, device.state.session!.keyId); });
    renew(devices[3]);
    settle(server, ...devices);
    assertSame(...devices);
    devices.forEach(({ state }) => assert(state.isVerified && state.session!.epoch === 2));
    assertCanSend(...devices);
});

test("Discord can't use one device to give another its key", () => {
    for (const isVictimInitiator of [false, true]) {
        for (const rotations of [0, 1, 2]) {
            const { server, devices: [phone, pc, bob] } = connect(2, 1);
            pc.state = verify(pc.state, pc.state.session!.keyId);
            const before = pc.state.session!;
            // The phone never saw the real handshake
            phone.state = createState();
            const mallory = createDevice(BOB);
            mallory.position = server.log.length;
            begin(isVictimInitiator ? phone : mallory);
            const startOfAttack = server.log.length;
            pc.position = bob.position = Infinity;
            settle(server, phone, mallory);
            for (let i = 0; i < rotations; i++) {
                renew(mallory);
                settle(server, phone, mallory);
            }
            assertSame(phone, mallory);
            // The computer can get any part of it
            for (const isShown of [() => true, (text: string) => text !== server.log[startOfAttack].text, (_: string, i: number) => i >= 3 * rotations]) {
                const victim: Device = { ...pc, hidden: new Set() };
                server.log.slice(startOfAttack).filter(({ text }, i) => isShown(text, i)).forEach(message => {
                    victim.state = handle(victim.state, victim.chat, message, server.now, victim.random).state;
                });
                assert.equal(victim.state.session, before);
                assert(victim.state.isVerified);
            }
        }
    }
});

test("accepting on one linked device counts for the other one", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    bob.state = createState();
    begin(bob);
    settle(server, phone, pc, bob);
    assert(phone.state.offer && pc.state.offer);
    acceptOffer(server, pc);
    settle(server, phone, pc, bob);
    assertSame(phone, pc, bob);
    assertCanSend(phone, pc, bob);
});

test("a device that was offline can't bring back an old key", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    renew(phone);
    renew(pc);
    write(server, phone);
    write(server, pc);
    settle(server, phone, bob);
    for (let i = 0; i < 2; i++) {
        renew(phone);
        settle(server, phone, bob);
    }
    settle(server, phone, pc, bob);
    assertSame(phone, pc, bob);
    assertCanSend(phone, pc, bob);
    const { keyId } = phone.state.session!;
    for (const message of server.log.slice()) inject(server, pc, message.senderId, message.text);
    assert.equal(pc.state.session!.keyId, keyId);
});

test("devices catch up with keys from a linked device, but only forwards", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    for (let i = 0; i < 2; i++) {
        renew(phone);
        settle(server, phone, bob);
    }
    const old = pc.state;
    const keys = getEntries(phone.state);
    pc.state = handleDeviceKeys(old, keys, server.now, server.now).state;
    assert.deepEqual(getEntries(pc.state), keys);
    assertSame(phone, pc, bob);
    assert.equal(pc.state.history.length, 2);
    assert.equal(handleDeviceKeys(pc.state, keys.slice(0, 2), 0, 0).state.session, pc.state.session);
    const { state } = handleDeviceKeys(old, getEntries(connect().alice.state), 0, 0);
    assert.equal(state.session, old.session);
    assert.equal(state.offer?.kind, "device");
});

test("a device that isn't linked can't fall back to a password", () => {
    const server = createServer();
    const phone = createDevice(ALICE);
    const pc = createDevice(ALICE);
    const bob = createDevice(BOB);
    begin(pc);
    settle(server, pc, bob);
    assert.equal(getSendKey(phone.state), undefined);
    read(server, phone);
    assert.equal(getSendKey(phone.state), "blocked");
    assert(phone.events.includes("other-device"));
});

// Found in reviews

/** Alice's phone accepts, or not, while Mallory pretends to be Bob */
const attack = () => {
    const setup = connect(2, 1);
    const { server, devices: [phone, pc, bob] } = setup;
    const mallory = createDevice(BOB);
    mallory.position = server.log.length;
    begin(mallory);
    const [init] = write(server, mallory);
    bob.position = Infinity;
    return { ...setup, phone, pc, mallory, init, key: pc.state.session! };
};

test("a linked device doesn't use a key that the user took back", () => {
    for (const isPcLate of [false, true]) {
        const { server, phone, pc, mallory, key } = attack();
        read(server, phone);
        if (!isPcLate) read(server, pc);
        acceptOffer(server, phone);
        write(server, phone);
        read(server, phone);
        phone.state = decline(phone.state);
        if (!isPcLate) pc.state = decline(pc.state);
        settle(server, phone, pc, mallory);
        assert.equal(pc.state.session, key);
        assert.equal(getSendKey(pc.state), "blocked");
        assert.equal(phone.state.offer?.kind, "confirmed");
        assert.equal(getSendKey(phone.state), "blocked");
    }
});

test("keys of a linked device don't take back a start from the beginning", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    renew(phone);
    settle(server, phone, bob);
    begin(pc);
    pc.state = handleDeviceKeys(pc.state, getEntries(phone.state), server.now, server.now).state;
    assertSame(phone, pc);
    assert.equal(getSendKey(pc.state), "blocked");
    assert(pc.state.pending);
});

test("no root of a key that was replaced is left", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    begin(bob);
    write(server, bob);
    read(server, phone);
    acceptOffer(server, phone);
    write(server, phone);
    settle(server, phone, bob);
    // The computer gets it while it waits for something else, and already has the reply
    begin(pc);
    settle(server, pc);
    renew(phone);
    settleWithRequests(server, phone, bob, pc);
    [phone, pc, bob].forEach(checkState);
});

test("a backup that is one key old leads to a warning", () => {
    const { server, alice, bob } = connect();
    const backup = bob.state;
    renew(alice);
    settle(server, alice, bob);
    bob.state = backup;
    renew(bob);
    settleWithRequests(server, alice, bob);
    assert.equal(alice.state.offer?.kind, "old");
    acceptOffer(server, alice);
    settle(server, alice, bob);
    acceptOffer(server, bob);
    settle(server, alice, bob);
    assertSame(alice, bob);
    assertCanSend(alice, bob);
});

test("starting many times while the partner is offline still works", () => {
    const server = createServer();
    const [alice, bob] = [createDevice(ALICE), createDevice(BOB)];
    for (let i = 0; i < 20; i++) {
        begin(bob);
        write(server, bob);
        read(server, bob);
    }
    settle(server, alice, bob);
    assertSame(alice, bob);
});

test("forged inits can't stop a handshake forever", () => {
    const server = createServer();
    const [alice, bob] = [createDevice(ALICE), createDevice(BOB)];
    for (let i = 0; i < 9; i++) {
        const mallory = createDevice(BOB);
        begin(mallory);
        post(server, BOB, toText(getOutbox(mallory.state)[0]));
        settle(server, alice);
    }
    bob.position = server.log.length;
    begin(bob);
    settle(server, alice, bob);
    server.now += 2 * 24 * 3600 * 1000;
    settleWithRequests(server, alice, bob);
    assertSame(alice, bob);
});

test("taking back an accepted key is noticed if the partner already uses it", () => {
    for (const isAlicesIdea of [false, true]) {
        const { server, alice, bob } = connect();
        begin(alice);
        write(server, alice);
        read(server, bob);
        acceptOffer(server, bob);
        write(server, bob);
        read(server, bob);
        read(server, alice);
        const decliner = isAlicesIdea ? alice : bob;
        decliner.state = decline(decliner.state);
        settleWithRequests(server, alice, bob);
        if (isAlicesIdea) {
            // Her confirmation may have been on its way already
            assertSame(alice, bob);
            assertCanSend(alice, bob);
        } else {
            assert.equal(bob.state.offer?.kind, "confirmed");
            acceptOffer(server, bob);
            assertSame(alice, bob);
            assertCanSend(alice, bob);
        }
    }
});

test("accepting doesn't drop a rotation that is almost done", () => {
    const { server, alice, bob } = connect();
    renew(alice);
    write(server, alice);
    read(server, bob);
    write(server, bob);
    read(server, alice);
    write(server, alice);
    const mallory = createDevice(BOB);
    begin(mallory);
    const message = { id: server.log.at(-1)!.id, senderId: BOB, text: toText(getOutbox(mallory.state)[0]) };
    alice.state = handle(alice.state, alice.chat, message, server.now, alice.random).state;
    acceptOffer(server, alice);
    alice.state = decline(alice.state);
    settle(server, alice, bob);
    assertSame(alice, bob);
    assert.equal(alice.state.session!.epoch, 2);
    assertCanSend(alice, bob);
});

test("the partner can confirm a reply that was on its way when a newer init arrived", () => {
    const { server, devices: [alice, bob, otherBob] } = connect(1, 2);
    renew(bob);
    renew(otherBob);
    write(server, bob);
    read(server, alice);
    write(server, otherBob);
    write(server, alice);
    settle(server, bob, otherBob, alice);
    settleWithRequests(server, bob, otherBob, alice);
    assertSame(alice, bob, otherBob);
    assert.equal(alice.state.session!.epoch, 2);
});

test("a rotation doesn't drop an accepted reply", () => {
    const { server, devices: [alice, bob, otherBob] } = connect(1, 2);
    const fresh = createDevice(BOB, link("bob"));
    fresh.position = server.log.length;
    renew(otherBob);
    begin(fresh);
    write(server, fresh);
    read(server, alice);
    acceptOffer(server, alice);
    write(server, otherBob);
    settleWithRequests(server, alice, fresh);
    assertSame(alice, fresh);
    assertCanSend(alice, fresh);
    assert(bob.state.session);
});

test("a device that isn't linked can still finish its own start", () => {
    const server = createServer();
    const [phone, pc, bob] = [createDevice(ALICE), createDevice(ALICE), createDevice(BOB)];
    begin(phone);
    settle(server, phone, bob);
    begin(pc);
    write(server, pc);
    settle(server, pc, bob);
    acceptOffer(server, bob);
    settle(server, pc, bob);
    assertSame(pc, bob);
    assertCanSend(pc, bob);
});

test("a linked device notices a new start that it can't follow", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    for (let i = 0; i < 3; i++) {
        renew(phone);
        settle(server, phone, pc, bob);
    }
    const position = server.log.length;
    begin(phone);
    settle(server, phone, bob);
    acceptOffer(server, bob);
    settle(server, phone, bob);
    server.log.slice(position).forEach(message => { message.text = ""; });
    renew(phone);
    settle(server, phone, bob);
    settleWithRequests(server, phone, pc, bob);
    assert(pc.events.includes("behind"));
    assertSame(phone, pc, bob);
});

/** Two own devices that were linked after both had a key */
const linkLate = () => {
    const server = createServer();
    const [phone, pc, bob] = [createDevice(ALICE, link("alice")), createDevice(ALICE, link("alice")), createDevice(BOB)];
    begin(phone);
    settle(server, phone, bob);
    const old = bob.state;
    const other = createDevice(BOB);
    other.position = pc.position = server.log.length;
    begin(pc);
    settle(server, pc, other);
    phone.position = bob.position = server.log.length;
    const keys = [phone, pc].map(({ state }) => getEntries(state));
    phone.state = handleDeviceKeys(phone.state, keys[1], server.now, server.now).state;
    pc.state = handleDeviceKeys(pc.state, keys[0], server.now, server.now).state;
    return { server, phone, pc, bob, old };
};

test("linked devices agree on one of two keys, also if the user accepts on both", () => {
    for (const isAtOnce of [false, true]) {
        const { server, phone, pc } = linkLate();
        assert(phone.state.offer && pc.state.offer);
        acceptOffer(server, phone);
        if (isAtOnce) acceptOffer(server, pc);
        settle(server, phone, pc);
        if (isAtOnce) {
            assert.equal(getSendKey(phone.state), "blocked");
            assert.equal(getSendKey(pc.state), "blocked");
            acceptOffer(server, phone);
            settle(server, phone, pc);
        }
        assertSame(phone, pc);
        assertCanSend(phone, pc);
    }
});

test("a declined key of a linked device doesn't come back", () => {
    const { server, phone, pc, bob } = linkLate();
    pc.state = decline(pc.state);
    phone.state = decline(phone.state);
    const { session } = pc.state;
    bob.hidden = pc.hidden;
    renew(phone);
    settle(server, phone, bob);
    const keys = [...getEntries(pc.state).slice(-1).map(key => ({ ...key, kind: 2, until: 1 })), ...getEntries(phone.state).filter(({ keyId }) => keyId !== session!.keyId).map((key, i) => i ? key : { ...key, previous: session!.keyId })];
    pc.state = handleDeviceKeys(pc.state, keys, server.now, server.now).state;
    assert.equal(pc.state.session, session);
    assert.equal(pc.state.offer?.kind, "device");
});

test("declined keys don't stop a linked device from catching up", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    for (let i = 0; i < 3; i++) {
        renew(phone);
        settle(server, phone, bob);
        phone.state = decline({ ...phone.state, offer: { kind: "device", session: connect().alice.state.session! } });
    }
    pc.state = handleDeviceKeys(pc.state, getEntries(phone.state), server.now, server.now).state;
    assertSame(phone, pc, bob);
});

test("only the last key that the user accepted counts", () => {
    const { server, alice, bob } = connect();
    const [mallory, newBob] = [createDevice(BOB), createDevice(BOB)];
    mallory.position = newBob.position = bob.position = server.log.length;
    begin(mallory);
    write(server, mallory);
    read(server, alice);
    acceptOffer(server, alice);
    write(server, alice);
    begin(newBob);
    write(server, newBob);
    read(server, alice);
    acceptOffer(server, alice);
    write(server, alice);
    settle(server, mallory);
    read(server, alice);
    assert.equal(alice.state.offer?.kind, "confirmed");
    assert.equal(alice.state.session!.epoch, 1);
    assert.equal(getSendKey(alice.state), "blocked");
});

test("an early reply can't replace a key that was verified later", () => {
    const server = createServer();
    const [alice, bob, mallory] = [createDevice(ALICE), createDevice(BOB), createDevice(BOB)];
    begin(mallory);
    write(server, mallory);
    read(server, alice);
    write(server, alice);
    read(server, mallory);
    bob.position = server.log.length;
    begin(bob);
    write(server, bob);
    read(server, alice);
    write(server, alice);
    settle(server, bob);
    // Discord makes a warning right before the confirmation
    const confirm = server.log.pop()!;
    alice.state = { ...alice.state, isSecure: true };
    const other = createDevice(BOB);
    begin(other);
    post(server, BOB, toText(getOutbox(other.state)[0]));
    server.log.push(confirm);
    read(server, alice);
    assertSame(alice, bob);
    alice.state = verify(alice.state, bob.state.session!.keyId);
    write(server, mallory);
    read(server, alice);
    assertSame(alice, bob);
    assert(alice.state.isVerified);
    assert.equal(getSendKey(alice.state), "blocked");
});

test("other warnings don't hide that the partner uses a declined key", () => {
    const { server, alice, bob } = connect();
    begin(bob);
    write(server, bob);
    read(server, alice);
    acceptOffer(server, alice);
    write(server, alice);
    alice.state = decline(alice.state);
    settle(server, bob);
    read(server, alice);
    const mallory = createDevice(BOB);
    begin(mallory);
    inject(server, alice, BOB, toText(getOutbox(mallory.state)[0]), [bob]);
    assert.equal(alice.state.offer?.kind, "confirmed");
    alice.state = decline(alice.state);
    const key = findKey(alice.state, bob.state.session!.keyId, server.now);
    assert(key?.isOutdated);
});

test("a backup that is one key old leads to a warning, also if both rotate", () => {
    for (const isBobFirst of [false, true]) {
        const { server, alice, bob } = connect();
        const backup = bob.state;
        renew(alice);
        settle(server, alice, bob);
        bob.state = backup;
        for (const device of isBobFirst ? [bob, alice] : [alice, bob]) {
            renew(device);
            write(server, device);
        }
        settleWithRequests(server, alice, bob);
        assert.equal(alice.state.offer?.kind, "old");
    }
});

test("a restored backup isn't used before there is a new key", () => {
    for (const isOld of [false, true]) {
        const { server, alice, bob } = connect();
        bob.state = verify(bob.state, bob.state.session!.keyId);
        const backup = getEntries(bob.state);
        if (isOld) {
            renew(alice);
            settle(server, alice, bob);
        }
        bob.state = restoreBackup(createState(), backup, server.now, server.now).state;
        assert.equal(getSendKey(bob.state), "blocked");
        assert(!bob.state.isVerified && shouldRotate(bob.state, server.now));
        renew(bob);
        settleWithRequests(server, alice, bob);
        if (isOld) {
            assert.equal(alice.state.offer?.kind, "old");
            assert.equal(getSendKey(bob.state), "blocked");
        } else {
            assertSame(alice, bob);
            assertCanSend(alice, bob);
            assert(!bob.state.isVerified);
        }
    }
});

test("messages from before a rotation aren't marked as old", () => {
    const { server, alice, bob } = connect();
    const { keyId } = alice.state.session!;
    const before = server.now;
    server.now += ROTATE_AFTER_MS;
    renew(alice);
    settle(server, alice, bob);
    assert.equal(findKey(bob.state, keyId, before)?.isOutdated, false);
    assert.equal(findKey(bob.state, keyId, server.now + 60_000)?.isOutdated, false);
    assert.equal(findKey(bob.state, keyId, server.now + 3_600_000)?.isOutdated, true);
});

test("nothing leads back to a password once there was a key", () => {
    const { server, alice, bob } = connect();
    renew(alice);
    write(server, alice);
    const empty = createDevice(BOB);
    empty.position = server.log.length - 1;
    read(server, empty);
    assert.equal(getSendKey(empty.state), "blocked");
    settle(server, alice, bob);
    for (const entries of [[], getEntries(alice.state).slice(0, 1), getEntries(alice.state)]) {
        assert.notEqual(getSendKey(handleDeviceKeys(createState(), entries, 0, 0).state), undefined);
    }
});

test("strangers only get an answer if the user wants that", () => {
    for (const isWanted of [true, false]) {
        const server = createServer();
        const [alice, bob] = [createDevice(ALICE), createDevice(BOB)];
        alice.chat.mustAsk = true;
        begin(bob);
        settle(server, alice, bob);
        assert.equal(server.log.length, 1);
        assert.deepEqual(alice.events, ["asked"]);
        assert.equal(getSendKey(alice.state), undefined);
        if (isWanted) acceptOffer(server, alice);
        else alice.state = decline(alice.state);
        settleWithRequests(server, alice, bob);
        assert.equal(getSendKey(alice.state), alice.state.session);
        assert.equal(alice.state.session?.keyId, bob.state.session?.keyId);
        assert.equal(alice.state.session !== undefined, isWanted);
    }
});

// Malicious messages

test("every changed byte is noticed", () => {
    const { server, alice, bob } = connect();
    renew(alice);
    for (const [sender, receiver] of [[alice, bob], [bob, alice], [alice, bob]]) {
        const [{ text, id }] = write(server, sender);
        read(server, sender);
        const bytes = fromBase64(text);
        for (let i = 0; i < bytes.length; i += bytes.length > 300 ? 53 : 1) {
            const changed = bytes.slice();
            changed[i] ^= 128;
            const { state } = handle(receiver.state, receiver.chat, { id, senderId: sender.chat.userId, text: toBase64(changed) }, 0, receiver.random);
            assert.equal(state.session, receiver.state.session);
            assert.deepEqual(getOutbox(state), getOutbox(receiver.state));
            assert.equal(state.offer, undefined);
        }
        read(server, receiver);
    }
    assertSame(alice, bob);
    assert.equal(alice.state.session!.epoch, 2);
});

test("replays do nothing", () => {
    const { server, devices } = connect(2, 1);
    renew(devices[0]);
    settle(server, ...devices);
    renew(devices[2]);
    settle(server, ...devices);
    const keys = devices.map(({ state }) => state.session);
    const log = server.log.slice();
    const replay = (getSender: (senderId: string) => string) => {
        log.forEach(({ senderId, text }) => post(server, getSender(senderId), text));
        const { length } = server.log;
        settle(server, ...devices);
        assert.equal(server.log.length, length);
        devices.forEach(({ state }, i) => assert.equal(state.session, keys[i]));
    };
    replay(senderId => senderId);
    assertCanSend(...devices);
    // Only Discord can change the sender. That can look like a device that isn't linked, but it is only a warning
    replay(senderId => senderId === ALICE ? BOB : ALICE);
    devices.forEach(({ state }) => assert(!state.offer || state.offer.kind === "unlinked"));
});

test("garbage is ignored", () => {
    const { server, alice } = connect();
    const random = createRandom("garbage");
    for (let type = 0; type < 256; type += type < 0x32 ? 1 : 29) {
        for (const length of [0, 1, 9, 60, 177, 1261, 1297]) {
            const text = toBase64(new Uint8Array([...fromBase64("PrivDMv2"), type, ...random(length)]));
            post(server, BOB, text);
            post(server, ALICE, text);
        }
    }
    const { session } = alice.state;
    settle(server, alice);
    assert.equal(alice.state.session, session);
    assert.equal(alice.state.offer, undefined);
});

test("a partner can't make a device post or save endlessly", () => {
    const { server, devices: [phone, pc, bob] } = connect(2, 1);
    const initial = bob.state;
    for (let i = 0; i < 40; i++) {
        bob.state = initial;
        renew(bob);
        post(server, BOB, toText(getOutbox(bob.state)[0]));
        settle(server, phone, pc);
    }
    const posts = server.log.filter(({ senderId }) => senderId === ALICE).length;
    assert(posts <= 12, `${posts} posts`);
    assert(Object.keys(pc.state.replies).length <= 8);
    server.now += ROTATE_AFTER_MS;
    assert(shouldRotate(phone.state, server.now));

    const requests = getRequests({ ...createState(), replies: phone.state.replies, session: phone.state.session });
    const { length } = server.log;
    for (let i = 0; i < 50; i++) requests.forEach(text => post(server, BOB, text));
    settle(server, phone, pc);
    assert(server.log.length - length - 50 * requests.length <= 3 * 10);

    const flood = createServer();
    const alice = createDevice(ALICE);
    for (let i = 0; i < 40; i++) {
        const mallory = createDevice(BOB);
        begin(mallory);
        post(flood, BOB, toText(getOutbox(mallory.state)[0]));
        settle(flood, alice);
    }
    assert(flood.log.length <= 45);
});

// Fuzzer

const SECONDS = Number(process.env.SECONDS ?? 8);
const FIRST_SEED = Number(process.env.SEED ?? 1);

const createNumbers = (seed: number) => {
    let state = seed;
    const next = (limit: number) => {
        state = state + 0x6d2b79f5 | 0;
        let value = Math.imul(state ^ state >>> 15, 1 | state);
        value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
        return ((value ^ value >>> 14) >>> 0) % limit;
    };
    return { next, pick: <T>(items: T[]) => items[next(items.length)] };
};

const checkState = ({ state }: Device) => {
    assert(!(state.session && getSendKey(state) === undefined));
    assert(Object.keys(state.replies).length <= 8 && state.seen.length <= 500);
    assert(!state.history.some(({ keyId }) => Object.values(state.replies).some(({ session }) => session.keyId === keyId)), "An old root is still there");
};

/** How often honest devices could only go on after the users answered a warning */
let asked = 0;

/** Honest devices that go offline, post before they have read everything, and lose messages */
function runHonest(seed: number) {
    const { next, pick } = createNumbers(seed);
    const server = createServer();
    const aliceCount = 1 + next(2);
    const bobCount = 1 + next(2);
    const devices = [
        ...Array.from({ length: aliceCount }, () => createDevice(ALICE, link("alice"))),
        ...Array.from({ length: bobCount }, () => createDevice(BOB, link("bob")))
    ];
    const isStartRace = next(4) === 0;
    if (!isStartRace) {
        begin(devices[0]);
        settle(server, ...devices);
        devices.forEach(device => { if (next(2)) device.state = verify(device.state, device.state.session!.keyId); });
    }
    const verified = devices.map(({ state }) => state.isVerified);

    for (let steps = 5 + next(40); steps > 0; steps--) {
        const device = pick(devices);
        switch (next(8)) {
            case 0: case 1: read(server, device); break;
            case 2: read(server, device, 1 + next(3)); break;
            case 3: case 4: write(server, device); break;
            case 5:
                if (!device.state.session && !device.state.pending && !device.state.ready && !device.state.isSecure && !Object.keys(device.state.replies).length) begin(device);
                break;
            case 6:
                server.now += 1000 * next(20 * 24 * 3600);
                if (shouldRotate(device.state, server.now)) renew(device);
                break;
            case 7: {
                const message = server.log.at(-1 - next(3));
                if (!message?.text || isStartRace || next(3)) break;
                const { text } = message;
                message.text = "";
                devices.filter(({ chat }) => chat.userId === message.senderId).forEach(it => {
                    read(server, it);
                    it.state = handleDeleted(it.state, text);
                    it.inFlight = [];
                });
            }
        }
        checkState(device);
    }
    settleWithRequests(server, ...devices);
    if (isStartRace && !devices.some(({ state }) => state.session)) {
        begin(devices[0]);
        settleWithRequests(server, ...devices);
    }
    // Two starts at once, or a deleted confirmation, can lead to a warning. Then nothing goes on before the users answer, and after that it has to
    let isAsked = false;
    // A rotation makes up for whatever was lost
    for (let i = 0; i < 4; i++) {
        server.now += ROTATE_AFTER_MS;
        if (devices.every(({ state }) => getSendKey(state) === "blocked") && devices.some(({ state }) => state.offer)) {
            assert(!isAsked, "The users are asked again");
            isAsked = true;
            asked++;
            for (const it of devices) {
                if (it.state.offer?.kind === "device") acceptOffer(server, it);
                else it.state = decline(it.state);
                settleWithRequests(server, ...devices);
            }
            server.now += ROTATE_AFTER_MS;
        }
        const device = devices.find(({ state }) => shouldRotate(state, server.now));
        assert(device, "Nobody can rotate");
        renew(device);
        settleWithRequests(server, ...devices);
    }
    devices.forEach(checkState);
    return { devices, verified, isStartRace, isAsked };
}

/** found: seeds that failed once. They always run */
function fuzz(name: string, run: (seed: number) => void, found: number[] = []) {
    const failures: Record<string, number[]> = {};
    const check = (seed: number) => {
        try {
            run(seed);
        } catch (error) {
            (failures[(error as Error).message.split("\n")[0]] ??= []).push(seed);
        }
    };
    found.forEach(check);
    const end = Date.now() + SECONDS * 1000;
    let runs = 0;
    for (let seed = FIRST_SEED; Date.now() < end; seed++, runs++) check(seed);
    console.log(`${runs} ${name} runs`);
    assert.deepEqual(Object.fromEntries(Object.entries(failures).map(([message, seeds]) => [message, [seeds.length, ...seeds.slice(0, 5)]])), {});
}

function checkHonest(seed: number) {
    const { devices, verified, isStartRace, isAsked } = runHonest(seed);
    if (devices.some(({ events }) => events.includes("behind"))) return;
    assertSame(...devices);
    if (isStartRace) return;
    assertCanSend(...devices);
    // Whoever takes another key after a warning has to compare the codes again
    devices.forEach(({ state }, i) => assert(state.isVerified === verified[i] || isAsked && !state.isVerified, "Verified changed"));
}

test("fuzzer: honest devices always end up with the same key", () => {
    fuzz("honest", checkHonest, [52001118, 53001284]);
    console.log(`${asked} times the users had to answer a warning`);
});

/** Like runHonest, but the users also accept, decline, start again and restore backups at the worst moments */
function runUsers(seed: number) {
    const { next, pick } = createNumbers(seed);
    const server = createServer();
    const aliceCount = 1 + next(2);
    const devices = [
        ...Array.from({ length: aliceCount }, () => createDevice(ALICE, link("alice"))),
        ...Array.from({ length: 1 + next(2) }, () => createDevice(BOB, link("bob")))
    ];
    begin(devices[0]);
    settle(server, ...devices);
    const backups = devices.map(({ state }) => state);

    for (let steps = 10 + next(50); steps > 0; steps--) {
        const device = pick(devices);
        const index = devices.indexOf(device);
        switch (next(13)) {
            case 0: case 1: read(server, device); break;
            case 2: read(server, device, 1 + next(3)); break;
            case 11: {
                const message = server.log.at(-1 - next(3));
                if (!message?.text || next(3)) break;
                const { text } = message;
                message.text = "";
                devices.filter(({ chat }) => chat.userId === message.senderId).forEach(it => {
                    it.state = handleDeleted(it.state, text);
                    it.inFlight = [];
                });
                break;
            }
            case 12: {
                // A text of the partner that everybody has read up to
                const partner = pick(devices.filter(({ chat }) => chat.userId !== device.chat.userId));
                const key = getSendKey(partner.state);
                if (typeof key !== "object") break;
                read(server, device);
                const { state, events } = confirmByUse(device.state, device.chat, key.keyId, server.log.at(-1)!.id, server.now, device.random);
                device.state = state;
                device.events.push(...events);
                break;
            }
            case 3: case 4: case 5: write(server, device); break;
            case 6: if (!device.state.ready && !next(3)) begin(device); break;
            case 7: if (device.state.offer) acceptOffer(server, device); break;
            case 8: if (device.state.offer || device.state.approval) device.state = decline(device.state); break;
            case 9:
                server.now += 1000 * next(20 * 24 * 3600);
                if (shouldRotate(device.state, server.now)) renew(device);
                break;
            case 10:
                if (next(3)) break;
                if (next(2)) {
                    backups[index] = device.state;
                } else {
                    device.state = restoreBackup(createState(), getEntries(backups[index]), server.now, server.now).state;
                    device.position = server.log.length;
                    device.inFlight = [];
                }
        }
        checkState(device);
    }

    const isSame = () => devices.every(({ state }) => state.session && state.session.keyId === devices[0].state.session?.keyId && getSendKey(state) === state.session);
    const age = () => {
        settleWithRequests(server, ...devices);
        for (let i = 0; i < 6 && !isSame(); i++) {
            server.now += ROTATE_AFTER_MS;
            devices.filter(({ state }) => shouldRotate(state, server.now)).forEach(renew);
            settleWithRequests(server, ...devices);
        }
    };
    age();
    // Different keys are only fine if somebody is told
    const isTold = devices.some(({ state }) => getSendKey(state) === "blocked");
    assert(isSame() || isTold, "Different keys without a warning");

    // The users want it to work again
    for (let i = 0; i < 12 && !isSame(); i++) {
        const offered = devices.find(({ state }) => state.offer);
        const waiting = devices.find(({ state }) => state.approval);
        if (offered) acceptOffer(server, offered);
        else if (waiting && i % 2) waiting.state = decline(waiting.state);
        else begin(devices[0]);
        age();
    }
    assert(isSame(), "Can't be repaired");
    devices.forEach(checkState);
}

test("fuzzer: whatever the users do, different keys are noticed and can be repaired", () => fuzz("user", runUsers, [52001290]));

/** How often an attacker got a key because the user accepted it */
let attacked = 0;

/** Discord hides, repeats, moves and forges messages, and takes part as either user */
function runAttack(seed: number, canAccept: boolean) {
    const { next, pick } = createNumbers(seed);
    const server = createServer();
    const devices = [createDevice(ALICE, link("alice")), createDevice(ALICE, link("alice")), createDevice(BOB, link("bob"))];
    const attackers = [createDevice(ALICE), createDevice(BOB)];
    begin(devices[0]);
    // Sometimes the first exchange is hidden from one device
    const isHidden = next(2) === 0;
    settle(server, ...(isHidden ? [devices[0], devices[2]] : devices));
    if (isHidden) devices[1].position = server.log.length;
    const honest = devices.filter(({ state }) => state.session);
    honest.forEach(device => { device.state = verify(device.state, device.state.session!.keyId); });
    attackers.forEach(attacker => { attacker.position = server.log.length; });

    // The last thing that the user accepted on each device and didn't take back, and keys that got in that way
    const choices = new Map<Device, string[]>();
    const chosen = new Set<string>();
    /** The init that each key was made from */
    const inits = new Map<string, string>();

    /** Everybody sees their own selection of the chat in their own order */
    const show = (device: Device, message: Message) => {
        const { pending } = device.state;
        const { state, events } = handle(device.state, device.chat, { ...message, id: server.log.at(-1)!.id }, server.now, device.random);
        device.state = state;
        device.events.push(...events);
        // Who starts from the beginning answers a later init instead of waiting for a reply to the own one. Discord could also answer that one
        const all = choices.get(device);
        const own = pending && toHex(hashInit(pending.init));
        if (all && own && all.at(-1) === own && !state.pending && state.approval?.init) choices.set(device, [...all.slice(0, -1), state.approval.init]);
    };
    if (canAccept) {
        begin(attackers[1]);
        write(server, attackers[1]);
    }
    for (let steps = 20 + next(canAccept ? 150 : 60); steps > 0; steps--) {
        const device = pick([...devices, ...attackers]);
        if (canAccept && honest.includes(device) && !next(3)) {
            if (next(4) && device.state.offer) {
                const { offer } = device.state;
                acceptOffer(server, device);
                const { pending, ready } = device.state;
                // A confirmation can't be taken back, so the choice before this one still counts then
                const before = ready && ready.session.epoch === 1 ? choices.get(device) ?? [] : [];
                choices.set(device, [...before, offer.kind === "new" ? offer.hash : "session" in offer ? offer.session.keyId : toHex(hashInit(pending!.init))]);
            } else if (next(4) === 0) {
                device.state = decline(device.state);
                if (!device.state.ready) choices.delete(device);
            }
        }
        switch (next(7)) {
            case 0: case 1: case 2: {
                // Exchanges only get far enough to be interesting if most messages arrive
                if (next(canAccept ? 12 : 3) && device.position < server.log.length) {
                    show(device, server.log[device.position++]);
                    break;
                }
                const message = pick(next(2) ? server.log.slice(-6) : server.log);
                show(device, next(8) ? message : { ...message, senderId: pick([ALICE, BOB]) });
                break;
            }
            case 3: case 4: write(server, device); break;
            case 5:
                if (canAccept && device.state.pending) break;
                if (attackers.includes(device)) begin(device);
                else if (device.state.session) renew(device);
                break;
            case 6:
                if (attackers.includes(device) && device.state.session) renew(device);
                device.inFlight = [];
        }
        checkState(device);
        const attackerKeys = attackers.flatMap(({ state }) => [state.session?.keyId, state.ready?.session.keyId, ...state.history.map(({ keyId }) => keyId), ...Object.values(state.replies).map(({ session }) => session.keyId)]);
        [...devices, ...attackers].forEach(({ state }) => Object.entries(state.replies).forEach(([init, reply]) => inits.set(reply.session.keyId, init.split(" ")[0])));
        for (const { state, chat } of honest) {
            if (canAccept) {
                const { keyId, base, epoch } = state.session!;
                const name = (key: string) => `${chat.userId} ${key}`;
                if (!attackerKeys.includes(keyId) || chosen.has(name(keyId))) continue;
                attacked++;
                const isAccepted = [...choices].some(([it, all]) => it.chat.userId === chat.userId && all.some(choice => choice === keyId || choice === inits.get(keyId)));
                assert(isAccepted || epoch > 1 && chosen.has(name(base)), "An attacker got a key");
                chosen.add(name(keyId));
            } else {
                assert(!attackerKeys.includes(state.session!.keyId), "An attacker got a key");
                assert(state.isVerified, "Verified was lost without the user");
            }
        }
    }
}

test("fuzzer: Discord never gets a key without the user", () => fuzz("attack", seed => runAttack(seed, false)));
test("fuzzer: a device only gets a key of Discord if the user accepted it there or on a linked device", () => {
    fuzz("accepting attack", seed => runAttack(seed, true), [53000715]);
    console.log(`${attacked} accepted attacker keys`);
    assert(attacked > 0);
});
