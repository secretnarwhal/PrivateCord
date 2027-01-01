/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { fromBase64, toBase64 } from "../../../src/plugins/encryptDMs/protocol/bytes";
import { hide } from "../../../src/plugins/encryptDMs/protocol/carrier";
import { DmEvent, getSendKey } from "../../../src/plugins/encryptDMs/protocol/dm";
import { ACCOUNT, createEngine, Engine, Platform, RawMessage, SendKey, WRONG_TIME_MS } from "../../../src/plugins/encryptDMs/protocol/engine";
import { isHidden, MessageKey, parse } from "../../../src/plugins/encryptDMs/protocol/messages";
import { Message, onModule, showToast } from "../../shared/discord";
import { fromJson, toJson } from "./json";
import { callNative, callNativeSync } from "./native";

interface Options {
    /** The password that both sides of a chat could know */
    getPassword(channelId: string): string | undefined;
    getCover(): string;
    /** There is a new key, so encryption can be turned on again */
    onEstablished(channelId: string): void;
    /** Something changed */
    onChange(): void;
}

const SUPPRESS_NOTIFICATIONS = 1 << 12;
const HTTP_UTILS = "../discord_common/js/packages/http-utils/HTTPUtils.tsx";

let options: Options;
let engine: Engine | undefined;
let loading: Promise<Engine> | undefined;
let loadingId: string | undefined;
const listeners = new Set<() => void>();

const notify = () => {
    options.onChange();
    listeners.forEach(listener => listener());
};

const getStores = () => valenced.discord.flux.Stores;
const getUserId = (): string | undefined => getStores().UserStore.getCurrentUser()?.id;
const logError = (error: unknown) => console.error("EncryptDMs", error);

export const random = (length: number) => fromBase64(callNativeSync("random", length));

const toRaw = ({ id, author, content }: { id: string; author: { id: string; }; content?: string | null; }): RawMessage =>
    ({ id, senderId: author.id, text: content ?? "" });

const withHttp = <T>(send: (http: any) => Promise<T>) => new Promise<T>((resolve, reject) => {
    onModule(HTTP_UTILS, ({ HTTP }) => { send(HTTP).then(resolve, reject); });
});

const getMessages = (channelId: string, query: Record<string, string | number>): Promise<RawMessage[]> =>
    withHttp(http => http.get({ url: `/channels/${channelId}/messages`, query, retries: 2 })).then(({ body }: any) => body.map(toRaw));

const getPrivateChannel = (channelId: string) => {
    const channel = getStores().ChannelStore.getChannel(channelId);
    return channel?.isDM() || channel?.isGroupDM() ? channel : undefined;
};

const getUserName = (id: string): string => getStores().UserStore.getUser(id)?.username ?? id;

export const getNames = (ids: string[]) => ids.map(getUserName).join(", ");

export function getChatName(channelId: string): string {
    const channel = getPrivateChannel(channelId);
    return channel?.name || (channel ? getNames(channel.recipients) : channelId);
}

const NOTICES: Partial<Record<DmEvent | "failed", (name: string) => string>> = {
    warning: name => `${name}'s key changed. Nothing is sent there until you decide, with Secure chat in the tray or /secure`,
    asked: name => `${name} wants to start a secure chat. Answer with Secure chat in the tray or /secure`,
    established: name => `New messages with ${name} are encrypted`,
    failed: () => "A message of the key exchange couldn't be sent. EncryptDMs tries again later"
};

const createPlatform = (userId: string): Platform => ({
    random,
    now: Date.now,
    wait: ms => new Promise(resolve => { setTimeout(resolve, ms); }),
    save: (name, value) => callNative("save-keys", userId, name, toJson(value)),
    post: (channelId, text) => withHttp(http => http.post({
        url: `/channels/${channelId}/messages`,
        body: { content: text, flags: SUPPRESS_NOTIFICATIONS, tts: false },
        retries: 2
    })),
    fetch: (channelId, after, limit) => getMessages(channelId, after ? { after, limit } : { limit }),
    exists: (channelId, messageId) => getMessages(channelId, { around: messageId, limit: 1 }).then(messages => messages.some(({ id }) => id === messageId)),
    getChannel(channelId) {
        const channel = getPrivateChannel(channelId);
        return channel && { isGroup: channel.isGroupDM(), userIds: channel.recipients, lastMessageId: channel.lastMessageId ?? undefined };
    },
    getDm: partnerId => getStores().ChannelStore.getDMFromUserId(partnerId),
    mustAsk: (channelId, partnerId) => !getStores().RelationshipStore.isFriend(partnerId)
        && !getStores().MessageStore.getMessages(channelId)._array.some(({ author }: Message) => author.id === userId),
    getPasswordKey(channelId) {
        const password = options.getPassword(channelId);
        return password ? callNative("password-key", password).then(fromBase64) : Promise.resolve(undefined);
    },
    onEvent(channelId, event) {
        if (event === "established") options.onEstablished(channelId);
        const notice = NOTICES[event]?.(getChatName(channelId));
        if (notice) showToast(notice);
    },
    onError: logError
});

/** Rejects if the keys can't be loaded, so that nothing is sent without them by accident */
function load(): Promise<Engine> {
    const userId = getUserId();
    if (!userId) return Promise.reject(new Error("Nobody is logged in"));
    if (loading && loadingId === userId) return loading;

    unload();
    loadingId = userId;
    const current: Promise<Engine> = callNative("load-keys", userId).then((saved: Record<string, string>) => {
        const { [ACCOUNT]: account = {}, ...chats } = Object.fromEntries(Object.entries(saved).map(([name, text]) => [name, fromJson(text)]));
        const loaded = createEngine(createPlatform(userId), userId, account, chats);
        if (loading !== current) {
            loaded.stop();
            throw new Error("The account changed");
        }
        engine = loaded;
        engine.subscribe(notify);
        notify();
        return loaded;
    });
    loading = current;
    // It can be tried again
    current.catch(() => { if (loading === current) loading = undefined; });
    return current;
}

function unload() {
    engine?.stop();
    engine = undefined;
    loading = undefined;
    loadingId = undefined;
}

const sync = (channelId: string) => { load().then(loaded => loaded.sync(channelId)).catch(logError); };

/** Discord doesn't get to see the messages of exchanges, so they aren't in the chat. Returns whether to drop the event */
function interceptEvent(event: any): boolean {
    try {
        switch (event.type) {
            case "CONNECTION_OPEN":
                // Discord's stores have the chats only after this
                setTimeout(() => { load().then(loaded => loaded.onConnected()).catch(logError); }, 0);
                return false;
            case "LOGOUT":
                unload();
                return false;
            case "MESSAGE_CREATE": {
                const { channelId, message, optimistic } = event;
                if (optimistic || !message?.author || !getPrivateChannel(channelId)) return false;
                engine?.onMessage(channelId, toRaw(message));
                engine?.onShown(channelId, [toRaw(message)]);
                return isHidden(message.content ?? "");
            }
            case "MESSAGE_DELETE":
                engine?.onDeleted(event.channelId, event.id);
                return false;
            case "MESSAGE_DELETE_BULK":
                event.ids.forEach((id: string) => engine?.onDeleted(event.channelId, id));
                return false;
            case "LOAD_MESSAGES_SUCCESS":
            case "LOCAL_MESSAGES_LOADED": {
                const { channelId, messages } = event;
                if (!Array.isArray(messages) || !getPrivateChannel(channelId)) return false;
                // Later, because this changes what is shown
                const raw = messages.map(toRaw);
                load().then(loaded => loaded.onShown(channelId, raw)).catch(() => { });
                const hidden = messages.filter(({ content }) => isHidden(content ?? ""));
                if (!hidden.length) return false;
                event.messages = messages.filter(message => !hidden.includes(message));
                const cursor = engine?.getRecord(channelId)?.cursor;
                if (hidden.some(({ id }) => !cursor || BigInt(id) > BigInt(cursor))) sync(channelId);
            }
        }
    } catch (error) {
        logError(error);
    }
    return false;
}

export function startSecureChats(newOptions: Options) {
    options = newOptions;
    const { Dispatcher } = valenced.discord.common.flux;
    Dispatcher.addInterceptor(interceptEvent);
    // Otherwise CONNECTION_OPEN does it
    if (getStores().GatewayConnectionStore.isConnected()) load().then(loaded => loaded.onConnected()).catch(logError);

    return () => {
        Dispatcher._interceptors = Dispatcher._interceptors.filter((it: unknown) => it !== interceptEvent);
        unload();
        listeners.clear();
    };
}

export const getEngine = () => engine;

/** Rerenders when a chat changes */
export function useEngine() {
    const { useEffect, useReducer } = valenced.react.React;
    const [, update] = useReducer((count: number) => count + 1, 0);
    useEffect(() => {
        listeners.add(update);
        return () => { listeners.delete(update); };
    }, []);
    return engine;
}

export const isSecureChat = (channelId: string) => engine?.isSecure(channelId) ?? false;

/** Whether the user has to decide something before messages can be sent */
export function isBlocked(channelId: string) {
    const dm = engine?.getRecord(channelId)?.dm;
    return dm !== undefined && getSendKey(dm) === "blocked";
}

export const prepareSend = (channelId: string): Promise<SendKey> =>
    getPrivateChannel(channelId) || isSecureChat(channelId) ? load().then(loaded => loaded.prepareSend(channelId)) : Promise.resolve(undefined);

export const encryptForChat = (channelId: string, text: string, key: MessageKey, editedId?: string) =>
    hide(engine!.encrypt(channelId, text, key, editedId), options.getCover());

const getMessageTime = ({ editedTimestamp, timestamp }: Message) => Number(editedTimestamp ?? timestamp);

export const isWrongTime = (message: Message, time: number) => Math.abs(getMessageTime(message) - time) > WRONG_TIME_MS;

/** Whether others could have read this message, although the chat is encrypted */
export const isUnexpectedlyPlain = (message: Message) =>
    (message.type === 0 || message.type === 19) && !parse(message.content) && (engine?.isUnexpectedlyPlain(message.channel_id, getMessageTime(message)) ?? false);

export const readMessage = (message: Message) =>
    engine?.read(message.channel_id, toRaw(message), getMessageTime(message));

export const openChatFile = (message: Message, head: string) =>
    engine?.openFile(message.channel_id, message.author.id, fromBase64(head), getMessageTime(message));

export const toNativeKey = ({ key, aad }: { key: Uint8Array; aad: Uint8Array; }) => [toBase64(key), toBase64(aad)];
