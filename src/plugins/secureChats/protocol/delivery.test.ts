/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run with: pnpm tsx --test src/plugins/secureChats/protocol/delivery.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { toSnowflake } from "./bytes";
import { hide, hideWithMagic, isBare, METHODS, reveal } from "./carrier";
import { createRandom } from "./createVectors";
import { createDelivery, Delivery, DeliveryPlatform, DeliveryState, SentMessage } from "./delivery";
import { decryptText, encryptText, isEncryptedText, MAX_TEXT_BYTES, MessageKey, parse } from "./messages";
import { defaultPhrases, PhraseSettings } from "./phrases";
import { expand, shorten } from "./short";

const ALICE = "1";
const CHANNEL = "500";
const key: MessageKey = { epoch: 1, keyId: "0123456789abcdef", secret: createRandom("key")(32) };
const place = { channelId: CHANNEL, senderId: ALICE };

const INVISIBLE = /[\u200b-\u200f\u2060-\u206f]|[\ufe00-\ufe0f]|\udb40[\udc00-\uddef]/g;
const TAGS = /\udb40[\udc00-\udc7f]/g;
/** What Discord could do to a message */
const TREATMENTS: Record<string, (content: string) => string> = {
    "keeps everything": content => content,
    "trims": content => content.trim(),
    "removes everything invisible": content => content.replace(INVISIBLE, "").trim(),
    "removes everything invisible and blank": content => content.replace(INVISIBLE, "").replace(/\u2800/g, "").trim(),
    "removes what is invisible at the end": content => content.replace(/(?:[\s\u200b-\u200f\u2060-\u206f\u2800]|[\ufe00-\ufe0f]|\udb40[\udc00-\uddef])+$/, ""),
    "removes blanks at the end, and what is before them": content => content.replace(/[\s\u200b-\u206f\u2800]+$/, ""),
    "removes invisible operators": content => content.replace(/[\u2061-\u2064]/g, ""),
    "removes zero width characters": content => content.replace(/[\u200b-\u200f\u2060-\u206f]/g, ""),
    "removes tags": content => content.replace(TAGS, ""),
    "removes the word joiner": content => content.replace(/\u2060/g, ""),
    "allows five in a row": content => content.replace(/((?:[\u200b-\u206f]|\udb40[\udc00-\udc7f]){5})(?:[\u200b-\u206f]|\udb40[\udc00-\udc7f])+/g, "$1"),
    "removes long runs": content => content.replace(/[\u200b-\u206f]{400,}/g, ""),
    "normalizes": content => content.normalize("NFKC"),
    // Except for the joiners in emojis, which Discord has to keep
    "replaces them with spaces": content => content.replace(/ [\u200b-\u206f]+/g, " ").trim(),
    "shortens": content => content.slice(0, 200),
    "removes some symbols in a tag": content => content.replace(/\udb40[\udc21\udc22]/g, "").replace(/[\u200b-\u206f]/g, ""),
    "counts bytes": content => Buffer.from(content).subarray(0, 600).toString().replace(/\ufffd$/, "")
};

interface Options {
    /** Events and responses show what was sent, and only messages that are loaded later show what is left of it */
    isLate?: boolean;
    phrases?: Partial<PhraseSettings>;
    hasNonce?: boolean;
    hasEvents?: boolean;
}

function createDiscord(treat: (content: string) => string, { isLate, phrases, hasNonce = true, hasEvents = true }: Options = {}) {
    const discord = { now: 1_798_761_600_000, isOnline: true, edits: 0, fetches: 0, treat };
    const log: (SentMessage & { content: string; sent: string; })[] = [];
    const errors: unknown[] = [];
    const timers: { time: number; resolve(value: unknown): void; }[] = [];
    let disk: string | undefined;
    let count = 0;
    let alice: Delivery;

    const settings: PhraseSettings = { ...defaultPhrases, ...phrases };
    const copy = ({ sent, ...message }: typeof log[number], isFetched = false) => ({ ...message, content: isLate && !isFetched ? sent : message.content, ...(isFetched || !hasNonce) && { nonce: undefined } });
    const request = async <T>(action: () => T) => {
        if (!discord.isOnline) throw new Error("Offline");
        return action();
    };
    const store = (content: string) => {
        assert(content.length <= 2000);
        assert(isEncryptedText(content), "Sent without encryption");
        // Base64 always arrives
        return isBare(content) ? content : discord.treat(content);
    };
    const platform: DeliveryPlatform = {
        now: () => discord.now,
        wait: ms => new Promise(resolve => timers.push({ time: discord.now + ms, resolve })),
        save: async state => { disk = JSON.stringify(state); },
        fetch: (channelId, { after, around, limit }) => request(() => {
            discord.fetches++;
            if (around) return log.filter(({ id }) => id === around).map(it => copy(it, true));
            return log.filter(({ id }) => BigInt(id) > BigInt(after)).slice(0, Number(limit)).reverse().map(it => copy(it, true));
        }),
        edit: (channelId, id, { content }: { content: string; }) => request(() => {
            const message = log.find(it => it.id === id);
            if (!message) throw { status: 404 };
            discord.edits++;
            message.content = store(content);
            message.sent = content;
            emit({ type: "MESSAGE_UPDATE", message: copy(message) });
            return copy(message);
        }),
        getLastMessageId: () => log.at(-1)?.id,
        canRead: (channelId, text, id) => {
            try {
                return see({ id, content: text }) !== undefined;
            } catch {
                return false;
            }
        },
        getPhrases: () => settings,
        onChange() { },
        onError: error => errors.push(error)
    };
    const emit = (event: object) => { if (hasEvents) alice.onEvent(event); };
    const open = (state = disk ? JSON.parse(disk) as DeliveryState : undefined) => { alice = createDelivery(platform, ALICE, state); };
    const pass = async (ms = 120_000) => {
        const end = discord.now + ms;
        for (let i = 0; ; i++) {
            assert(i < 1000, "This goes on forever");
            for (let j = 0; j < 20; j++) await new Promise(resolve => setImmediate(resolve));
            const next = timers.filter(({ time }) => time <= end).sort((a, b) => a.time - b.time)[0];
            if (!next) break;
            timers.splice(timers.indexOf(next), 1);
            discord.now = Math.max(discord.now, next.time);
            next.resolve(undefined);
        }
        discord.now = end;
    };

    const post = (content: string, senderId = ALICE, nonce = String(++count), sent = content) => {
        const message = { id: String(BigInt(toSnowflake(discord.now)) + BigInt(++count)), channel_id: CHANNEL, author: { id: senderId }, content, sent, nonce };
        log.push(message);
        return message;
    };
    /** What Discord's client does after a plugin gave it the content */
    const deliver = (content: string, isLost = false) => {
        const nonce = String(++count);
        emit({ type: "MESSAGE_CREATE", channelId: CHANNEL, optimistic: true, message: { id: nonce, channel_id: CHANNEL, author: { id: ALICE }, content, ...hasNonce && { nonce } } });
        const message = post(store(content), ALICE, nonce, content);
        if (!isLost) {
            // The answer, and then the event that everybody gets
            emit({ type: "MESSAGE_CREATE", channelId: CHANNEL, optimistic: true, message: copy(message) });
            emit({ type: "MESSAGE_CREATE", channelId: CHANNEL, message: copy(message) });
        }
        return message;
    };
    const encrypt = (text: string, editedId?: string) => encryptText(text, discord.now, key, place, createRandom(`${text} ${count++}`), editedId);
    const say = async (text: string) => deliver(await alice.hide({ channelId: CHANNEL, text: encrypt(text) }));
    const edit = async (message: typeof log[number], text: string, phrase?: string) => {
        message.sent = await alice.hide({ channelId: CHANNEL, text: encrypt(text, message.id), editedId: message.id, phrase });
        message.content = store(message.sent);
        emit({ type: "MESSAGE_UPDATE", message: copy(message) });
    };
    const see = ({ id, content }: SentMessage) => {
        const message = parse(content!);
        return message ? decryptText(message.bytes, key, place, id).text : undefined;
    };
    open();
    return { discord, log, errors, settings, open, pass, post, deliver, encrypt, say, edit, see, emit, getDelivery: () => alice, getState: () => JSON.parse(disk!) as DeliveryState };
}

const PHRASES: Record<string, string[]> = {
    words: defaultPhrases.phrases,
    emojis: ["👋", "👩‍💻", "🇨🇭", "<:blob:123456789012345678>"],
    both: ["👋", "Gone fishing", "ok"]
};
const TEXTS = ["Hi", "Hello 👋", "a".repeat(200), "b".repeat(430), "c".repeat(680), "d".repeat(900), "e".repeat(MAX_TEXT_BYTES)];

for (const [name, treat] of Object.entries(TREATMENTS)) {
    test(`every message can be read if Discord ${name}`, async () => {
        for (const phrases of Object.values(PHRASES)) {
            for (const options of [{}, { hasNonce: false }, { hasEvents: false }, { isLate: true }]) {
                const { discord, log, errors, say, edit, pass, see, getState } = createDiscord(treat, { ...options, phrases: { phrases } });
                const expected: string[] = [];
                for (const text of [...TEXTS, ...TEXTS].reverse()) {
                    await say(text);
                    await pass(30_000);
                    expected.push(text);
                }
                for (const text of TEXTS) {
                    await say(text);
                    expected.push(text);
                }
                await pass(600_000);
                assert.deepEqual(log.map(see), expected);
                await edit(log[0], "Changed");
                await edit(log[1], "Changed too", "👋");
                await pass(600_000);
                assert.deepEqual(log.slice(0, 2).map(see), ["Changed", "Changed too"]);
                assert.deepEqual(getState().pending, []);
                assert.deepEqual(errors, []);
                // It learned
                for (let i = 0; i < 10; i++) {
                    for (const text of TEXTS) await say(text);
                    await pass(600_000);
                }
                const before = discord.edits;
                assert(before < 30, `${before} edits`);
                for (const text of [...TEXTS, ...TEXTS]) await say(text);
                await pass(600_000);
                assert.equal(discord.edits, before);
            }
        }
    });
}

test("messages are hidden if that works", async () => {
    const { discord, log, say, edit, pass } = createDiscord(TREATMENTS["keeps everything"], { phrases: { phrases: ["👋", "Gone fishing"] } });
    for (const text of ["a", "b", "c"]) await say(text);
    await pass();
    const getShown = () => log.map(({ content }) => content.replace(INVISIBLE, ""));
    assert.deepEqual(getShown(), ["👋 \u2800", "Gone fishing", "👋 \u2800"]);
    await edit(log[1], "d", "Gone fishing");
    await edit(log[2], "e", "Not in the list anymore");
    await edit(log[0], "f", "@everyone");
    assert.deepEqual(getShown(), ["Gone fishing", "Gone fishing", "Not in the list anymore"]);
    await pass();
    assert.equal(discord.edits, 0);
    const { fetches } = discord;
    for (let i = 0; i < 20; i++) await say("a");
    await pass();
    assert.equal(discord.fetches, fetches, "Nothing has to be checked anymore");
});

test("the other methods are tried, and then none", async () => {
    const shown = async (name: string) => {
        const { discord, log, say, pass, getDelivery } = createDiscord(TREATMENTS[name]);
        for (let i = 0; i < 6; i++) {
            await say("Hi");
            await pass();
        }
        return { edits: discord.edits, isHidden: !isBare(log.at(-1)!.content), isWorking: getDelivery().isWorking("Encrypted message") };
    };
    assert.deepEqual(await shown("keeps everything"), { edits: 0, isHidden: true, isWorking: true });
    assert.deepEqual(await shown("removes invisible operators"), { edits: 1, isHidden: true, isWorking: true });
    assert.deepEqual(await shown("removes the word joiner"), { edits: 2, isHidden: true, isWorking: true });
    assert.deepEqual(await shown("removes everything invisible"), { edits: 3, isHidden: false, isWorking: false });
});

test("an emoji that doesn't work is skipped, and can be tried again", async () => {
    const { discord, log, say, pass, getDelivery } = createDiscord(TREATMENTS["removes what is invisible at the end"], { phrases: { phrases: ["👋", "Gone fishing"] } });
    for (let i = 0; i < 8; i++) {
        await say("Hi");
        await pass();
    }
    assert(!getDelivery().isWorking("👋") && getDelivery().isWorking("Gone fishing"));
    assert(log.at(-1)!.content.startsWith("Gone ") && log.at(-2)!.content.startsWith("Gone "));
    discord.treat = TREATMENTS["keeps everything"];
    getDelivery().reset();
    await say("Hi");
    await say("Hi");
    assert(log.slice(-2).some(({ content }) => content.startsWith("👋")));
});

test("messages are repaired after Discord was closed or offline", async () => {
    const { discord, log, errors, open, encrypt, deliver, pass, see, getDelivery, getState } = createDiscord(TREATMENTS["removes everything invisible"]);
    // Closed before Discord answered
    deliver(await getDelivery().hide({ channelId: CHANNEL, text: encrypt("lost answer") }), true);
    // Closed before it was sent
    await getDelivery().hide({ channelId: CHANNEL, text: encrypt("never sent") });
    assert.equal(see(log[0]), undefined);
    getDelivery().stop();
    open();
    getDelivery().onConnected();
    await pass();
    assert.deepEqual(log.map(see), ["lost answer"]);
    assert.deepEqual(getState().pending, []);

    // The repair doesn't work right away
    getDelivery().reset();
    const content = await getDelivery().hide({ channelId: CHANNEL, text: encrypt("offline") });
    discord.isOnline = false;
    deliver(content);
    await pass(3 * 60 * 60_000);
    assert(errors.length > 0 && errors.length < 20);
    discord.isOnline = true;
    getDelivery().onConnected();
    await pass();
    assert.equal(see(log.at(-1)!), "offline");
});

test("other messages are left alone", async () => {
    const { discord, log, pass, emit, post, encrypt, deliver, getDelivery } = createDiscord(TREATMENTS["removes everything invisible"]);
    const content = await getDelivery().hide({ channelId: CHANNEL, text: encrypt("mine") });
    // Somebody else writes the same phrase, and another device of this user sends something
    for (const message of [post("Encrypted message", "2"), post(encrypt("from my phone")), post("Something else")]) emit({ type: "MESSAGE_CREATE", channelId: CHANNEL, message });
    emit({ type: "MESSAGE_CREATE", channelId: "501", message: { ...post("Encrypted message"), channel_id: "501" } });
    assert.equal(discord.edits, 0);
    log.pop();
    deliver(content);
    await pass();
    assert.equal(discord.edits, 1);
    assert.equal(log[0].content, "Encrypted message");
});

test("without a nonce, a hidden message of another device isn't taken for one that was changed", async () => {
    const other: MessageKey = { ...key, keyId: "fedcba9876543210" };
    for (let i = 0; i < 300; i++) {
        const { discord, log, pass, emit, post, encrypt, getDelivery } = createDiscord(TREATMENTS["keeps everything"], { hasNonce: false });
        await getDelivery().hide({ channelId: CHANNEL, text: encrypt("x".repeat(i * 2)) });
        const method = METHODS[i % METHODS.length];
        // This device doesn't have that key
        const content = hide(encryptText("y".repeat(i * 7 % 90), 0, other, place, createRandom(`other ${i}`)), "Encrypted message", method)!;
        emit({ type: "MESSAGE_CREATE", channelId: CHANNEL, message: { ...post(content), nonce: undefined } });
        await pass(1000);
        assert.equal(discord.edits, 0);
        assert.equal(log[0].content, content);
    }
});

test("a message that Discord cut is repaired, and nobody takes it for the whole one before that", async () => {
    for (const phrases of [["Encrypted message"], ["👋"]]) {
        // It has 53 bytes without the magic, so 142 symbols
        for (let length = 1; length < `${phrases[0]} `.length + 130; length++) {
            const { discord, log, errors, say, pass, see, getState } = createDiscord(content => content.slice(0, length), { phrases: { phrases }, hasNonce: length % 2 === 0 });
            await say("Hello");
            assert.equal(discord.edits, 1);
            assert.match(log[0].content, /^\.AQAA/);
            await pass();
            assert.equal(see(log[0]), "Hello");
            assert.deepEqual(getState().pending, []);
            assert.deepEqual(errors, []);
        }
    }
});

test("hidden messages with the old magic that were sent right before the update are the same ones", async () => {
    for (const treatment of ["keeps everything", "removes everything invisible", "shortens"]) {
        for (const hasNonce of [true, false]) {
            const { discord, log, encrypt, open, post, pass, see, getDelivery, getState } = createDiscord(TREATMENTS[treatment], { hasNonce });
            const text = encrypt("x".repeat(100));
            await getDelivery().hide({ channelId: CHANNEL, text });
            getDelivery().stop();
            const content = hideWithMagic(text, "Encrypted message", "dense")!;
            open({ ...getState(), pending: [{ ...getState().pending[0], content }] });
            post(discord.treat(content));
            getDelivery().onConnected();
            await pass();
            assert.equal(see(log[0]), "x".repeat(100));
            assert.equal(discord.edits, treatment === "keeps everything" ? 0 : 1);
            assert.deepEqual(getState().pending, []);
        }
    }
});

test("an edit and a repair don't get in each other's way", async () => {
    const { log, say, edit, pass, see, encrypt, deliver, getDelivery, getState } = createDiscord(TREATMENTS["removes everything invisible"]);
    await say("first");
    await edit(log[0], "second");
    await edit(log[0], "third");
    await pass();
    assert.equal(see(log[0]), "third");

    // Deleted before it could be repaired
    getDelivery().reset();
    const message = deliver(await getDelivery().hide({ channelId: CHANNEL, text: encrypt("deleted") }), true);
    log.pop();
    getDelivery().onEvent({ type: "MESSAGE_CREATE", channelId: CHANNEL, message });
    getDelivery().onEvent({ type: "MESSAGE_DELETE", channelId: CHANNEL, id: message.id });
    await pass();
    assert.deepEqual(getState().pending, []);
});

test("a failed message that is sent again keeps its phrase, and nothing is hidden when it's off", async () => {
    const { settings, log, encrypt, deliver, pass, see, getDelivery, getState } = createDiscord(TREATMENTS["keeps everything"], { phrases: { phrases: ["a b", "c d"] } });
    const text = encrypt("again");
    const first = await getDelivery().hide({ channelId: CHANNEL, text });
    assert.equal(await getDelivery().hide({ channelId: CHANNEL, text, phrase: "a b" }), first);
    assert.equal(getState().pending.length, 1);
    deliver(first);
    await pass();
    assert.equal(see(log[0]), "again");
    assert.deepEqual(getState().pending, []);

    settings.isOn = false;
    assert.equal(await getDelivery().hide({ channelId: CHANNEL, text }), shorten(text));
});

test("if Discord refuses hidden messages, they can be sent again without that", async () => {
    const { log, encrypt, deliver, emit, pass, see, getDelivery } = createDiscord(TREATMENTS["keeps everything"]);
    const refuse = (content: string) => {
        emit({ type: "MESSAGE_CREATE", channelId: CHANNEL, optimistic: true, message: { id: content, channel_id: CHANNEL, author: { id: ALICE }, content, nonce: content } });
        emit({ type: "MESSAGE_SEND_FAILED", channelId: CHANNEL, messageId: content });
    };
    for (let i = 0; i < 4; i++) {
        const text = encrypt("Hi");
        const content = await getDelivery().hide({ channelId: CHANNEL, text });
        assert.equal(isBare(content), i === 3);
        if (i < 3) refuse(content);
        const again = await getDelivery().hide({ channelId: CHANNEL, text, phrase: "Encrypted message" });
        assert.equal(again, shorten(text));
        deliver(again);
        await pass();
    }
    assert.deepEqual(log.map(see), Array(4).fill("Hi"));
    assert(!getDelivery().isWorking("Encrypted message"));
});

test("nothing is hidden if it can't be saved or nobody knows what happened to the last ones", async () => {
    const { discord, encrypt, pass, getDelivery } = createDiscord(TREATMENTS["keeps everything"], { hasEvents: false });
    discord.isOnline = false;
    for (let i = 0; i < 3; i++) assert.notEqual(reveal(await getDelivery().hide({ channelId: CHANNEL, text: encrypt("x") })), "");
    await pass();
    const text = encrypt("x");
    assert.equal(await getDelivery().hide({ channelId: CHANNEL, text }), shorten(text));

    const failing = createDelivery({ now: () => 0, wait: () => new Promise(() => { }), save: () => Promise.reject(new Error("Full")), fetch: async () => [], edit: async () => ({ id: "1" }), getLastMessageId: () => "1", canRead: () => false, getPhrases: () => defaultPhrases, onChange() { }, onError() { } }, ALICE);
    assert.equal(await failing.hide({ channelId: CHANNEL, text }), shorten(text));
});

test("messages that version 1.1 posted in the long form are the same ones", async () => {
    for (const isShort of [false, true]) {
        const { log, edit, encrypt, post, pass, see, emit, getDelivery, getState } = createDiscord(TREATMENTS["removes everything invisible"]);
        const text = encrypt("first");
        await getDelivery().hide({ channelId: CHANNEL, text });
        // What was still unknown before the update can be there as base64
        const message = post(isShort ? shorten(text) : text);
        emit({ type: "MESSAGE_CREATE", channelId: CHANNEL, message });
        await pass(1000);
        assert.deepEqual(getState().pending, []);

        await edit(log[0], "second");
        await pass();
        assert.equal(see(log[0]), "second");
        assert.match(log[0].content, /^\.AQAA/);
        assert.notEqual(expand(log[0].content), log[0].content);
    }
});

test("sending doesn't wait for a disk that hangs", async () => {
    const waits: number[] = [];
    const delivery = createDelivery({
        now: () => 0,
        wait: async ms => { waits.push(ms); },
        save: () => new Promise(() => { }),
        fetch: async () => [],
        edit: async () => ({ id: "1" }),
        getLastMessageId: () => "1",
        canRead: () => false,
        getPhrases: () => defaultPhrases,
        onChange() { },
        onError() { }
    }, ALICE);
    for (const text of ["one", "two"]) {
        const encrypted = encryptText(text, 0, key, place, createRandom(text));
        assert.equal(await delivery.hide({ channelId: CHANNEL, text: encrypted }), shorten(encrypted));
    }
    assert.ok(waits.every(ms => ms <= 1000));
});
