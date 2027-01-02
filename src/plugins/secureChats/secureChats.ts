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
import { AuthenticationStore, ChannelStore, Constants, MessageStore, RelationshipStore, RestAPI, SelectedChannelStore, showToast, useEffect, useReducer } from "@webpack/common";

import { createDelivery, Delivery, DeliveryState } from "./protocol/delivery";
import { ACCOUNT, Account, ChatRecord, createEngine, Engine, EngineEvent, Platform, RawMessage, SendKey, WRONG_TIME_MS } from "./protocol/engine";
import { isHidden, MessageKey, parse } from "./protocol/messages";
import { defaultPhrases } from "./protocol/phrases";
import { toRaw } from "./protocol/raw";
import { createSetups } from "./protocol/setup";
import { describeAttention, needsAnswer } from "./protocol/texts";
import { settings } from "./settings";
import { disabledChats, getChannelLabel, getDisplayName } from "./store";

const logger = new Logger("SecureChats");
const SUPPRESS_NOTIFICATIONS = 1 << 12;

let engine: Engine | undefined;
let delivery: Delivery | undefined;
let loading: Promise<Engine> | undefined;
let loadingId: string | undefined;
let hasFailed = false;
let isStarted = false;
let unlockTab = () => { };
let openChat: (channelId: string) => void = () => { };
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

/** What the menu shows while encryption is set up in a chat */
export const setups = createSetups({
    getEngine: () => engine,
    now: Date.now,
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    onChange: notify
});

export const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

const getMessages = (channelId: string, query: Record<string, string | number>): Promise<RawMessage[]> =>
    RestAPI.get({ url: Constants.Endpoints.MESSAGES(channelId), query, retries: 2 }).then(({ body }) => body.map(toRaw));

export const getPrivateChannel = (channelId: string) => {
    const channel = ChannelStore.getChannel(channelId);
    return channel?.isDM() || channel?.isGroupDM() ? channel : undefined;
};

/** Others may have answered by then */
const WANTS_IN_DELAY_MS = 5000;

const NOTICES: Partial<Record<EngineEvent, (name: string) => { title: string; body: string; }>> = {
    warning: name => ({ title: `Key changed: ${name}`, body: "Nothing is sent in this chat until you decide. Click to see why" }),
    asked: name => ({ title: `${name} wants to start a secure chat`, body: "Click to answer" }),
    established: name => ({ title: `Secure chat with ${name}`, body: "New messages are encrypted. Click to compare codes" }),
    "group-secured": name => ({ title: `${name} is encrypted now`, body: "Only people who are let in can read new messages. Click to see who can" }),
    "let-in": name => ({ title: `You were let into ${name}`, body: "You can read and write encrypted messages there now" })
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
    fetch: (channelId, after, limit, before) => getMessages(channelId, { limit, ...after ? { after } : {}, ...before ? { before } : {} }),
    exists: (channelId, messageId) => getMessages(channelId, { around: messageId, limit: 1 }).then(messages => messages.some(({ id }) => id === messageId)),
    getChannel(channelId) {
        const channel = getPrivateChannel(channelId);
        return channel && { isGroup: channel.isGroupDM(), userIds: channel.recipients, lastMessageId: channel.lastMessageId ?? undefined };
    },
    getChannelIds: () => ChannelStore.getSortedPrivateChannels().map(({ id }) => id),
    isOff: channelId => disabledChats.get(channelId) !== undefined,
    getDm: partnerId => ChannelStore.getDMFromUserId(partnerId),
    mustAsk: (channelId, partnerId) => !RelationshipStore.isFriend(partnerId)
        && !MessageStore.getMessages(channelId)._array.some(({ author }) => author.id === userId),
    onEvent(channelId, event, memberId) {
        // It was turned off for the time without a key
        if (event === "established" || event === "secured") disabledChats.remove(channelId);
        if (event === "failed") return showToast({ text: "A message of the key exchange couldn't be sent. SecureChats tries again later.", variant: "critical" });
        if (event === "wants-in") return void setTimeout(() => notifyWantsIn(channelId, memberId!), WANTS_IN_DELAY_MS);
        if (event === "let-in") setups.onLetIn(channelId);
        const notice = NOTICES[event]?.(getChannelLabel(channelId));
        if (notice) showNotification({ ...notice, permanent: event === "warning" || event === "asked", onClick: () => openChat(channelId) });
    },
    onError: error => logger.error("Key exchange failed", error)
});

function notifyWantsIn(channelId: string, memberId: string) {
    const member = engine?.getGroupView(channelId).members.find(({ id }) => id === memberId);
    if (!member || !needsAnswer(member, "in") || disabledChats.get(channelId)) return;
    showNotification({
        title: `${getDisplayName(memberId)} wants to join ${getChannelLabel(channelId)}`,
        body: "Click to let them in or to ignore it",
        permanent: true,
        onClick: () => openChat(channelId)
    });
}

// This and the lock still have the name of the plugin that SecureChats was part of, because there are keys with it
const getStoreKey = (userId: string, name: string) => `encryptDMs_v2_${userId}_${name}`;

async function createFromStore(userId: string) {
    await disabledChats.ready;
    const prefix = getStoreKey(userId, "");
    const keys = (await DataStore.keys<string>()).filter(key => typeof key === "string" && key.startsWith(prefix));
    const values = await DataStore.getMany(keys);
    const { [ACCOUNT]: account = {}, ...chats } = Object.fromEntries(keys.map((key, i) => [key.slice(prefix.length), values[i]]));
    return createEngine(createPlatform(userId), userId, account as Account, chats as Record<string, ChatRecord>);
}

/** Without this, messages aren't hidden in phrases, but everything else works */
async function loadDelivery(userId: string) {
    const storeKey = `secureChats_sent_${userId}`;
    try {
        const saved = await DataStore.get<DeliveryState>(storeKey);
        return createDelivery({
            now: Date.now,
            wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
            save: state => DataStore.set(storeKey, state),
            fetch: (channelId, query) => RestAPI.get({ url: Constants.Endpoints.MESSAGES(channelId), query, retries: 2 }).then(({ body }) => body),
            edit: (channelId, messageId, body) => RestAPI.patch({ url: Constants.Endpoints.MESSAGE(channelId, messageId), body, retries: 2 }).then(response => response.body),
            getLastMessageId: channelId => ChannelStore.getChannel(channelId)?.lastMessageId ?? undefined,
            canRead: (channelId, text, messageId) => engine?.reopen(channelId, text, messageId) !== undefined,
            getPhrases: () => settings.plain.phrases ?? defaultPhrases,
            onChange: notify,
            onError: error => logger.error("Couldn't check a hidden message", error)
        }, userId, saved);
    } catch (error) {
        logger.error("Couldn't load what was sent", error);
    }
}

/** In the browser only one tab may change the keys. The one that was used last takes over */
const lockTab = (onLost: () => void) => new Promise<() => void>((resolve, reject) => {
    navigator.locks.request("EncryptDMs", { steal: true }, () => new Promise<void>(unlock => resolve(unlock))).catch(error => {
        reject(error);
        onLost();
    });
});

/** Rejects if the keys can't be loaded, so that nothing is sent without them by accident */
function load(): Promise<Engine> {
    const userId = AuthenticationStore.getId();
    if (!userId) return Promise.reject(new Error("Nobody is logged in"));
    if (loading && loadingId === userId) return loading;

    stopSecureChats();
    loadingId = userId;
    const locked = IS_WEB ? lockTab(() => { if (loading === current) stopSecureChats(); }) : Promise.resolve(() => { });
    const current: Promise<Engine> = locked.then(unlock => {
        if (loading === current) unlockTab = unlock;
        else unlock();
        return Promise.all([createFromStore(userId), loadDelivery(userId)]);
    }).then(([loaded, loadedDelivery]) => {
        if (loading !== current) {
            loaded.stop();
            throw new Error("The account changed");
        }
        engine = loaded;
        delivery = loadedDelivery;
        hasFailed = false;
        engine.subscribe(notify);
        notify();
        return loaded;
    });
    loading = current;
    // It can be tried again
    current.catch(() => {
        if (loading !== current) return;
        hasFailed = true;
        stopSecureChats();
    });
    return current;
}

export function startSecureChats(open: (channelId: string) => void) {
    openChat = open;
    isStarted = true;
    if (IS_WEB) window.addEventListener("focus", connectIfStopped);
    connectIfStopped();
}

/** If nobody is logged in yet, CONNECTION_OPEN does it */
const connectIfStopped = () => { if (!loading && AuthenticationStore.getId()) connect(); };

export const connect = () => {
    // The tab that is used has the keys. This one gets them once it is in front
    if (IS_WEB && document.hidden && !loading) return;
    load().then(loaded => {
        delivery?.onConnected();
        const connected = loaded.onConnected();
        prepareChat(SelectedChannelStore.getChannelId());
        return connected;
    }).catch(error => logger.error("Couldn't load the keys", error));
};

/** When the plugin is turned off */
export function endSecureChats() {
    isStarted = false;
    window.removeEventListener("focus", connectIfStopped);
    stopSecureChats();
}

export function stopSecureChats() {
    engine?.stop();
    delivery?.stop();
    setups.clear();
    unlockTab();
    unlockTab = () => { };
    engine = undefined;
    delivery = undefined;
    loading = undefined;
    loadingId = undefined;
    notify();
}

export const isRunning = () => isStarted;
export const getEngine = () => engine;
export const getDelivery = () => delivery;
export const hasLoadFailed = () => hasFailed;
/** Resolves once messages can be read */
export const waitForKeys = (): Promise<unknown> => load();

/** Also handles what comes while the keys are still loading */
const withEngine = (action: (loaded: Engine) => void) => {
    if (engine) action(engine);
    else loading?.then(action).catch(() => { });
};

/** Sending waits until the chat was read, so this is done before the user wrote something */
const prepareChat = (channelId: string | undefined) => {
    if (channelId && getPrivateChannel(channelId)) withEngine(loaded => { loaded.prepare(channelId).catch(error => logger.error("Couldn't read a chat", error)); });
};

/** Rerenders when a chat changes */
export function useEngine() {
    const [, update] = useReducer((count: number) => count + 1, 0);
    useEffect(() => {
        listeners.add(update);
        return () => { listeners.delete(update); };
    }, []);
    return engine;
}

/** What the user has to answer in this chat. It is shown on the button */
export function useAttention(channelId: string) {
    const loaded = useEngine();
    disabledChats.use();
    return loaded && channelId && !disabledChats.get(channelId) ? describeAttention(loaded.getAttention(channelId)) : undefined;
}

/** Whether this chat has a key or had one. Before the keys are loaded nobody knows, so this is true then */
export const mayBeSecure = (channelId: string) =>
    getPrivateChannel(channelId) !== undefined && (!engine || engine.isSecure(channelId));

export const isSecureChat = (channelId: string) => engine?.isSecure(channelId) ?? false;

/** Rejects if nothing may be sent now */
export const prepareSend = (channelId: string): Promise<SendKey> =>
    getPrivateChannel(channelId) || isSecureChat(channelId) ? load().then(loaded => loaded.prepareSend(channelId)) : Promise.resolve(undefined);

/** Whether the user wants messages in this chat to be encrypted here */
export const encryptsChat = (channelId: string) => isSecureChat(channelId) && !disabledChats.get(channelId);

export const encryptForChat = (channelId: string, text: string, key: MessageKey, editedId?: string) =>
    engine!.encrypt(channelId, text, key, editedId);

/** Whether others could have read this message, although the chat is encrypted */
export const isUnexpectedlyPlain = (message: Message) =>
    // Calls, pins and the like are also messages
    (message.type === 0 || message.type === 19) && !parse(message.content) && (engine?.isUnexpectedlyPlain(message.channel_id, getMessageTime(message)) ?? false);

const getMessageTime = ({ editedTimestamp, timestamp }: Message) => Number(editedTimestamp ?? timestamp);

export const readMessage = (message: Message) =>
    engine?.read(message.channel_id, toRaw(message), getMessageTime(message));

export const isWrongTime = (message: Message, time: number) => Math.abs(getMessageTime(message) - time) > WRONG_TIME_MS;

export const openChatFile = (message: Message, head: Uint8Array) =>
    engine?.openFile(message.channel_id, message.author.id, head, getMessageTime(message));

/** Discord doesn't get to see the messages of exchanges, so they aren't in the chat. Returns whether to drop the event */
export function interceptEvent(event: any): boolean {
    try {
        delivery?.onEvent(event);
        switch (event.type) {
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
            case "CHANNEL_SELECT":
                prepareChat(event.channelId);
                return false;
            case "MESSAGE_UPDATE": {
                const { message } = event;
                if (message?.author && message.content && getPrivateChannel(message.channel_id)) withEngine(loaded => loaded.onShown(message.channel_id, [toRaw(message)]));
                return false;
            }
            case "LOAD_MESSAGES_SUCCESS":
            case "LOCAL_MESSAGES_LOADED": {
                const { channelId, messages } = event;
                if (!Array.isArray(messages) || !getPrivateChannel(channelId)) return false;
                // Later, because this changes what is shown
                const raw = messages.map(toRaw);
                loading?.then(loaded => {
                    loaded.onShown(channelId, raw);
                    if (channelId === SelectedChannelStore.getChannelId()) prepareChat(channelId);
                }).catch(() => { });
                const hidden = messages.filter(({ content }) => isHidden(content ?? ""));
                if (!hidden.length) return false;
                event.messages = messages.filter(message => !hidden.includes(message));
                const cursor = engine?.getRecord(channelId)?.cursor;
                if (hidden.some(({ id }) => !cursor || BigInt(id) > BigInt(cursor))) {
                    loading?.then(loaded => loaded.sync(channelId)).catch(error => logger.error("Couldn't read the key exchange", error));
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
