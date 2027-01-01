/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Connects the shared engine to Discord. Keys are in DataStore and not in the plugin settings, because those can be synced to a server

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { Logger } from "@utils/Logger";
import { Message } from "@vencord/discord-types";
import { AuthenticationStore, ChannelStore, Constants, MessageStore, RelationshipStore, RestAPI, showToast, useEffect, useReducer } from "@webpack/common";

import { channelKeys, getChannelLabel, userKeys } from "./keys";
import { hide } from "./protocol/carrier";
import { DmEvent } from "./protocol/dm";
import { ACCOUNT, Account, ChatRecord, createEngine, Engine, Platform, RawMessage, SendKey } from "./protocol/engine";
import { isHidden, MessageKey } from "./protocol/messages";
import { settings } from "./settings";
import { derivePasswordKey } from "./utils";

const logger = new Logger("EncryptDMs");
const SUPPRESS_NOTIFICATIONS = 1 << 12;

let engine: Engine | undefined;
let loading: Promise<Engine | undefined> = Promise.resolve(undefined);
let openChat: (channelId: string) => void = () => { };
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

export const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

const toRaw = ({ id, author, content }: { id: string; author: { id: string; }; content?: string | null; }): RawMessage => ({ id, senderId: author.id, text: content ?? "" });

const getMessages = (channelId: string, query: Record<string, string | number>): Promise<RawMessage[]> =>
    RestAPI.get({ url: Constants.Endpoints.MESSAGES(channelId), query, retries: 2 }).then(({ body }) => body.map(toRaw));

const getPrivateChannel = (channelId: string) => {
    const channel = ChannelStore.getChannel(channelId);
    return channel?.isDM() || channel?.isGroupDM() ? channel : undefined;
};

const NOTICES: Partial<Record<DmEvent | "failed", (name: string) => { title: string; body: string; }>> = {
    warning: name => ({ title: `Key changed: ${name}`, body: "Nothing is sent in this chat until you decide. Click to see why" }),
    asked: name => ({ title: `${name} wants to start a secure chat`, body: "Click to answer" }),
    established: name => ({ title: `Secure chat with ${name}`, body: "New messages are encrypted. Click to compare codes" })
};

const createPlatform = (userId: string): Platform => ({
    random,
    now: Date.now,
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    save: (name, value) => DataStore.set(getStoreKey(userId, name), value),
    post: (channelId, text) => RestAPI.post({
        url: Constants.Endpoints.MESSAGES(channelId),
        body: { content: text, flags: SUPPRESS_NOTIFICATIONS, tts: false },
        retries: 2
    }),
    fetch: (channelId, after, limit) => getMessages(channelId, after ? { after, limit } : { limit }),
    exists: (channelId, messageId) => getMessages(channelId, { around: messageId, limit: 1 }).then(messages => messages.some(({ id }) => id === messageId)),
    getChannel(channelId) {
        const channel = getPrivateChannel(channelId);
        return channel && { isGroup: channel.isGroupDM(), userIds: channel.recipients, lastMessageId: channel.lastMessageId ?? undefined };
    },
    getDm: partnerId => ChannelStore.getDMFromUserId(partnerId),
    mustAsk: (channelId, partnerId) => !RelationshipStore.isFriend(partnerId)
        && !MessageStore.getMessages(channelId)._array.some(({ author }) => author.id === userId),
    async getPasswordKey(channelId, partnerId) {
        await Promise.all([channelKeys.ready, userKeys.ready]);
        const password = channelKeys.get(channelId) || userKeys.get(partnerId);
        return password ? derivePasswordKey(password) : undefined;
    },
    onEvent(channelId, event) {
        if (event === "failed") return showToast({ text: "A message of the key exchange couldn't be sent. EncryptDMs tries again later.", variant: "critical" });
        const notice = NOTICES[event]?.(getChannelLabel(channelId));
        if (notice) showNotification({ ...notice, permanent: event !== "established", onClick: () => openChat(channelId) });
    },
    onError: error => logger.error("Key exchange failed", error)
});

const getStoreKey = (userId: string, name: string) => `encryptDMs_v2_${userId}_${name}`;

async function load(userId: string) {
    const prefix = getStoreKey(userId, "");
    const keys = (await DataStore.keys<string>()).filter(key => typeof key === "string" && key.startsWith(prefix));
    const values = await DataStore.getMany(keys);
    const { [ACCOUNT]: account = {}, ...chats } = Object.fromEntries(keys.map((key, i) => [key.slice(prefix.length), values[i]]));
    return createEngine(createPlatform(userId), userId, account as Account, chats as Record<string, ChatRecord>);
}

export function startSecureChats(open: (channelId: string) => void) {
    openChat = open;
    const userId = AuthenticationStore.getId();
    if (userId) connect(userId);
}

export function connect(userId = AuthenticationStore.getId()) {
    if (engine?.userId !== userId) {
        stopSecureChats();
        const current = loading = load(userId).then(loaded => {
            if (loading !== current) {
                loaded.stop();
                return undefined;
            }
            engine = loaded;
            engine.subscribe(notify);
            notify();
            return engine;
        });
    }
    loading.then(loaded => loaded?.onConnected()).catch(error => logger.error("Couldn't load the keys", error));
}

export function stopSecureChats() {
    engine?.stop();
    engine = undefined;
    loading = Promise.resolve(undefined);
    notify();
}

export const getEngine = () => engine;

/** Rerenders when a chat changes */
export function useEngine() {
    const [, update] = useReducer((count: number) => count + 1, 0);
    useEffect(() => {
        listeners.add(update);
        return () => { listeners.delete(update); };
    }, []);
    return engine;
}

/** Whether this chat has a key or had one. Before the keys are loaded nobody knows, so this is true then */
export const mayBeSecure = (channelId: string) =>
    getPrivateChannel(channelId) !== undefined && (!engine || engine.isSecure(channelId));

export const isSecureChat = (channelId: string) => engine?.isSecure(channelId) ?? false;

/** Rejects if the keys couldn't be loaded, so that nothing is sent without them by accident */
export const prepareSend = (channelId: string): Promise<SendKey> =>
    getPrivateChannel(channelId) ? loading.then(loaded => loaded?.prepareSend(channelId)) : Promise.resolve(undefined);

export const encryptForChat = (channelId: string, text: string, key: MessageKey, editedId?: string) =>
    hide(engine!.encrypt(channelId, text, key, editedId), settings.store.coverText);

const getMessageTime = ({ editedTimestamp, timestamp }: Message) => Number(editedTimestamp ?? timestamp);

export const readMessage = (message: Message) =>
    engine?.read(message.channel_id, toRaw(message), getMessageTime(message));

export const openChatFile = (message: Message, head: Uint8Array) =>
    engine?.openFile(message.channel_id, message.author.id, head, getMessageTime(message));

/** Discord doesn't get to see the messages of exchanges, so they aren't in the chat. Returns whether to drop the event */
export function interceptEvent(event: any): boolean {
    try {
        switch (event.type) {
            case "MESSAGE_CREATE": {
                const { channelId, message, optimistic } = event;
                if (optimistic || !message?.author || !getPrivateChannel(channelId)) return false;
                engine?.onMessage(channelId, toRaw(message));
                return isHidden(message.content ?? "");
            }
            case "LOAD_MESSAGES_SUCCESS":
            case "LOCAL_MESSAGES_LOADED": {
                const { channelId, messages } = event;
                if (!Array.isArray(messages) || !getPrivateChannel(channelId)) return false;
                const hidden = messages.filter(({ content }) => isHidden(content ?? ""));
                if (!hidden.length) return false;
                event.messages = messages.filter(message => !hidden.includes(message));
                const cursor = engine?.getRecord(channelId)?.cursor;
                if (hidden.some(({ id }) => !cursor || BigInt(id) > BigInt(cursor))) {
                    loading.then(loaded => loaded?.sync(channelId)).catch(error => logger.error("Couldn't read the key exchange", error));
                }
                return false;
            }
            case "MESSAGE_START_EDIT": {
                const message = MessageStore.getMessage(event.channelId, event.messageId);
                const result = message && readMessage(message);
                if (result?.kind === "text") event.content = result.text;
                return false;
            }
        }
    } catch (error) {
        logger.error("Couldn't handle an event", error);
    }
    return false;
}
