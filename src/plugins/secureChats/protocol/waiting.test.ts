/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/waiting.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { PLACEHOLDER, showWaiting, WaitingMessage } from "./waiting";

const LABEL = "Encrypting, please wait…";

function createChat() {
    const messages = new Map<string, WaitingMessage>();
    /** What Discord has */
    const store = new Map<string, string>();
    const firsts: string[] = [];
    const errors: unknown[] = [];
    const platform = {
        add(_: string, id: string, content: string, isFirst: boolean) {
            assert(!store.has(id));
            store.set(id, content);
            if (isFirst) firsts.push(id);
        },
        change: (_: string, id: string, content: string) => { store.set(id, content); },
        remove: (_: string, id: string) => { store.delete(id); },
        onError: (error: unknown) => { errors.push(error); }
    };
    return { messages, store, firsts, errors, platform, show: (parts: string[], id?: string) => showWaiting(messages, platform, { channelId: "1", parts, id, label: LABEL }) };
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("Discord only gets what is encrypted, under the same id", async () => {
    const chat = createChat();
    const waiting = chat.show(["secret one", "secret two"], "77");
    const ids = Array.from(chat.store.keys());
    assert.equal(ids[0], "77");
    assert.deepEqual(chat.firsts, ["77"]);
    assert.deepEqual(Array.from(chat.messages.values(), ({ text }) => text), ["secret one", "secret two"]);
    assert(Array.from(chat.store.values()).every(content => content === PLACEHOLDER));

    assert.equal(waiting.handOver("sealed one", ["secret two"]), "77");
    assert.equal(chat.store.get("77"), "sealed one");
    assert.deepEqual(Array.from(chat.messages.keys()), [ids[1]]);
    assert.equal(waiting.handOver("sealed two", []), ids[1]);
    assert.equal(chat.messages.size, 0);
    assert.deepEqual(Array.from(chat.store.values()), ["sealed one", "sealed two"]);
});

test("the label only shows if it takes longer", async () => {
    const chat = createChat();
    const waiting = chat.show(["a", "b"]);
    assert(Array.from(chat.messages.values()).every(({ label }) => label === undefined));
    const before = Array.from(chat.store.values());
    await wait(400);
    assert(Array.from(chat.messages.values()).every(({ label }) => label === LABEL));
    assert.notDeepEqual(Array.from(chat.store.values()), before);
    waiting.stop();
    assert.equal(chat.messages.size + chat.store.size, 0);
    await wait(400);
    assert.equal(chat.messages.size + chat.store.size, 0);
});

test("what turns out not to fit gets its own message", async () => {
    const chat = createChat();
    const waiting = chat.show(["all of it"]);
    waiting.handOver("sealed", ["rest one", "rest two"]);
    assert.deepEqual(Array.from(chat.messages.values(), ({ text }) => text), ["rest one", "rest two"]);
    assert.equal(chat.firsts.length, 1);
    waiting.stop();
    assert.deepEqual(Array.from(chat.store.values()), ["sealed"]);
});

test("ids are never used twice, and errors don't stop anything", () => {
    const chat = createChat();
    for (let i = 0; i < 50; i++) chat.show(["a", "b"]);
    assert.equal(chat.store.size, 100);
    const broken = () => { throw new Error("Discord changed"); };
    const waiting = showWaiting(chat.messages, { ...chat.platform, add: broken, change: broken, remove: broken }, { channelId: "1", parts: ["x"], id: "5", label: LABEL });
    assert.equal(waiting.handOver("sealed", []), "5");
    waiting.stop();
    // What was never there isn't changed either
    assert.equal(chat.errors.length, 1);
});
