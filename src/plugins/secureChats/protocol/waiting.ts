/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Shows messages in the chat while they wait for encryption, on desktop and on phones

import { toSnowflake } from "./bytes";

/** All that Discord has of the text until it is encrypted, so nothing in Discord can send it */
export const PLACEHOLDER = "…";
/** Most messages are encrypted before that, and then the label would only flash */
const LABEL_DELAY_MS = 300;

/** What is shown in place of the placeholder */
export interface WaitingMessage {
    channelId: string;
    text: string;
    label?: string;
}

/** Nothing here may stop a message from being sent, so errors only go to onError */
export interface WaitingPlatform {
    /** Adds a message of the user that is being sent. A reply belongs to the first one */
    add(channelId: string, id: string, content: string, isFirst: boolean): void;
    change(channelId: string, id: string, content: string): void;
    remove(channelId: string, id: string): void;
    onError(error: unknown): void;
}

interface Options {
    channelId: string;
    /** The user sees all messages that a long text is split into */
    parts: string[];
    /** Discord's id for the first one until it is sent */
    id?: string;
    label: string;
}

/** Discord only uses the lower half for the ids that it makes itself */
const OWN_IDS = 1n << 21n;
interface LocalMessage {
    channelId: string;
    id: string;
    content: string;
    user: { id: string; username: string; discriminator: string; avatar: string; globalName?: string | null; bot?: boolean; };
    messageReference?: object;
    stickers?: unknown[];
}

const REPLY = 19;

/** The event that Discord uses to show its own messages while they are being sent */
export const getLocalMessageEvent = ({ channelId, id, content, user, messageReference, stickers }: LocalMessage) => ({
    type: "MESSAGE_CREATE",
    channelId,
    optimistic: true,
    isPushNotification: false,
    message: {
        id,
        nonce: id,
        channel_id: channelId,
        content,
        type: messageReference ? REPLY : 0,
        state: "SENDING",
        timestamp: new Date().toISOString(),
        author: { id: user.id, username: user.username, discriminator: user.discriminator, avatar: user.avatar, global_name: user.globalName, bot: user.bot ?? false },
        message_reference: messageReference,
        sticker_items: stickers,
        attachments: [],
        embeds: [],
        mentions: [],
        mention_channels: [],
        mention_roles: [],
        mention_everyone: false,
        pinned: false,
        tts: false,
        flags: 0
    }
});

let lastId = 0n;
/** Discord calls this a nonce. It replaces a message that has it as its id */
const createId = () => {
    const now = BigInt(toSnowflake(Date.now())) + OWN_IDS;
    lastId = now > lastId ? now : lastId + 1n;
    return lastId.toString();
};

const count = (files: number) => files === 1 ? "a file" : `${files} files`;
export const getWaitingLabel = (isEncrypting: boolean, files: number) =>
    isEncrypting ? `Encrypting${files ? ` ${count(files)}` : ""}, please wait…` : "Checking encryption, please wait…";

/** Every message that waits now is in messages, by id, until it is handed over */
export function showWaiting(messages: Map<string, WaitingMessage>, platform: WaitingPlatform, { channelId, parts, id, label }: Options) {
    const ids: string[] = [];
    /** Without the ones that Discord couldn't add */
    const shown = new Set<string>();
    let isLate = false;
    const attempt = (action: () => void) => {
        try {
            action();
        } catch (error) {
            platform.onError(error);
        }
    };

    const change = (waitingId: string, content: string) => {
        if (shown.has(waitingId)) attempt(() => platform.change(channelId, waitingId, content));
    };

    let added = 0;
    const add = (texts: string[]) => texts.forEach(text => {
        const isFirst = added++ === 0;
        const newId = isFirst && id || createId();
        ids.push(newId);
        messages.set(newId, { channelId, text, label: isLate ? label : undefined });
        attempt(() => {
            platform.add(channelId, newId, PLACEHOLDER, isFirst);
            shown.add(newId);
        });
    });
    const timer = setTimeout(() => {
        isLate = true;
        ids.forEach(waitingId => {
            messages.set(waitingId, { ...messages.get(waitingId)!, label });
            // Discord only draws what has changed
            change(waitingId, `${PLACEHOLDER} `);
        });
    }, LABEL_DELAY_MS);

    add(parts);

    return {
        /** The next one is ready, so Discord can have what is sent. Returns the id to send it with. rest is what didn't fit, in parts */
        handOver(content: string, rest: string[]) {
            const readyId = ids.shift()!;
            messages.delete(readyId);
            change(readyId, content);
            if (!ids.length) add(rest);
            if (!ids.length) clearTimeout(timer);
            return readyId;
        },
        /** Nothing more is sent */
        stop() {
            clearTimeout(timer);
            ids.splice(0).forEach(waitingId => {
                messages.delete(waitingId);
                attempt(() => platform.remove(channelId, waitingId));
            });
        }
    };
}
