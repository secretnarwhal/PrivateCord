/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { isSplit } from "./engine";
import { createSetups, Setup } from "./setup";
import { ALICE, BOB, createDiscord, GROUP, letIn } from "./simulation";
import { DECRYPTING, describeProblem, SETUP } from "./texts";

/** Has a clock that the menu uses too */
function createSlow(people: string[]) {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = people;
    const timers: { time: number; resolve(): void; }[] = [];
    const wait = (ms: number) => new Promise<void>(resolve => timers.push({ time: discord.getNow() + ms, resolve }));
    const pass = async (ms: number) => {
        for (const end = discord.getNow() + ms; discord.getNow() < end;) {
            await discord.pass(50);
            timers.filter(({ time }) => time <= discord.getNow()).forEach(timer => {
                timers.splice(timers.indexOf(timer), 1);
                timer.resolve();
            });
        }
        await discord.pass(0);
    };
    return { discord, pass, wait };
}

/** A device with a slow connection, whose menu is open the whole time */
function createMenu(people = [ALICE, BOB], delay = 400) {
    const { discord, pass, wait } = createSlow(people);
    const network = { failing: undefined as "post" | "fetch" | undefined, requests: 0 };
    const request = <T>(kind: "post" | "fetch", action: () => Promise<T>) => {
        network.requests++;
        return wait(delay).then(() => {
            if (network.failing === kind) throw new Error("Offline");
            return action();
        });
    };
    const device = discord.addDevice(people[0], {
        post: (channelId, text) => request("post", async () => { discord.send(channelId, people[0], text); }),
        fetch: (channelId, after, limit, before) => request("fetch", async () => {
            const log = discord.channels[channelId].log.filter(({ id }) => (!after || BigInt(id) > BigInt(after)) && (!before || BigInt(id) < BigInt(before)));
            return (after ? log.slice(0, limit) : log.slice(-limit)).reverse();
        })
    });
    const seen: (Setup | undefined)[] = [];
    const look = () => {
        const setup = setups.get(GROUP);
        const last = seen.at(-1);
        if (setup?.text !== last?.text || setup?.part !== last?.part || setup?.state !== last?.state) seen.push(setup);
    };
    const setups = createSetups({ getEngine: () => device.engine, now: discord.getNow, wait, onChange: look });
    const start = () => setups.setUp(GROUP, () => device.engine.start(GROUP));
    return { discord, pass, network, device, setups, seen, start };
}

const sayPlain = ({ discord }: Pick<ReturnType<typeof createMenu>, "discord">, count: number) => {
    for (let i = 0; i < count; i++) discord.send(GROUP, BOB, `hello ${i}`);
};

const getShown = ({ seen }: Pick<ReturnType<typeof createMenu>, "seen">) => {
    const shown = seen.filter(setup => setup !== undefined);
    const parts = shown.map(({ part }) => part);
    assert.deepEqual(parts, parts.toSorted((a, b) => a - b), "The bar never goes back");
    return { parts, texts: [...new Set(shown.map(({ text }) => text))], last: shown.at(-1) };
};
const DONE = { title: SETUP.done, state: "done", part: 1, text: SETUP.ready };

test("the bar follows the real steps", async () => {
    const menu = createMenu([ALICE, BOB], 800);
    sayPlain(menu, 10);
    void menu.start();
    await menu.pass(30_000);
    const { texts, last } = getShown(menu);
    assert.deepEqual(texts, [SETUP.steps.reading, SETUP.steps.creating, SETUP.steps.checking, SETUP.ready]);
    assert.deepEqual(last, DONE);

    // Opening the menu again shows it only for a while
    await menu.pass(60_000);
    assert.equal(menu.setups.get(GROUP), undefined);
});

test("turning encryption on again shows how much was read", async () => {
    const menu = createMenu();
    void menu.start();
    await menu.pass(30_000);
    menu.seen.length = 0;
    menu.device.isOnline = false;
    for (let i = 0; i < 9; i++) {
        sayPlain(menu, 100);
        await menu.pass(1000);
    }
    menu.device.isOnline = true;
    void menu.device.restart();
    void menu.setups.setUp(GROUP, () => menu.device.engine.prepareSend(GROUP));
    await menu.pass(30_000);
    const { parts, last } = getShown(menu);
    assert(new Set(parts).size > 5, String(parts));
    assert.deepEqual(last, DONE);
});

test("nothing is shown if it's done quickly", async () => {
    const menu = createMenu();
    void menu.start();
    await menu.pass(30_000);
    menu.seen.length = 0;
    await Promise.all([menu.setups.setUp(GROUP, () => menu.device.engine.prepareSend(GROUP)), menu.pass(10_000)]);
    assert.deepEqual(menu.seen.filter(Boolean), []);
});

test("a step that fails says so and can be tried again", async () => {
    for (const kind of ["fetch", "post"] as const) {
        const menu = createMenu();
        sayPlain(menu, 10);
        menu.network.failing = kind;
        void menu.start();
        await menu.pass(3000);
        const failed = menu.setups.get(GROUP);
        assert.deepEqual([failed?.state, failed?.text], ["failed", kind === "fetch" ? SETUP.problems.reading : SETUP.problems.creating]);
        // Closing the menu doesn't hide it
        menu.setups.close(GROUP);
        assert.equal(menu.setups.get(GROUP)?.state, "failed");

        menu.network.failing = undefined;
        failed!.retry!();
        await menu.pass(20_000);
        const end = menu.setups.get(GROUP);
        assert(!end || end.state === "done", end?.text ?? "");
        assert.equal(menu.device.engine.getGroupView(GROUP).state, "in");
    }
});

test("starting twice does it once, and sending meanwhile works", async () => {
    const menu = createMenu();
    sayPlain(menu, 300);
    void menu.start();
    await menu.pass(700);
    void menu.start();
    const sending = menu.device.engine.prepareSend(GROUP);
    await menu.pass(20_000);
    assert.equal(typeof await sending, "object");
    assert.equal(menu.seen.filter(setup => setup?.state === "done").length, 1);
});

test("it doesn't say ready if nobody else can read the chat", async () => {
    const menu = createMenu([ALICE, BOB]);
    const { discord, device, pass, setups } = menu;
    const bob = discord.addDevice(BOB);
    await discord.pass();
    void bob.engine.start(GROUP);
    await pass(10_000);
    void device.engine.onConnected();
    await pass(30_000);
    assert.notEqual(device.engine.getGroupView(GROUP).state, "in");

    void menu.start();
    await pass(30_000);
    assert(isSplit(device.engine.getGroupView(GROUP)));
    assert.equal(setups.get(GROUP), undefined);
    assert(!getShown(menu).texts.includes(SETUP.ready));
});

test("whoever is let in sees it, also while older messages arrive", async () => {
    const menu = createMenu([BOB, ALICE]);
    const { discord, device, pass, setups } = menu;
    const alice = discord.addDevice(ALICE);
    await discord.pass();
    void alice.engine.start(GROUP);
    await pass(10_000);
    const older = await discord.say(alice, GROUP, "older");
    void device.engine.onConnected();
    await pass(30_000);
    assert.equal(discord.see(device, GROUP, older), "missing");
    void letIn(discord, alice, BOB, true);
    for (let i = 0; i < 200 && !device.events.includes("let-in"); i++) await pass(50);
    setups.onLetIn(GROUP);
    assert.deepEqual([setups.get(GROUP)?.title, setups.get(GROUP)?.state], [SETUP.letIn, "done"]);
    await pass(20_000);
    assert.equal(discord.see(device, GROUP, older), "older");
    assert.equal(setups.get(GROUP)?.text, SETUP.ready);
});

test("a message says whether its key can still come", async () => {
    const menu = createMenu([BOB, ALICE]);
    const { discord, device, pass, network } = menu;
    const alice = discord.addDevice(ALICE);
    void alice.engine.start(GROUP);
    await pass(10_000);
    await discord.pass();
    const before = await discord.say(alice, GROUP, "before he is in");
    assert(typeof before === "object");
    const describe = () => {
        const result = device.engine.read(GROUP, before, discord.getNow());
        return result && result.kind !== "text" ? describeProblem(result) : result?.text;
    };
    void device.engine.onConnected();
    assert.equal(describe(), DECRYPTING);
    await pass(60_000);
    // It never stays at that
    assert.notEqual(describe(), DECRYPTING);
    network.failing = "fetch";
    await pass(60_000);
    assert.notEqual(describe(), DECRYPTING);
});

test("a message that is shown outside of its chat is decrypted too", async () => {
    const { discord, device, pass } = createMenu([BOB, ALICE]);
    const alice = discord.addDevice(ALICE);
    void alice.engine.start(GROUP);
    await pass(10_000);
    const message = await discord.say(alice, GROUP, "before he is in");
    assert(typeof message === "object");
    void device.engine.onConnected();
    await pass(60_000);
    await letIn(discord, alice, BOB);
    await pass(60_000);
    // There is nothing new, so this doesn't read the chat
    void device.restart();
    await pass(5000);
    const read = () => device.engine.read(GROUP, message, discord.getNow());
    assert.deepEqual(read(), { kind: "missing", wait: "soon" });
    await pass(20_000);
    assert.deepEqual(read(), { kind: "missing", wait: undefined });
});

test("opening a chat reads it before the user sends", async () => {
    const menu = createMenu();
    const { discord, device, pass, network } = menu;
    void menu.start();
    await pass(10_000);
    const log = discord.channels[GROUP].log.length;
    device.isOnline = false;
    sayPlain(menu, 450);
    device.isOnline = true;
    void device.restart();
    void device.engine.prepare(GROUP);
    await pass(10_000);
    network.requests = 0;
    for (let i = 0; i < 5; i++) await Promise.all([device.engine.prepare(GROUP), pass(100)]);
    assert.equal(network.requests, 0, "Opening it again doesn't read it again");
    assert.equal(discord.channels[GROUP].log.length, log + 450, "Only opening it posts nothing");
    let isReady = false;
    void device.engine.prepareSend(GROUP).then(key => { isReady = typeof key === "object"; });
    await pass(50);
    assert(isReady);
});
