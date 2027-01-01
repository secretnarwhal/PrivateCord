/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Key exchanges between simulated devices in a simulated chat, with a fuzzer and attacks by Discord.
// Run with: pnpm tsx --test src/plugins/encryptDMs/protocol/chat.test.ts
// For more runs: SECONDS=50 SEED=1000000 pnpm tsx --test ...

import assert from "node:assert/strict";
import { test } from "node:test";

import { fromBase64, toBase64 } from "./bytes";
import { ALICE, BOB, createRandom, deriveKey, DM } from "./createVectors";
import { accept, confirmByUse, createState, decline, DeviceKey, DmEvent, DmState, findKey, getOutbox, getRequests, getSendKey, handle, handleDeleted, handleDeviceKeys, rotate, ROTATE_AFTER_MS, shouldRotate, start, verify } from "./dm";
import { Chat, getSafetyCode } from "./handshake";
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
    const message = { id: String(BigInt(server.now) << 22n | BigInt(server.log.length)), senderId, text };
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
    device.state = accept(device.state, device.chat, device.state.offer!, server.log.at(-1)?.id ?? "0", server.now, device.random);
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
    assert(findKey(bob.state, keyId, confirm.id));
    bob.state = confirmByUse(bob.state, keyId, confirm.id, server.now).state;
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
    assert.equal(accept(alice.state, alice.chat, { kind: "unlinked" }, "0", 0, alice.random), alice.state);

    acceptOffer(server, alice);
    assert.equal(getSendKey(alice.state), "blocked");
    settle(server, alice, bob);
    assertSame(alice, bob);
    assertCanSend(alice, bob);
    assert(!alice.state.isVerified);
    const later = String(BigInt(server.now + 1000) << 22n);
    assert.equal(findKey(alice.state, old.keyId, later)!.isOutdated, true);
    assert.equal(findKey(alice.state, old.keyId, server.log[0].id)!.isOutdated, false);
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
    const keys: DeviceKey[] = [];
    const add = () => keys.push({ ...phone.state.session!, previous: phone.state.session!.base, isVerified: false });
    add();
    for (let i = 0; i < 2; i++) {
        renew(phone);
        settle(server, phone, bob);
        add();
    }
    const old = pc.state;
    pc.state = handleDeviceKeys(old, keys, server.log.at(-1)!.id, server.now).state;
    assertSame(phone, pc, bob);
    assert.equal(pc.state.history.length, 2);
    assert.equal(handleDeviceKeys(pc.state, keys.slice(0, 2), "0", 0).state.session, pc.state.session);
    const other = connect().alice.state.session!;
    const { state } = handleDeviceKeys(old, [{ ...other, previous: "0".repeat(16), isVerified: true }], "0", 0);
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
    // A rotation makes up for whatever was lost
    for (let i = 0; i < 4; i++) {
        server.now += ROTATE_AFTER_MS;
        const device = devices.find(({ state }) => shouldRotate(state, server.now));
        assert(device, "Nobody can rotate");
        renew(device);
        settleWithRequests(server, ...devices);
    }
    devices.forEach(checkState);
    return { devices, verified, isStartRace };
}

test("fuzzer: honest devices always end up with the same key", () => {
    const end = Date.now() + SECONDS * 1000;
    const failures: Record<string, number[]> = {};
    let runs = 0;
    for (let seed = FIRST_SEED; Date.now() < end; seed++, runs++) {
        try {
            const { devices, verified, isStartRace } = runHonest(seed);
            const behind = devices.filter(({ events }) => events.includes("behind"));
            if (!behind.length) {
                assertSame(...devices);
                if (!isStartRace) {
                    assertCanSend(...devices);
                    devices.forEach(({ state }, i) => assert.equal(state.isVerified, verified[i], "Verified changed"));
                }
            }
        } catch (error) {
            (failures[(error as Error).message.split("\n")[0]] ??= []).push(seed);
        }
    }
    console.log(`${runs} honest runs`);
    assert.deepEqual(Object.fromEntries(Object.entries(failures).map(([message, seeds]) => [message, [seeds.length, ...seeds.slice(0, 5)]])), {});
});

/** Discord hides, repeats, moves and forges messages, and takes part as either user */
function runAttack(seed: number) {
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

    /** Everybody sees their own selection of the chat in their own order */
    const show = (device: Device, message: Message) => {
        const { state, events } = handle(device.state, device.chat, { ...message, id: server.log.at(-1)!.id }, server.now, device.random);
        device.state = state;
        device.events.push(...events);
    };
    for (let steps = 20 + next(60); steps > 0; steps--) {
        const device = pick([...devices, ...attackers]);
        switch (next(7)) {
            case 0: case 1: case 2: {
                const message = pick(next(2) ? server.log.slice(-6) : server.log);
                show(device, next(8) ? message : { ...message, senderId: pick([ALICE, BOB]) });
                break;
            }
            case 3: case 4: write(server, device); break;
            case 5:
                if (attackers.includes(device)) begin(device);
                else if (device.state.session) renew(device);
                break;
            case 6:
                if (attackers.includes(device) && device.state.session) renew(device);
                device.inFlight = [];
        }
        checkState(device);
        const attackerKeys = attackers.flatMap(({ state }) => [state.session?.keyId, state.ready?.session.keyId, ...state.history.map(({ keyId }) => keyId), ...Object.values(state.replies).map(({ session }) => session.keyId)]);
        honest.forEach(({ state }) => {
            assert(!attackerKeys.includes(state.session!.keyId), "An attacker got a key");
            assert(state.isVerified, "Verified was lost without the user");
        });
    }
}

test("fuzzer: Discord never gets a key without the user", () => {
    const end = Date.now() + SECONDS * 1000;
    const failures: Record<string, number[]> = {};
    let runs = 0;
    for (let seed = FIRST_SEED; Date.now() < end; seed++, runs++) {
        try {
            runAttack(seed);
        } catch (error) {
            (failures[(error as Error).message.split("\n")[0]] ??= []).push(seed);
        }
    }
    console.log(`${runs} attack runs`);
    assert.deepEqual(Object.fromEntries(Object.entries(failures).map(([message, seeds]) => [message, [seeds.length, ...seeds.slice(0, 5)]])), {});
});
