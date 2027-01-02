/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// A simulated Discord with its own clock, for tests with several people and devices

import assert from "node:assert/strict";

import { getTime, toSnowflake } from "./bytes";
import { getHidden, getPhrase, hide, hideWithMagic, reveal } from "./carrier";
import { createRandom } from "./createVectors";
import { addQrCode, createQrCodes, readQrTransfer, writeTransfer } from "./devices";
import { ACCOUNT, Account, ChatRecord, createEngine, Engine, Platform, RawMessage } from "./engine";
import { GroupChat, readGroupKey } from "./group";
import { parse, Type } from "./messages";
import { expand, shorten } from "./short";

export const [ALICE, BOB, CAROL, DAVE, ERIN] = ["100000000000000001", "100000000000000002", "100000000000000003", "100000000000000004", "100000000000000005"];
export const GROUP = "500";
export const names: Record<string, string> = { [ALICE]: "alice", [BOB]: "bob", [CAROL]: "carol", [DAVE]: "dave", [ERIN]: "erin" };

const drain = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

/** Older versions see text that they don't know instead of short messages */
const toView = ({ isOld, onlyReadsMagic }: Pick<Device, "isOld" | "onlyReadsMagic">, message: RawMessage) => {
    const { text } = message;
    if (isOld && expand(text) !== text) return { ...message, text: "." };
    return (isOld || onlyReadsMagic) && getPhrase(text) !== undefined && getHidden(text) !== reveal(text) ? { ...message, text: getPhrase(text)! } : message;
};

/** Whoever changes the text later edits it */
const createMessage = ({ text: first, ...message }: RawMessage): RawMessage => {
    let text = first;
    return Object.defineProperties({ ...message, text }, {
        text: { enumerable: true, get: () => text, set: value => { text = value; } },
        isEdited: { enumerable: true, get: () => text !== first || undefined }
    });
};

export function createDiscord() {
    /** Like in Discord, the group says who leaves and comes back, except for somebody who leaves silently */
    const members = { ids: [ALICE, BOB, CAROL, DAVE], isSilent: false };
    const channels: Record<string, { userIds: string[]; isGroup: boolean; log: RawMessage[]; }> = {
        [GROUP]: {
            get userIds() { return members.ids; },
            set userIds(ids) {
                const before = members.ids;
                members.ids = ids;
                const left = members.isSilent ? [] : before.filter(id => !ids.includes(id));
                if (devices.length) [...left, ...ids.filter(id => !before.includes(id))].forEach(id => send(GROUP, id, "", [id]));
            },
            isGroup: true,
            log: []
        }
    };
    const leaveSilently = (userId: string) => {
        members.isSilent = true;
        channels[GROUP].userIds = members.ids.filter(id => id !== userId);
        members.isSilent = false;
    };
    const people = [ALICE, BOB, CAROL, DAVE, ERIN];
    people.forEach((a, i) => people.slice(i + 1).forEach(b => { channels[`7${i}${people.indexOf(b)}`] = { userIds: [a, b], isGroup: false, log: [] }; }));
    const getDm = (a: string, b: string) => Object.keys(channels).find(id => !channels[id].isGroup && channels[id].userIds.includes(a) && channels[id].userIds.includes(b))!;

    let now = 1_798_761_600_000;
    let count = 0;
    const timers: { time: number; resolve(value: unknown): void; }[] = [];
    const devices: Device[] = [];
    /** Not each of them has a phrase, and older versions hide the magic too */
    const hidden = ({ isOld, onlyReadsMagic }: Device, text: string) => count % 3 && (isOld || onlyReadsMagic ? hideWithMagic : hide)(text, "👋", "dense") || (isOld ? text : shorten(text));

    const send = (channelId: string, senderId: string, text: string, movedIds?: string[]) => {
        const message = createMessage({ id: String(BigInt(toSnowflake(now)) + BigInt(count++)), senderId, text, ...movedIds && { movedIds } });
        channels[channelId].log.push(message);
        devices.filter(({ isOnline, userId, hides }) => isOnline && channels[channelId].userIds.includes(userId) && !hides(message)).forEach(({ engine, ...device }) => engine.onMessage(channelId, toView(device, message)));
        return message;
    };

    /** Lets everything happen that is going to, for a minute or until a time */
    const pass = async (ms = 90_000) => {
        const end = now + ms;
        for (let i = 0; ; i++) {
            assert(i < 3000, `This goes on forever: ${timers.map(({ time }) => time - now)}`);
            await drain();
            const next = timers.filter(({ time }) => time <= end).sort((a, b) => a.time - b.time)[0];
            if (!next) break;
            timers.splice(timers.indexOf(next), 1);
            now = Math.max(now, next.time);
            next.resolve(undefined);
        }
        now = end;
    };

    const addDevice = (userId: string, options: Partial<Platform> = {}, name = `engine ${devices.length}`, disk: Record<string, unknown> = {}) => {
        const random = createRandom(name);
        const device = { userId, isOnline: true, hides: () => false, events: [] as string[], errors: [] as unknown[], disk } as unknown as Device;
        const platform: Platform = {
            random,
            now: () => now,
            wait: ms => new Promise(resolve => timers.push({ time: now + ms, resolve })),
            save: async (name, value) => { disk[name] = structuredClone(value); },
            post: async (channelId, text) => {
                if (!device.isOnline) throw new Error("Offline");
                send(channelId, userId, device.isOld ? expand(text) : text);
            },
            fetch: async (channelId, after, limit, before) => {
                const log = channels[channelId].log.filter(message => !device.hides(message) && (!after || BigInt(message.id) > BigInt(after)) && (!before || BigInt(message.id) < BigInt(before)));
                return (after ? log.slice(0, limit) : log.slice(-limit)).map(message => toView(device, message)).reverse();
            },
            exists: async (channelId, id) => channels[channelId].log.some(message => message.id === id),
            getChannel: channelId => {
                const channel = channels[channelId];
                return channel?.userIds.includes(userId) ? { isGroup: channel.isGroup, userIds: channel.userIds.filter(id => id !== userId), lastMessageId: channel.log.at(-1)?.id } : undefined;
            },
            getDm: partnerId => getDm(userId, partnerId),
            getChannelIds: () => Object.keys(channels).filter(id => channels[id].userIds.includes(userId)),
            isOff: () => false,
            mustAsk: () => false,
            getPasswordKey: async () => undefined,
            onEvent: (_, event) => device.events.push(event),
            onError: error => device.errors.push(error),
            ...options
        };
        const open = () => {
            const { [ACCOUNT]: account = {}, ...chats } = structuredClone(disk);
            device.engine = createEngine(platform, userId, account as Account, chats as Record<string, ChatRecord>);
        };
        device.restart = () => {
            device.engine.stop();
            open();
            return device.engine.onConnected();
        };
        open();
        devices.push(device);
        return device;
    };

    /** Who was let in with the key of a message, by its id */
    const allowed = new Map<string, string[]>();
    const say = async (device: Device, channelId: string, text: string) => {
        // A key can be replaced right after this
        const sending = device.engine.prepareSend(channelId).then(key => {
            if (typeof key !== "object") return key ?? "plain";
            const message = send(channelId, device.userId, hidden(device, device.engine.encrypt(channelId, text, key)));
            const { current } = device.engine.getRecord(channelId)?.group ?? {};
            if (current?.keyId === key.keyId) allowed.set(message.id, current.allowedIds);
            return message;
        });
        let isDone = false;
        const done = () => { isDone = true; };
        sending.then(done, done);
        for (let i = 0; i < 60 && !isDone; i++) await pass(1000);
        return sending;
    };
    /** Changes a message that the device sent before */
    const edit = async (device: Device, channelId: string, message: RawMessage, text: string) => {
        const key = await device.engine.prepareSend(channelId);
        if (typeof key !== "object") return;
        message.text = hidden(device, device.engine.encrypt(channelId, text, key, message.id));
        const { current } = device.engine.getRecord(channelId)?.group ?? {};
        allowed.set(message.id, current?.keyId === key.keyId ? current.allowedIds : []);
    };
    const see = (device: Device, channelId: string, message: RawMessage | string) => {
        assert(typeof message === "object", `Not sent: ${message}`);
        const result = device.engine.read(channelId, message, now);
        return result?.kind === "text" ? result.text : result?.kind;
    };

    const remove = (channelId: string, id: string) => {
        channels[channelId].log = channels[channelId].log.filter(message => message.id !== id);
        devices.filter(({ isOnline }) => isOnline).forEach(({ engine }) => engine.onDeleted(channelId, id));
    };
    const connect = async (a: Device, b: Device) => {
        await a.engine.start(getDm(a.userId, b.userId));
        await pass();
    };
    return { channels, devices, getDm, send, pass, addDevice, say, edit, allowed, see, remove, leaveSilently, connect, getNow: () => now };
}

export interface Device {
    userId: string;
    isOnline: boolean;
    /** Has a version that only knows the long form of messages */
    isOld?: boolean;
    /** Like 1.1.1-beta7, which doesn't find hidden messages without the magic */
    onlyReadsMagic?: boolean;
    /** What a Discord that lies doesn't show here */
    hides(message: RawMessage): boolean;
    engine: Engine;
    events: string[];
    errors: unknown[];
    disk: Record<string, unknown>;
    restart(): Promise<unknown>;
}

export type Discord = ReturnType<typeof createDiscord>;

/** What the QR codes of one device do on another one */
export const link = async (discord: Discord, from: Device, to: Device, ms?: number) => {
    await from.engine.prepareLink();
    let result: ReturnType<typeof addQrCode> | undefined;
    for (const code of createQrCodes(writeTransfer(from.engine.getTransfer(true)))) result = addQrCode(result?.progress, code);
    await to.engine.importTransfer(readQrTransfer(result!.transfer!, from.userId, discord.getNow()));
    await discord.pass(ms);
};

/** A group in which everybody has one device */
export const createGroup = (...ids: string[]) => {
    const discord = createDiscord();
    discord.channels[GROUP].userIds = ids;
    return { discord, devices: ids.map(id => discord.addDevice(id)) };
};
/** Only these are connected. Whoever comes back loads what they missed */
export const only = async (discord: Discord, all: Device[], ...online: Device[]) => {
    all.forEach(device => { device.isOnline = online.includes(device); });
    online.forEach(({ engine }) => void engine.onConnected());
    await discord.pass(120_000);
};
export const removeMember = async (discord: Discord, device: Device, memberId: string) => {
    const removing = device.engine.removeMember(GROUP, memberId);
    await discord.pass(3000);
    await removing;
};

/** One person encrypts the group, and lets in the others as they ask */
export const startGroup = async (discord: Discord, first: Device, ...others: Device[]) => {
    const starting = first.engine.start(GROUP);
    await discord.pass();
    await starting;
    for (const { userId } of others) {
        await letIn(discord, first, userId);
        await discord.pass();
    }
};
export const letIn = async (discord: Discord, device: Device, memberId: string, withHistory = false) => {
    const letting = device.engine.letIn(GROUP, memberId, withHistory);
    await discord.pass(3000);
    await letting;
};
export const getGroup = ({ engine }: Device) => engine.getRecord(GROUP)?.group as GroupChat;
export const getStates = ({ engine }: Device) => Object.fromEntries(engine.getGroupView(GROUP).members.map(({ id, state }) => [id, state]));

/** For finding out why a test fails */
export const show = (discord: Discord, from = 0) => {
    const toNames = (ids: string[] = []) => ids.map(id => names[id]).join();
    for (const { id, senderId, text, isEdited, movedIds } of discord.channels[GROUP].log.slice(from)) {
        const message = parse(text);
        let key: ReturnType<typeof readGroupKey> | undefined;
        try {
            key = message?.type === Type.GroupKey ? readGroupKey(message.bytes, message.type, GROUP, senderId) : undefined;
        } catch { }
        console.log(getTime(id), names[senderId], movedIds ? `moved ${toNames(movedIds)}` : Object.entries(Type).find(([, type]) => type === message?.type)?.[0], isEdited ? "edited" : "", key ? `${key.keyId} after ${key.replaces} for ${toNames(key.allowedIds)}` : "");
    }
    for (const device of discord.devices) {
        const { current, next, pairs, changes, asked, out, others, isUnclear } = getGroup(device) ?? {};
        console.log(names[device.userId], {
            current: current && `${current.keyId} ${current.allowedIds.map(id => names[id])}`,
            next: next && `${next.keyId} ${next.allowedIds?.map(id => names[id])}`,
            changes, asked, out, isUnclear, others: others?.map(({ keyId, makerId, allowedIds }) => `${keyId} ${names[makerId]} ${allowedIds.map(id => names[id])}`),
            pairs: Object.entries(pairs ?? {}).map(([id, { dm }]) => `${names[id]} ${dm.session?.keyId} ${dm.pending ? "pending" : ""} ${dm.offer?.kind ?? ""}`)
        });
    }
};
