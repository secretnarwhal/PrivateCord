/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { fromBase64, toBase64 } from "../../../src/plugins/secureChats/protocol/bytes";
import { createDelivery, Delivery, DeliveryState } from "../../../src/plugins/secureChats/protocol/delivery";
import type { Opened } from "../../../src/plugins/secureChats/protocol/details";
import { ACCOUNT, createEngine, Engine, EngineEvent, Platform, RawMessage, SendKey, WRONG_TIME_MS } from "../../../src/plugins/secureChats/protocol/engine";
import { isHidden, MessageKey, parse, startFile } from "../../../src/plugins/secureChats/protocol/messages";
import { PhraseSettings } from "../../../src/plugins/secureChats/protocol/phrases";
import { toRaw } from "../../../src/plugins/secureChats/protocol/raw";
import { createSetups } from "../../../src/plugins/secureChats/protocol/setup";
import { describeAttention, needsAnswer } from "../../../src/plugins/secureChats/protocol/texts";
import { Message, onModule, showToast } from "../../shared/discord";
import type { DecryptedFile, Once } from "../../shared/encryptedMedia";
import { fromJson, toJson } from "./json";
import { callNative, callNativeSync } from "./native";

interface Options {
    /** Resolves once isOff knows the settings */
    ready(): Promise<unknown>;
    /** Whether the user turned encryption off in this chat */
    isOff(channelId: string): boolean;
    /** There is a key now, so encryption has to be on again */
    onSecured(channelId: string): void;
    /** Something changed */
    onChange(): void;
    getPhrases(): PhraseSettings;
    /** What the delivery needs the next time */
    loadSent(userId: string): string | undefined;
    saveSent(userId: string, text: string): Promise<unknown>;
}

const SUPPRESS_NOTIFICATIONS = 1 << 12;
const HTTP_TIMEOUT_MS = 60_000;
/** Others may have answered by then */
const WANTS_IN_DELAY_MS = 5000;
const HTTP_UTILS = "../discord_common/js/packages/http-utils/HTTPUtils.tsx";

let options: Options;
let engine: Engine | undefined;
let delivery: Delivery | undefined;
/** Messages are only hidden if they can be compared with what Discord made of them, and replaced */
let isWatching = false;
let canReplace = false;
let loading: Promise<Engine> | undefined;
let loadingId: string | undefined;
let hasFailed = false;
const listeners = new Set<() => void>();

const notify = () => {
    options.onChange();
    listeners.forEach(listener => listener());
};

/** What the menu shows while encryption is set up in a chat */
export const setups = createSetups({
    getEngine: () => engine,
    now: Date.now,
    wait: ms => new Promise(resolve => { setTimeout(resolve, ms); }),
    onChange: () => listeners.forEach(listener => listener())
});

const getStores = () => valenced.discord.flux.Stores;
const getUserId = (): string | undefined => getStores().UserStore.getCurrentUser()?.id;
const logError = (error: unknown) => console.error("SecureChats", error);

export const random = (length: number) => fromBase64(callNativeSync("random", length));

const withHttp = <T>(send: (http: any) => Promise<T>) => new Promise<T>((resolve, reject) => {
    // Otherwise messages would wait forever if Discord moved this module
    setTimeout(() => reject(new Error("Discord didn't answer")), HTTP_TIMEOUT_MS);
    onModule(HTTP_UTILS, ({ HTTP }) => { send(HTTP).then(resolve, reject); });
});

const fetchMessages = (channelId: string, query: Record<string, string | number>): Promise<any[]> =>
    withHttp(http => http.get({ url: `/channels/${channelId}/messages`, query, retries: 2 })).then(({ body }: any) => body);

const getMessages = (channelId: string, query: Record<string, string | number>): Promise<RawMessage[]> =>
    fetchMessages(channelId, query).then(messages => messages.map(toRaw));

const getPrivateChannel = (channelId: string) => {
    const channel = getStores().ChannelStore.getChannel(channelId);
    return channel?.isDM() || channel?.isGroupDM() ? channel : undefined;
};

export const getUser = (id: string) => getStores().UserStore.getUser(id);

/** The name that Discord shows for somebody in DMs and groups */
export function getDisplayName(id: string): string {
    const user = getUser(id);
    return getStores().RelationshipStore.getNickname?.(id) || user?.globalName || user?.username || "Somebody";
}

export function getChatName(channelId: string): string {
    const channel = getPrivateChannel(channelId);
    if (!channel) return channelId;
    if (channel.isDM()) return getUser(channel.recipients[0])?.username ?? channel.recipients[0];
    return channel.name || channel.recipients.map(getDisplayName).join(", ");
}

const NOTICES: Partial<Record<EngineEvent, (name: string) => string>> = {
    warning: name => `${name}'s key changed. Nothing is sent there until you decide, with Secure chat in the tray or /secure`,
    asked: name => `${name} wants to start a secure chat. Answer with Secure chat in the tray or /secure`,
    established: name => `New messages with ${name} are encrypted`,
    "group-secured": name => `${name} is encrypted now. Secure chat in the tray shows who can read new messages`,
    "let-in": name => `You were let into ${name}. You can read and write encrypted messages there now`,
    failed: () => "A message of the key exchange couldn't be sent. SecureChats tries again later"
};

const createPlatform = (userId: string, saves = { last: Promise.resolve() as Promise<unknown> }): Platform => ({
    random,
    now: Date.now,
    wait: ms => new Promise(resolve => { setTimeout(resolve, ms); }),
    save(name, value) {
        // Native functions can run at the same time, but an older state must not replace a newer one
        const json = toJson(value);
        const result = saves.last.then(() => callNative("save-keys", userId, name, json));
        saves.last = result.catch(() => { });
        return result;
    },
    post: (channelId, text) => withHttp(http => http.post({
        url: `/channels/${channelId}/messages`,
        body: { content: text, flags: SUPPRESS_NOTIFICATIONS, tts: false },
        retries: 2
    })),
    fetch: (channelId, after, limit, before) => getMessages(channelId, { limit, ...after ? { after } : {}, ...before ? { before } : {} }),
    exists: (channelId, messageId) => getMessages(channelId, { around: messageId, limit: 1 }).then(messages => messages.some(({ id }) => id === messageId)),
    getChannel(channelId) {
        const channel = getPrivateChannel(channelId);
        return channel && { isGroup: channel.isGroupDM(), userIds: channel.recipients, lastMessageId: channel.lastMessageId ?? undefined };
    },
    getChannelIds: () => (getStores().ChannelStore.getSortedPrivateChannels?.() ?? []).map(({ id }: { id: string; }) => id),
    isOff: channelId => options.isOff(channelId),
    getDm: partnerId => getStores().ChannelStore.getDMFromUserId(partnerId),
    mustAsk: (channelId, partnerId) => !getStores().RelationshipStore.isFriend(partnerId)
        && !getStores().MessageStore.getMessages(channelId)._array.some(({ author }: Message) => author.id === userId),
    onEvent(channelId, event, memberId) {
        if (event === "established" || event === "secured") options.onSecured(channelId);
        if (event === "wants-in") {
            setTimeout(() => showWantsIn(channelId, memberId!), WANTS_IN_DELAY_MS);
            return;
        }
        if (event === "let-in") setups.onLetIn(channelId);
        const notice = NOTICES[event]?.(getChatName(channelId));
        if (notice) showToast(notice);
    },
    onError: logError
});

function startDelivery(userId: string) {
    let saved: DeliveryState | undefined;
    try {
        const text = options.loadSent(userId);
        saved = text ? JSON.parse(text) : undefined;
    } catch (error) {
        logError(error);
    }
    return createDelivery({
        now: Date.now,
        wait: ms => new Promise(resolve => { setTimeout(resolve, ms); }),
        save: state => options.saveSent(userId, JSON.stringify(state)),
        fetch: fetchMessages,
        edit: (channelId, messageId, body) => withHttp(http => http.patch({ url: `/channels/${channelId}/messages/${messageId}`, body, retries: 2 })).then(({ body: message }: any) => message),
        getLastMessageId: channelId => getPrivateChannel(channelId)?.lastMessageId ?? undefined,
        canRead: (channelId, text, messageId) => engine?.reopen(channelId, text, messageId) !== undefined,
        getPhrases: options.getPhrases,
        onChange: notify,
        onError: logError
    }, userId, saved);
}

function showWantsIn(channelId: string, memberId: string) {
    const member = engine?.getGroupView(channelId).members.find(({ id }) => id === memberId);
    if (!member || !needsAnswer(member, "in") || options.isOff(channelId)) return;
    showToast(`${getDisplayName(memberId)} wants to join ${getChatName(channelId)}. Answer with Secure chat in the tray or /secure`);
}

/** Rejects if the keys can't be loaded, so that nothing is sent without them by accident */
function load(): Promise<Engine> {
    const userId = getUserId();
    if (!userId) return Promise.reject(new Error("Nobody is logged in"));
    if (loading && loadingId === userId) return loading;

    unload();
    loadingId = userId;
    const current: Promise<Engine> = options.ready().then(() => callNative("load-keys", userId)).then((saved: Record<string, string>) => {
        const { [ACCOUNT]: account = {}, ...chats } = Object.fromEntries(Object.entries(saved).map(([name, text]) => [name, fromJson(text)]));
        const loaded = createEngine(createPlatform(userId), userId, account, chats);
        if (loading !== current) {
            loaded.stop();
            throw new Error("The account changed");
        }
        engine = loaded;
        delivery = startDelivery(userId);
        hasFailed = false;
        engine.subscribe(notify);
        notify();
        return loaded;
    });
    loading = current;
    // It can be tried again
    current.catch(() => {
        if (loading !== current) return;
        loading = undefined;
        hasFailed = true;
        notify();
    });
    return current;
}

function unload() {
    engine?.stop();
    delivery?.stop();
    setups.clear();
    engine = undefined;
    delivery = undefined;
    loading = undefined;
    loadingId = undefined;
}

/** Also handles what comes while the keys are still loading */
const withEngine = (action: (loaded: Engine) => void) => {
    if (engine) action(engine);
    else loading?.then(action).catch(() => { });
};

const getOpenChat = (): string | undefined => getStores().SelectedChannelStore?.getChannelId();

/** Sending waits until the chat was read, so this is done before the user wrote something */
const prepareChat = (channelId: string | undefined) => {
    if (channelId && getPrivateChannel(channelId)) withEngine(loaded => { loaded.prepare(channelId).catch(logError); });
};

const connect = () => {
    load().then(loaded => {
        delivery?.onConnected();
        const connected = loaded.onConnected();
        prepareChat(getOpenChat());
        return connected;
    }).catch(logError);
};

const sync = (channelId: string) => { load().then(loaded => loaded.sync(channelId)).catch(logError); };

/** Discord doesn't get to see the messages of exchanges, so they aren't in the chat. Returns whether to drop the event */
function interceptEvent(event: any): boolean {
    try {
        delivery?.onEvent(event);
        switch (event.type) {
            case "CONNECTION_OPEN":
                // Discord's stores have the chats only after this
                setTimeout(connect, 0);
                return false;
            case "LOGOUT":
                unload();
                return false;
            case "CHANNEL_SELECT":
                prepareChat(event.channelId);
                return false;
            case "MESSAGE_CREATE": {
                const { channelId, message, optimistic } = event;
                if (optimistic || !message?.author || !getPrivateChannel(channelId)) return false;
                const raw = toRaw(message);
                withEngine(loaded => {
                    loaded.onMessage(channelId, raw);
                    loaded.onShown(channelId, [raw]);
                });
                return isHidden(message.content ?? "");
            }
            case "MESSAGE_UPDATE": {
                const { message } = event;
                if (message?.author && message.content && getPrivateChannel(message.channel_id)) withEngine(loaded => loaded.onShown(message.channel_id, [toRaw(message)]));
                return false;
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
                load().then(loaded => {
                    loaded.onShown(channelId, raw);
                    if (channelId === getOpenChat()) prepareChat(channelId);
                }).catch(() => { });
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
    // Sending checks the keys by itself, so that has to go on working if Discord changed something here
    try {
        Dispatcher.addInterceptor(interceptEvent);
        isWatching = true;
        // Otherwise CONNECTION_OPEN does it
        if (getStores().GatewayConnectionStore.isConnected()) connect();
    } catch (error) {
        logError(error);
    }

    const stopWaiting = onModule(HTTP_UTILS, ({ HTTP }) => { canReplace = typeof HTTP.patch === "function"; });

    return () => {
        stopWaiting();
        isWatching = false;
        Dispatcher._interceptors = Dispatcher._interceptors.filter((it: unknown) => it !== interceptEvent);
        unload();
        listeners.clear();
    };
}

export const getEngine = () => engine;
export const getDelivery = () => isWatching && canReplace ? delivery : undefined;
export const hasLoadFailed = () => hasFailed;
/** Resolves once messages can be read */
export const waitForKeys = (): Promise<unknown> => load();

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

/** What the user has to answer in this chat */
export function useAttention(channelId: string) {
    const loaded = useEngine();
    return loaded && !options.isOff(channelId) ? describeAttention(loaded.getAttention(channelId)) : undefined;
}

export const isSecureChat = (channelId: string) => engine?.isSecure(channelId) ?? false;

/** Why messages can't be sent, as far as this is known without waiting */
export const getProblem = (channelId: string) => engine?.getProblem(channelId);

/** Whether sending has to wait for prepareSend */
export const mayBeSecure = (channelId: string) => getPrivateChannel(channelId) !== undefined || isSecureChat(channelId);

export const prepareSend = (channelId: string): Promise<SendKey> =>
    mayBeSecure(channelId) ? load().then(loaded => loaded.prepareSend(channelId)) : Promise.resolve(undefined);

export const encryptForChat = (channelId: string, text: string, key: MessageKey, editedId?: string) =>
    engine!.encrypt(channelId, text, key, editedId);

const getMessageTime = ({ editedTimestamp, timestamp }: Message) => Number(editedTimestamp ?? timestamp);

const isWrongTime = (message: Message, time: number) => Math.abs(getMessageTime(message) - time) > WRONG_TIME_MS;

/** Whether others could have read this message, although the chat is encrypted */
export const isUnexpectedlyPlain = (message: Message) =>
    (message.type === 0 || message.type === 19) && !parse(message.content) && (engine?.isUnexpectedlyPlain(message.channel_id, getMessageTime(message)) ?? false);

export const readMessage = (message: Message) =>
    engine?.read(message.channel_id, toRaw(message), getMessageTime(message));

export type FileKey = ReturnType<typeof startFile>;

const toNativeKey = ({ key, aad }: { key: Uint8Array; aad: Uint8Array; }) => [toBase64(key), toBase64(aad)];

export function encryptChatFile(uri: string, meta: string, fileKey: FileKey) {
    const [key, aad] = toNativeKey(fileKey);
    return callNative("encrypt-file", uri, meta, key, toBase64(fileKey.head), aad);
}

/** Also true while it isn't known yet, because the keys are still loading */
export const canHaveSecureFiles = (channelId: string) => isSecureChat(channelId) || !engine && !!loading && !!getPrivateChannel(channelId);

/** Resolves with null if it isn't from a secure chat, and with nothing if the key is missing */
export function decryptChatFile(message: Message, { id, getUrl }: { id: string; getUrl(): Promise<string>; }, once: Once): Promise<{ file: DecryptedFile; details: Opened; } | null | undefined> {
    return load().then(() => isSecureChat(message.channel_id) ? once(id, () => getUrl().then(url => callNative("load-file", url))) : null).then(sealed => {
        if (!sealed) return sealed;
        // Only the head says which key it needs
        const key = engine?.openFile(message.channel_id, message.author.id, fromBase64(sealed.head), getMessageTime(message));
        if (!key || key === "missing") return;
        return once(sealed.sealedName, () => callNative("decrypt-file", sealed.sealedName, ...toNativeKey(key))).then(opened =>
            opened && { file: opened.file, details: { epoch: key.epoch, keyId: key.keyId, isOutdated: key.isOutdated, sharedBy: key.sharedBy, time: opened.time, isWrongTime: isWrongTime(message, opened.time) } }
        );
    });
}
