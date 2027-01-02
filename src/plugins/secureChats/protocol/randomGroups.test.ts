/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Random things happen in groups, also with attackers. SEED=<n> SECONDS=<n> runs more of them, and SHOW=<messages> prints the end of a failed one

import assert from "node:assert/strict";
import { test } from "node:test";

import { createRandom } from "./createVectors";
import { DmState, Offer, ROTATE_AFTER_MS } from "./dm";
import { ChatRecord, GroupView, RawMessage } from "./engine";
import { createGroupKey, createJoin, createPair, GroupChat, mustChoose, openGroupKey, openHistory, readGroupKey, readHistory, readJoin, shareGroupKey } from "./group";
import { createInit, createReply, readInit } from "./handshake";
import { createRequest, decryptText, isHidden, MessageKey, parse, toText, Type, Wanted } from "./messages";
import { ALICE, BOB, CAROL, createDiscord, DAVE, Device, Discord, ERIN, getGroup, getStates, GROUP, names, show } from "./simulation";

let current: Discord | undefined;

const createNext = (seed: string) => {
    const random = createRandom(seed);
    return (max: number) => (random(2)[0] * 256 + random(2)[1]) % max;
};

type OtherView = GroupView["others"][number];
/** What the others say when the user asks them in another way: what an attacker made, and who was removed */
interface Truth {
    isFakeChat(chat: OtherView): boolean;
    isFakeWish(hash?: string): boolean;
    isFakeOffer(offer: Offer): boolean;
    isOut(memberId: string): boolean;
}

const removeOut = async ({ engine }: Device, { isOut }: Pick<Truth, "isOut">) => {
    for (const id of engine.getGroupView(GROUP).memberIds) if (isOut(id)) await engine.removeMember(GROUP, id).catch(() => { });
};
const choose = (device: Device, truth: Pick<Truth, "isFakeChat" | "isOut">) => {
    const { engine } = device;
    const { others } = engine.getGroupView(GROUP);
    const real = others.find(chat => !truth.isFakeChat(chat));
    void (real ? engine.askToJoin(GROUP, real.id) : engine.stay(GROUP, others.map(({ id }) => id)).then(() => removeOut(device, truth))).catch(() => { });
};

/** What the people do until everybody who should be in is in */
const settle = async (discord: Discord, friends: Device[], say: (device: Device, isHarmless: boolean) => Promise<unknown>, truth: Truth) => {
    const ids = friends.map(({ userId }) => userId);
    for (let round = 0; round < 15; round++) {
        friends.forEach(({ engine }) => void engine.onConnected());
        // There is a limit for answers per day
        await discord.pass(86_400_000);
        // Also if only some saw a key before it was deleted, or if everybody who was in lost their keys
        const isIn = friends.some(device => getGroup(device)?.current);
        // After a few days without an answer, they find another way
        void friends.find(({ engine }) => !engine.isSecure(GROUP) || (!isIn || round === 6 || round === 10) && engine.getGroupView(GROUP).canStart)?.engine.start(GROUP).catch(() => { });
        await discord.pass();
        for (const device of friends) {
            void removeOut(device, truth);
            await discord.pass(5000);
            // They can't remove anybody without the newest key. Until then they see who is on the list, and write nothing that matters
            await say(device, device.engine.getGroupView(GROUP).memberIds.some(truth.isOut));
            await discord.pass(70_000);
            const { state, others, canAsk } = device.engine.getGroupView(GROUP);
            const real = others.filter(chat => !truth.isFakeChat(chat) && ids.includes(chat.makerId));
            // Two groups of people that don't know each other's keys, so they have to agree on one
            const chosen = friends[round % friends.length];
            const other = real.find(({ makerId }) => makerId === chosen.userId) ?? (state === "in" ? undefined : real[0]);
            if (other && device !== chosen && state !== "choose") void device.engine.askToJoin(GROUP, other.id).catch(() => { });
            else if (state === "choose") choose(device, truth);
            else if (canAsk) void device.engine.askToJoin(GROUP).catch(() => { });
            await discord.pass(5000);
            const members = device.engine.getGroupView(GROUP).members.filter(({ id, wish }) => ids.includes(id) && !truth.isFakeWish(wish));
            const member = members.find(({ state }) => state.startsWith("asks")) ?? (device.engine.getGroupView(GROUP).memberIds.length === 1 ? members.find(({ state, canLetIn }) => canLetIn && state === "plugin") : undefined);
            if (member && state === "in") void device.engine.letIn(GROUP, member.id, false).catch(() => { });
            // Somebody says that they aren't in, but it looks like they are. Or they are in, but still not connected, so nobody can read the other
            const outside = friends.find(({ userId, engine }) => ["in", "verified"].includes(getStates(device)[userId]) && ["out", "removed"].includes(engine.getGroupView(GROUP).state))
                ?? friends.find(({ userId }) => members.some(it => it.id === userId && it.state === "in" && !it.isConnected));
            if ((round === 8 || round === 12) && !member && state === "in" && outside) void device.engine.removeMember(GROUP, outside.userId).catch(() => { });
            await discord.pass(70_000);
            // A warning needs an answer
            for (const { id, exchange } of device.engine.getGroupView(GROUP).members) {
                const offer = exchange?.dm.offer;
                if (offer && ids.includes(id)) void (truth.isFakeOffer(offer) ? device.engine.decline : device.engine.accept)(exchange.channelId, offer, exchange.partnerId).catch(() => { });
            }
            await discord.pass(5000);
        }
    }
};
/** Nobody has a key anymore, and everybody thinks that somebody else does */
const isLost = (friends: Device[]) => friends.every(device => !getGroup(device)?.current);

const assertSame = async (discord: Discord, friends: Device[], say: (device: Device) => Promise<unknown>) => {
    const last: RawMessage[] = [];
    for (const device of friends) {
        const message = await say(device);
        assert(typeof message === "object", `${names[device.userId]}: ${message}`);
        await discord.pass(60_000);
        last.push(message as RawMessage);
    }
    for (const reader of friends) for (const message of last) assert.equal(discord.see(reader, GROUP, message), "x", `${names[reader.userId]} can't read ${names[message.senderId]}`);
    assert.equal(new Set(friends.map(device => getGroup(device).current?.keyId)).size, 1);
};

const runRandom = async (seed: number) => {
    const next = createNext(`group ${seed}`);
    const discord = createDiscord();
    current = discord;
    const channel = discord.channels[GROUP];
    const people = [ALICE, BOB, CAROL, DAVE];
    channel.userIds = [...people, ERIN];
    const devices = channel.userIds.map(id => discord.addDevice(id, {}, `${seed} ${id}`));
    const friends = devices.slice(0, 4);
    // Nobody ever lets her in
    const spy = devices[4];
    const sent: RawMessage[] = [];
    const running: Promise<unknown>[] = [];
    const inGroup = ({ userId }: Device) => channel.userIds.includes(userId);
    /** Somebody had to choose a chat, although nobody attacks */
    let wasAsked = false;

    const check = () => {
        wasAsked ||= friends.some(({ engine }) => engine.getGroupView(GROUP).state === "choose");
        for (const message of sent) for (const reader of devices) {
            const result = reader.engine.read(GROUP, message, discord.getNow());
            if (result?.kind !== "text") continue;
            assert(reader !== spy, "Somebody who wasn't let in can read");
            assert(discord.allowed.get(message.id)!.includes(reader.userId) || result.sharedBy, `${names[reader.userId]} reads what wasn't for them`);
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
            sent.push(message);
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
                if (!inGroup(other)) channel.userIds = [...channel.userIds, other.userId];
                else if (next(2)) discord.leaveSilently(other.userId);
                else channel.userIds = channel.userIds.filter(id => id !== other.userId);
                break;
            }
            case 6: if (canAct && other !== device) running.push(device.engine.removeMember(GROUP, other.userId)); break;
            case 7:
            case 8: if (canAct && getStates(device)[other.userId]?.startsWith("asks")) running.push(device.engine.letIn(GROUP, other.userId, next(2) === 0)); break;
            default: {
                if (!canAct) break;
                const old = sent.findLast(({ senderId }) => senderId === device.userId);
                if (old && next(4) === 0) running.push(discord.edit(device, GROUP, old, "x"));
                else await say(device);
            }
        }
        running.forEach(promise => promise.catch(() => { }));
        await discord.pass(next(3000));
        check();
    }

    channel.userIds = [...people, ERIN];
    devices.forEach(device => { device.isOnline = true; });
    void spy.engine.onConnected();
    await settle(discord, friends, say, { isFakeChat: () => false, isFakeWish: () => false, isFakeOffer: () => false, isOut: () => false });
    if (isLost(friends)) return "lost";
    await assertSame(discord, friends, say);
    check();
    if (wasAsked) return "asked";
};

/**
 * Erin was never let in. Dave was, until the others removed him or he left, and from then on somebody uses what his device knew.
 * If Discord helps them, it also shows messages as sent by others, hides some, and repeats old ones
 */
const runAttack = async (seed: number, hasDiscord: boolean) => {
    const next = createNext(`attack ${seed}`);
    const random = createRandom(`attacker ${seed}`);
    const pick = <T>(list: T[]) => list[next(list.length)] as T | undefined;
    const discord = createDiscord();
    current = discord;
    const channel = discord.channels[GROUP];
    const people = [ALICE, BOB, CAROL, DAVE, ERIN];
    channel.userIds = people;
    const fakeKeys = new Set<string>();
    /** Somebody joined a chat that the attacker made. That is only possible for people whose wish to join is still open, which can be 30 days old, and only if Discord helps */
    let isFooled = false;
    let wasImpossible = false;
    const isOut = (id: string) => id === ERIN || wasCaptured && id === DAVE;
    const truth = { isOut, isFakeChat: ({ id, memberIds }: OtherView) => fakeKeys.has(id) || memberIds.some(isOut) };
    /** Nothing is sent before the user chose a chat or got the newest key */
    const isInFake = (group?: GroupChat) => group?.current !== undefined && !group.next && fakeKeys.has(group.current.keyId) && !mustChoose(group);
    const noteFooled = (before: ChatRecord | undefined, after: ChatRecord) => {
        if (!isInFake(after.group) || isInFake(before?.group)) return;
        isFooled = true;
        const wasAsking = before?.group?.join !== undefined && !before.group.current;
        // They stay there if Discord hides the real one. But they know about Dave then, and remove him as soon as they can
        const hasChosen = after.group!.decidedIds.length > 0;
        wasImpossible ||= !hasDiscord || !wasAsking && !hasChosen;
    };
    const friends = [ALICE, BOB, CAROL].map(id => {
        const disk: Record<string, unknown> = {};
        const save = async (name: string, value: unknown) => {
            noteFooled(disk[name] as ChatRecord | undefined, value as ChatRecord);
            disk[name] = structuredClone(value);
        };
        return discord.addDevice(id, { save }, `${seed} ${id}`, disk);
    });
    const dave = discord.addDevice(DAVE, {}, `${seed} dave`);
    const running: Promise<unknown>[] = [];

    /** Keys of the attacker with one person, by id */
    const locks = new Map<string, MessageKey>();
    const withDave: Record<string, MessageKey[]> = {};
    const groupKeys = new Map<string, MessageKey>();
    const fakeWishes = new Set<string>();
    const sessions = new Map<string, ReturnType<typeof createGroupKey>["session"]>();
    let wasCaptured = false;
    /** These know that Dave is out */
    const dropped = new Set<Device>();
    /** The group keys from before that */
    const earlier = new Set<string>();
    const secrets: RawMessage[] = [];

    const learn = () => {
        for (const { senderId, text } of channel.log) {
            const message = parse(text);
            try {
                if (message?.type === Type.GroupKey || message?.type === Type.GroupShare) {
                    const key = readGroupKey(message.bytes, message.type, GROUP, senderId);
                    for (const { recipientId, dmKeyId } of key.wraps) {
                        const lock = locks.get(dmKeyId);
                        const opened = lock && openGroupKey(key, recipientId, () => ({ key: lock, isCurrent: true }));
                        if (opened) sessions.set(opened.session.keyId, opened.session);
                        if (opened) groupKeys.set(opened.session.keyId, opened.session);
                    }
                } else if (message?.type === Type.GroupHistory) {
                    const history = readHistory(message.bytes);
                    const lock = locks.get(history.dmKeyId);
                    if (lock) openHistory(history, GROUP, senderId, lock).forEach(key => groupKeys.set(key.keyId, key));
                }
            } catch { }
        }
    };
    const check = () => {
        assert(!wasImpossible, "Somebody joined a chat of the attackers");
        if (!wasCaptured || isFooled) return;
        for (const device of friends) {
            const key = getGroup(device)?.current;
            if (key && !key.allowedIds.includes(DAVE) && !earlier.has(key.keyId)) dropped.add(device);
        }
        learn();
        for (const { id, senderId, text } of secrets) for (const key of groupKeys.values()) {
            let result;
            try { result = decryptText(parse(text)!.bytes, key, { channelId: GROUP, senderId }, id); } catch { }
            assert.equal(result, undefined, `The attacker reads ${names[senderId]}`);
        }
    };
    const say = async (device: Device, isHarmless = false) => {
        // Somebody who had to choose asked the others, and knows who shouldn't be on the list
        const isCareful = isHarmless || getGroup(device)?.decidedIds.length > 0 && device.engine.getGroupView(GROUP).memberIds.some(isOut);
        // Without the help of Discord, everybody knows that Dave is out as soon as they are online
        const isSecret = hasDiscord ? dropped.has(device) && !isCareful : wasCaptured;
        const message = await discord.say(device, GROUP, "x").catch(error => `failed: ${error.message}`);
        if (isSecret) assert.notEqual(message, "plain", "Sent without a key");
        if (isSecret && typeof message === "object") secrets.push(message);
        return message;
    };
    const capture = async (removerId?: string) => {
        const removers = friends.filter(device => device.isOnline && getStates(device)[DAVE] === "in");
        const remover = removers.find(device => getGroup(device).changes[DAVE]) ?? removers.find(({ userId }) => userId === removerId) ?? pick(removers);
        // Nobody else may have let him in just now
        if (!remover || friends.some(device => device !== remover && getGroup(device)?.changes[DAVE])) return;
        const addLock = (memberId: string, dm?: DmState) => [dm?.session, dm?.ready?.session, ...Object.values(dm?.replies ?? {}).map(reply => reply.session), ...dm?.history ?? []].forEach(key => {
            if (!key) return;
            locks.set(key.keyId, key);
            (withDave[memberId] ??= []).push(key);
        });
        for (const { userId } of friends) {
            addLock(userId, dave.engine.getRecord(discord.getDm(DAVE, userId))?.dm);
            addLock(userId, getGroup(dave)?.pairs[userId]?.dm);
        }
        getGroup(dave)?.keys.forEach(key => groupKeys.set(key.keyId, key));
        const session = getGroup(dave)?.current;
        if (session) sessions.set(session.keyId, session);
        dave.isOnline = false;
        dave.engine.stop();
        friends.forEach(device => getGroup(device)?.keys.forEach(({ keyId }) => earlier.add(keyId)));
        if (next(2)) {
            const removing = remover.engine.removeMember(GROUP, DAVE).then(() => true, () => false);
            await discord.pass(3000);
            if (!await removing) return;
            dropped.add(remover);
        } else {
            if (next(2)) discord.leaveSilently(DAVE);
            else channel.userIds = people.filter(id => id !== DAVE);
            const online = friends.filter(device => device.isOnline && getGroup(device)?.current);
            await Promise.all([...online.map(({ engine }) => engine.sync(GROUP)), discord.pass(3000)]);
            online.forEach(device => dropped.add(device));
            channel.userIds = people;
        }
        wasCaptured = true;
    };

    /** Also by changing an older message, but everybody can see that */
    const send = (senderId: string, text: string) => {
        const old = [DAVE, ERIN].includes(senderId) && next(5) === 0 ? pick(channel.log.filter(message => message.senderId === senderId && !message.movedIds)) : undefined;
        if (old) old.text = text;
        else discord.send(GROUP, senderId, text);
    };
    const getSender = () => pick(hasDiscord ? people : [DAVE, ERIN])!;
    const attack = () => {
        const as = getSender();
        const victim = pick(friends)!;
        const others = people.filter(id => id !== as);
        const lockFor = (id: string) => as === DAVE ? pick(withDave[id] ?? []) : id === DAVE ? pick(withDave[as] ?? []) : undefined;
        const { current: used, next: newest } = getGroup(victim) ?? {};
        switch (next(9)) {
            case 0:
            case 1: {
                const allowedIds = others.filter(() => next(3));
                const dmKeys = Object.fromEntries(allowedIds.flatMap(id => lockFor(id) ? [[id, lockFor(id)!]] : []));
                const replaces = pick([undefined, used, used, newest, newest, pick([...sessions.values()])]);
                const { session, text } = createGroupKey({ channelId: GROUP, userId: as, memberIds: others, allowedIds, dmKeys, replaces }, random);
                fakeKeys.add(session.keyId);
                groupKeys.set(session.keyId, session);
                sessions.set(session.keyId, session);
                return void send(as, text);
            }
            case 2: {
                const session = pick([...sessions.values()]);
                const lock = lockFor(victim.userId);
                if (session?.allowedIds.includes(as) && lock) send(as, shareGroupKey(GROUP, as, session, { [victim.userId]: lock }));
                return;
            }
            case 3: {
                const old = pick(channel.log.filter(({ text }) => isHidden(text)));
                if (!old) return;
                const senderId = hasDiscord && next(2) ? old.senderId : as;
                const message = parse(old.text)!;
                // With another sender it is another key, if it is one at all
                if (message.type === Type.GroupKey && senderId !== old.senderId) try { fakeKeys.add(readGroupKey(message.bytes, message.type, GROUP, senderId).keyId); } catch { }
                return void send(senderId, old.text);
            }
            case 4: {
                const old = channel.log.filter(({ text }) => parse(text)?.type === Type.Join).at(-1 - next(3));
                if (!old || old.senderId === as) return;
                const { session, bytes } = createReply({ channelId: GROUP, userId: as, partnerId: old.senderId }, undefined, readInit(readJoin(parse(old.text)!.bytes).init), random);
                locks.set(session.keyId, session);
                if (as === DAVE) (withDave[old.senderId] ??= []).push(session);
                return void send(as, createPair(as, old.senderId, bytes));
            }
            case 5: {
                const { init } = createInit({ channelId: GROUP, userId: as, partnerId: "0" }, undefined, random);
                const bytes = createJoin(GROUP, as, used?.keyId ?? "0".repeat(16), init, {});
                fakeWishes.add(readJoin(bytes).hash);
                return void send(as, toText(bytes));
            }
            case 6: {
                if (as === victim.userId) return;
                const { init } = createInit({ channelId: GROUP, userId: as, partnerId: victim.userId }, undefined, random);
                return void send(as, createPair(as, victim.userId, init, pick([undefined, ...groupKeys.values()])));
            }
            case 7: {
                // Maybe the key that let somebody in
                const own = pick(channel.log.filter(message => message.senderId === DAVE && !message.movedIds && [Type.GroupKey, Type.GroupShare].some(type => type === parse(message.text)?.type)));
                if (!own) return;
                if (next(2)) own.text = "x";
                else discord.remove(GROUP, own.id);
                return;
            }
            default: {
                if (!hasDiscord) return void (newest ?? used ? send(as, createRequest(Wanted.GroupKey, Buffer.from((newest ?? used)!.keyId, "hex"))) : undefined);
                // Only some of the messages from now on are shown there
                const { hides } = victim;
                const start = BigInt(channel.log.at(-1)?.id ?? 0);
                const end = start + (BigInt(next(600_000)) << 22n);
                const from = pick(people);
                victim.hides = message => hides(message) || message.senderId === from && BigInt(message.id) > start && BigInt(message.id) < end;
            }
        }
    };

    if (next(2)) await discord.connect(friends[0], friends[1]);
    if (next(2)) await discord.connect(friends[next(3)], dave);
    void friends[0].engine.start(GROUP).catch(() => { });
    await discord.pass();
    for (let i = 30 + next(50); i > 0; i--) {
        const device = pick(friends)!;
        const other = pick([...friends, ...wasCaptured || !dave.isOnline ? [] : [dave]])!;
        const { isOnline } = device;
        const asking = wasCaptured || !dave.isOnline ? [] : dave.engine.getGroupView(GROUP).members.filter(({ id, state }) => id !== ERIN && state.startsWith("asks"));
        if (asking.length && next(2)) {
            void dave.engine.letIn(GROUP, asking[0].id, next(2) === 0).catch(() => { });
            await discord.pass(5000);
            // Then they may remove him before the others are back
            if (next(2)) await capture(asking[0].id);
        }
        if (wasCaptured) attack();
        else if (i % 4 === 0) await capture();
        switch (next(8)) {
            case 0:
                device.isOnline = !isOnline;
                if (device.isOnline) void (next(2) ? device.restart() : device.engine.onConnected());
                break;
            case 1: await discord.pass(next(2) ? next(86_400_000) : ROTATE_AFTER_MS); break;
            case 2: if (isOnline && other !== device && next(3) === 0) running.push(device.engine.removeMember(GROUP, other.userId)); break;
            case 3:
            case 4: {
                const { members } = device.engine.getGroupView(GROUP);
                const { state, wish } = members.find(({ id }) => id === other.userId) ?? {};
                if (isOnline && state?.startsWith("asks") && !fakeWishes.has(wish ?? "")) running.push(device.engine.letIn(GROUP, other.userId, next(2) === 0, wish));
                break;
            }
            case 5:
                if (isOnline && device.engine.getGroupView(GROUP).state === "choose") choose(device, truth);
                if (isOnline && ["removed", "lost"].includes(device.engine.getGroupView(GROUP).state)) running.push(device.engine.askToJoin(GROUP)); break;
            default: if (isOnline) await say(device);
        }
        running.forEach(promise => promise.catch(() => { }));
        await discord.pass(next(3000));
        check();
        if (isFooled) return "fooled";
    }
    if (!wasCaptured) return "nothing";
    friends.forEach(device => {
        device.isOnline = true;
        device.hides = () => false;
    });
    await settle(discord, friends, say, {
        ...truth,
        isFakeWish: hash => fakeWishes.has(hash ?? ""),
        isFakeOffer: offer => "session" in offer ? locks.has(offer.session.keyId) : "init" in offer && fakeWishes.has(offer.hash)
    });
    check();
    if (isLost(friends)) return "lost";
    if (isFooled) return "fooled";
    assert(friends.every(device => getGroup(device).current), friends.map(device => device.engine.getGroupView(GROUP).state).join());
    await assertSame(discord, friends, say);
    check();
};

/** found: seeds that failed once */
const repeat = async (run: (seed: number) => Promise<string | void>, found: number[] = []) => {
    const end = Date.now() + Number(process.env.SECONDS ?? 3) * 1000;
    const first = Number(process.env.SEED ?? 1);
    const results: Record<string, number> = {};
    for (let i = 0; i < found.length || Date.now() < end; i++) {
        const seed = found[i] ?? first + i - found.length;
        try {
            const result = await run(seed) ?? "fine";
            results[result] = (results[result] ?? 0) + 1;
        } catch (error) {
            if (process.env.SHOW && current) show(current, -Number(process.env.SHOW));
            throw new Error(`Seed ${seed}: ${(error as Error).stack}`);
        }
    }
    console.log("Random runs:", results);
    // It was 6% before people could start again after a day without an answer, and then none of 4000
    assert((results.lost ?? 0) <= 1 + (results.fine ?? 0) / 500, "Everybody lost their keys too often");
};

test("random groups", { timeout: 600_000 }, () => repeat(runRandom));
test("random groups with an outsider and a removed member", { timeout: 600_000 }, () => repeat(seed => runAttack(seed, false)));
test("random groups with a Discord that lies", { timeout: 600_000 }, () => repeat(seed => runAttack(seed, true), [93000166]));
