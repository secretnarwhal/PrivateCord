/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/parts.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { createSender } from "./parts";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Every part has three characters. Discord's answer to each text comes from getAnswer */
function createChat(getAnswer: (part: string) => Promise<any> = async () => ({ ok: true })) {
    const log: string[] = [];
    const send = createSender();
    return {
        log,
        send: (channelId: string, text: string, canPrepare = (_: string) => true) => send(channelId, text, {
            prepare: async (left, isFirst) => {
                await wait(2);
                if (!canPrepare(left)) throw new Error(`refused ${left}`);
                return { part: left.slice(0, 3), isFirst, rest: left.length > 3 ? left.slice(3) : undefined };
            },
            async post({ part }, isFirst, isLast) {
                log.push(`${part}${isFirst ? " first" : ""}${isLast ? " last" : ""}`);
                return getAnswer(part);
            },
            async giveBack({ text, rest }) {
                log.push(`back ${text}, rest ${rest}`);
                throw new Error("stopped");
            }
        })
    };
}

test("a text that fits is one message, and the caller gets Discord's answer", async () => {
    const { log, send } = createChat(async () => "answer");
    assert.equal(await send("1", "abc"), "answer");
    assert.deepEqual(log, ["abc first last"]);
});

test("the next part waits until the one before was accepted", async () => {
    let isAccepted = false;
    const { log, send } = createChat(async part => {
        if (part === "def") assert.ok(isAccepted);
        await wait(20);
        isAccepted = true;
    });
    await send("1", "abcdefg");
    assert.deepEqual(log, ["abc first", "def", "g last"]);
});

test("other messages in the same chat come after all parts, but other chats don't wait", async () => {
    const { log, send } = createChat(() => wait(10));
    await Promise.all([send("1", "abcdef"), send("1", "ghijkl"), send("1", "m"), send("2", "x")]);
    assert.deepEqual(log.filter(it => it[0] !== "x"), ["abc first", "def last", "ghi first", "jkl last", "m first last"]);
    assert.ok(log.indexOf("x first last") < log.indexOf("def last"));
});

test("nothing is sent after a part that failed, and the next message still is", async () => {
    for (const answer of [() => Promise.reject(new Error("offline")), async () => ({ ok: false })]) {
        const { log, send } = createChat(part => part === "def" ? answer() : Promise.resolve({ ok: true }));
        await Promise.all([assert.rejects(send("1", "abcdefghi"), /stopped/), send("1", "x")]);
        assert.deepEqual(log, ["abc first", "def", "back defghi, rest ghi", "x first last"]);
    }
});

test("a part that can't be prepared stops the message", async () => {
    const { log, send } = createChat();
    await Promise.all([assert.rejects(send("1", "abcdef", left => left !== "def"), /refused def/), send("1", "x")]);
    assert.deepEqual(log, ["abc first", "x first last"]);
});

test("the last part that fails is a normal failed message", async () => {
    const { log, send } = createChat(part => part === "def" ? Promise.reject(new Error("offline")) : Promise.resolve());
    await assert.rejects(send("1", "abcdef"), /offline/);
    assert.deepEqual(log, ["abc first", "def last"]);
});

test("no answer after a minute counts as unknown", async context => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let isUnanswered: boolean | undefined;
    const sent = createSender()("1", "abcdef", {
        prepare: async left => ({ rest: left.slice(3) }),
        post: () => new Promise(() => { }),
        async giveBack(problem) {
            ({ isUnanswered } = problem);
            throw new Error("stopped");
        }
    });
    const stopped = assert.rejects(sent, /stopped/);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    context.mock.timers.tick(60_000);
    await stopped;
    assert.equal(isUnanswered, true);
});
