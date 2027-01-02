/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// What tests use to forge messages in the simulated Discord

import assert from "node:assert/strict";

import { fromBase64 } from "./bytes";
import { createRandom } from "./createVectors";
import { getLockKey } from "./dm";
import { RawMessage } from "./engine";
import { createGroupKey, createJoin, createPair, openGroupKey, readGroupKey, readJoin, readPair } from "./group";
import { acceptReply, createInit, createReply, readInit } from "./handshake";
import { decryptText, MessageKey, parse, toText, Type } from "./messages";
import { Device, Discord, getGroup, GROUP } from "./simulation";

export const getLog = (discord: Discord, senderId: string, type: number) => discord.channels[GROUP].log.filter(message => message.senderId === senderId && parse(message.text)?.type === type);
export const getCurrent = (device: Device) => getGroup(device).current!;
export const getList = (device: Device) => getGroup(device).current?.allowedIds;
export const getPairKey = (device: Device, memberId: string) => getLockKey(getGroup(device).pairs[memberId].dm)!;
export const say = async (discord: Discord, device: Device, text = "secret") => {
    const message = await discord.say(device, GROUP, text);
    assert(typeof message === "object", `Not sent: ${message}`);
    return message;
};

/** What somebody with this key finds in a message */
export const readWith = (key: MessageKey, { id, senderId, text }: RawMessage) => {
    try {
        return decryptText(parse(text)!.bytes, key, { channelId: GROUP, senderId }, id).text;
    } catch { }
};
export const assertSecret = async (discord: Discord, key: MessageKey, ...devices: Device[]) => {
    for (const device of devices) assert.equal(readWith(key, await say(discord, device)), undefined);
};

export interface Forged {
    /** Who it is shown as */
    as: string;
    allowedIds: string[];
    dmKeys?: Record<string, MessageKey>;
    replaces?: { epoch: number; keyId: string; };
}
let forgeries = 0;
/** Discord shows a group key that the attacker made */
export const forgeKey = (discord: Discord, { as, allowedIds, dmKeys = {}, replaces }: Forged) => {
    const memberIds = discord.channels[GROUP].userIds.filter(id => id !== as);
    const { session, text } = createGroupKey({ channelId: GROUP, userId: as, memberIds, allowedIds, dmKeys, replaces }, createRandom(`forged ${forgeries++}`));
    discord.send(GROUP, as, text);
    return session;
};
/** Returns what reads the answers to it */
export const forgeJoin = (discord: Discord, as: string, memberId: string, keyId = "0".repeat(16)) => {
    const { text: _, ...pending } = createInit({ channelId: GROUP, userId: as, partnerId: memberId }, undefined, createRandom(`forged ${forgeries++}`));
    discord.send(GROUP, as, toText(createJoin(GROUP, as, keyId, pending.init, {})));
    return () => {
        const { bytes } = readPair(parse(getLog(discord, memberId, Type.Pair).at(-1)!.text)!.bytes, memberId);
        const key = acceptReply({ channelId: GROUP, userId: as, partnerId: memberId }, undefined, pending, bytes)!;
        const message = readGroupKey(parse(getLog(discord, memberId, Type.GroupKey).at(-1)!.text)!.bytes, Type.GroupKey, GROUP, memberId);
        return { key, session: openGroupKey(message, as, (_, keyId) => keyId === key.keyId ? { key, isCurrent: true } : undefined)!.session };
    };
};
export const forgeAnswer = (discord: Discord, as: string, memberId: string) => {
    const { init } = readJoin(fromBase64(getLog(discord, memberId, Type.Join).at(-1)!.text));
    const { session, bytes } = createReply({ channelId: GROUP, userId: as, partnerId: memberId }, undefined, readInit(init), createRandom(`forged ${forgeries++}`));
    discord.send(GROUP, as, createPair(as, memberId, bytes));
    return session;
};
export const getWarnings = ({ engine }: Device) => engine.getAttention(GROUP).hasWarning;
export const askToJoin = async (discord: Discord, device: Device, otherId?: string) => {
    const asking = device.engine.askToJoin(GROUP, otherId);
    await discord.pass();
    await asking;
};
