/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Discord can remove invisible characters, and that can change at any time. So everything that is sent hidden is compared with
// what Discord made of it. If the message isn't in there anymore, it's replaced with the short base64 text at once, and the next one is hidden in another way

import { getTime, toBase64, toSnowflake } from "./bytes";
import { hide, isBare, isSingle, Method, METHODS, reveal } from "./carrier";
import { isEncryptedText } from "./messages";
import { DEFAULT_PHRASE, getNextPhrases, getPhraseProblem, PhraseSettings } from "./phrases";
import { shorten } from "./short";

/** From Discord's servers, or from an event */
export interface SentMessage {
    id: string;
    channel_id?: string;
    author?: { id: string; };
    content?: string | null;
    nonce?: string | number | null;
    mentions?: (string | { id: string; })[];
    referenced_message?: { author: { id: string; }; } | null;
}

/** Was sent, and nobody knows yet whether it can be read */
interface Pending {
    channelId: string;
    /** As base64 */
    text: string;
    content: string;
    method: string;
    sentAt: number;
    /** The last message before it */
    after: string;
    /** What Discord calls it until it has an id */
    nonce?: string;
    messageId?: string;
    /** Discord's client gave up on it. It can still have arrived */
    hasFailed?: boolean;
    /** Has to be replaced with the text */
    isBroken?: boolean;
    withPing?: boolean;
}

interface MethodState {
    /** The longest message that arrived */
    worked: number;
    /** The shortest one that didn't */
    failed?: number;
}

/** Has to be saved for each account. There are no keys or readable messages in it */
export interface DeliveryState {
    pending: Pending[];
    methods: Record<string, MethodState>;
    lastPhrase?: string;
}

export interface DeliveryPlatform {
    now(): number;
    wait(ms: number): Promise<unknown>;
    save(state: DeliveryState): Promise<unknown>;
    fetch(channelId: string, query: Record<string, string | number>): Promise<SentMessage[]>;
    /** Resolves with the changed message. This must not go through what encrypts messages */
    edit(channelId: string, messageId: string, body: object): Promise<SentMessage>;
    getLastMessageId(channelId: string): string | undefined;
    /** Whether the base64 text of an own message can be decrypted */
    canRead(channelId: string, text: string, messageId: string): boolean;
    getPhrases(): PhraseSettings;
    onChange(): void;
    onError(error: unknown): void;
}

interface Outgoing {
    channelId: string;
    /** As base64 */
    text: string;
    editedId?: string;
    /** The one that the message had before */
    phrase?: string;
}

/** Sending doesn't wait any longer for the disk. The message isn't hidden then */
const MAX_SAVE_MS = 1000;
const FIRST_CHECK_MS = 20_000;
const RETRY_MS = 5000;
const CONNECTED_MS = 3000;
const MAX_CHECK_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** How far the time of a message can be from when it was sent */
const MAX_DELAY_MS = 10 * 60_000;
/** If Discord doesn't say what happened to this many, its events may be different now */
const MAX_UNKNOWN = 3;
const UNKNOWN_MS = 60_000;
const PAGE = 100;
const MAX_PAGES = 10;
/** An encrypted message without a text */
const SHORTEST = toBase64(new Uint8Array(54));

const inOrder = <T>(items: T[], action: (item: T) => Promise<unknown>): Promise<unknown> =>
    items.reduce<Promise<unknown>>((done, item) => done.then(() => action(item)), Promise.resolve());

/** It was deleted, or the user isn't in the chat anymore */
const isGone = (error: any) => error?.status === 404 || error?.status === 403;

/** What people without the plugin see. Without Nitro, Discord replaces custom emojis with their names */
const getVisible = (content: string) => content
    .replace(/[\u200b-\u200f\u2060-\u206f\u2800]|[\ufe00-\ufe0f]|\udb40[\udc00-\uddef]?/g, "")
    .replace(/<a?(:\w+:)\d+>/g, "$1")
    .normalize("NFKC")
    .replace(/\s/g, "");

const isRemainderOf = (content: string, sent: string) => {
    const visible = getVisible(content);
    return visible !== "" && getVisible(sent).startsWith(visible);
};

/** Whether both have the same key, as far as Discord didn't shorten them. The first 19 bytes are the magic, type, epoch and key id */
const hasSameHead = (text: string, other: string) => other.startsWith(text.replace(/=+$/, "").slice(0, -1).slice(0, 24));

/** Whether some characters are missing, and nothing else is different. Something random that is much shorter could fit by chance */
const isThinned = (content: string, sent: string) => {
    let place = 0;
    for (let i = 0; i < sent.length; i++) if (sent[i] === content[place]) place++;
    return place === content.length && sent.length < content.length * 2;
};

const getNames = (method: Method, phrase: string) => isSingle(phrase) ? [method, `${method}-single`] : [method];

export function createDelivery(platform: DeliveryPlatform, userId: string, saved?: DeliveryState) {
    const state: DeliveryState = { pending: [], methods: {}, ...saved };
    const startedAt = platform.now();
    const repairs = new Map<string, Promise<unknown>>();
    let saving: Promise<unknown> = Promise.resolve();
    let isStopped = false;
    let checkId = 0;
    let delay = FIRST_CHECK_MS;

    const save = () => {
        const result = saving.then(() => platform.save(state));
        saving = result.catch(() => { });
        return result;
    };
    const saveLater = () => { save().catch(platform.onError); };

    const drop = (entry: Pending) => {
        state.pending = state.pending.filter(it => it !== entry);
        saveLater();
    };

    // Methods

    /** Long messages may be treated differently, so much shorter ones get another chance */
    const isUsable = (method: Method, phrase: string, length: number) => getNames(method, phrase).every(name => {
        const { worked, failed } = state.methods[name] ?? { worked: 0 };
        return failed === undefined || length <= worked || length * 4 <= failed;
    });

    const isWorking = (phrase: string) => METHODS.some(method => isUsable(method, phrase, hide(SHORTEST, phrase, method)!.length));

    const noteResult = ({ method, content: { length } }: Pending, hasWorked: boolean) => {
        const { worked, failed } = state.methods[method] ?? { worked: 0 };
        state.methods[method] = hasWorked
            ? { worked: Math.max(worked, length), ...failed !== undefined && failed > length && { failed } }
            : { worked: length > worked ? worked : 0, failed: Math.min(failed ?? length, length) };
        platform.onChange();
    };

    const dropUnsent = (entry: Pending) => {
        // Maybe Discord refuses such messages
        if (entry.hasFailed && !state.methods[entry.method]?.worked) noteResult(entry, false);
        drop(entry);
    };

    const choose = (text: string, phrases: string[]) => {
        for (const phrase of phrases) {
            for (const method of METHODS) {
                const content = hide(text, phrase, method);
                if (content && isUsable(method, phrase, content.length) && reveal(content) === text) return { content, phrase, method: getNames(method, phrase).pop()! };
            }
        }
    };

    // Comparing

    const schedule = (ms: number) => {
        const id = ++checkId;
        delay = ms;
        platform.wait(ms).then(() => isStopped || id !== checkId ? undefined : check(id)).catch(platform.onError);
    };

    /** Replaces a message with its base64 text. Everybody can read that, because the encrypted bytes are the same */
    const repair = (entry: Pending) => {
        const { channelId, messageId, text, withPing } = entry;
        const running = repairs.get(messageId!);
        if (running) return running;
        const short = shorten(text);
        const allowedMentions = withPing !== undefined && { allowed_mentions: { parse: [], replied_user: withPing } };
        const result = platform.edit(channelId, messageId!, { content: short, ...allowedMentions }).then(({ content }) => {
            if (content !== short) throw new Error("Discord changed an encrypted message");
            drop(entry);
        }).catch(error => {
            if (!isGone(error)) throw error;
            drop(entry);
        });
        const done = () => { repairs.delete(messageId!); };
        repairs.set(messageId!, result.then(done, done));
        return result;
    };

    const compare = (message: SentMessage, channelId: string, isFetched: boolean) => {
        const { id, author, content, nonce, mentions = [], referenced_message } = message;
        const entries = state.pending.filter(entry => entry.channelId === channelId && (entry.messageId === undefined || entry.messageId === id));
        if (!entries.length || typeof content !== "string" || author && author.id !== userId) return;

        const text = reveal(content);
        const arrived = entries.find(entry => entry.text === text);
        if (arrived) {
            if (isBare(content)) return dropUnsent(arrived);
            // The servers could still have something else than what they just said, so this is only believed once it was loaded again
            if (isFetched || content.length <= (state.methods[arrived.method]?.worked ?? 0)) {
                noteResult(arrived, true);
                return drop(arrived);
            }
            arrived.messageId = id;
            saveLater();
            return schedule(RETRY_MS);
        }
        const isSealed = isEncryptedText(content);
        // From another device, or from before it was edited
        if (isSealed && platform.canRead(channelId, text, id)) return;

        const isNew = (entry: Pending) => !entry.messageId && author !== undefined && BigInt(id) > BigInt(entry.after);
        const broken = entries.find(({ messageId }) => messageId)
            ?? entries.filter(entry => nonce && entry.nonce === String(nonce)).pop()
            ?? entries.find(entry => isNew(entry) && !(nonce && entry.nonce) && Math.abs(getTime(id) - entry.sentAt) < MAX_DELAY_MS
                && isRemainderOf(content, entry.content) && (!isSealed || hasSameHead(text, entry.text) || isThinned(content, entry.content)));
        if (!broken || broken.isBroken) return;

        broken.messageId = id;
        broken.isBroken = true;
        if (referenced_message) broken.withPing = mentions.some(it => (typeof it === "string" ? it : it.id) === referenced_message.author.id);
        noteResult(broken, false);
        saveLater();
        repair(broken).catch(error => {
            platform.onError(error);
            schedule(RETRY_MS);
        });
    };

    /** Everything in this chat that was sent after the message. Not each of them has an id yet */
    const checkNew = (channelId: string, after: string, page = 1): Promise<unknown> => platform.fetch(channelId, { after, limit: PAGE }).then(messages => {
        const sorted = [...messages].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
        sorted.forEach(message => compare(message, channelId, true));
        if (messages.length < PAGE || page >= MAX_PAGES) return;
        return checkNew(channelId, sorted[sorted.length - 1].id, page + 1);
    });

    const checkMessage = (channelId: string, messageId: string) => platform.fetch(channelId, { around: messageId, limit: 1 }).then(messages => {
        const message = messages.find(({ id }) => id === messageId);
        if (message) compare(message, channelId, true);
        else state.pending.filter(entry => entry.messageId === messageId).forEach(drop);
    });

    const checkChat = (channelId: string) => {
        const entries = state.pending.filter(entry => entry.channelId === channelId && !entry.isBroken);
        const ids = entries.flatMap(({ messageId }) => messageId ? [messageId] : []);
        const unsent = entries.filter(({ messageId }) => !messageId);
        const first = unsent.map(({ after }) => after).reduce((a, b) => BigInt(a) < BigInt(b) ? a : b, unsent[0]?.after);
        return inOrder(ids, id => checkMessage(channelId, id)).then(() => first ? checkNew(channelId, first) : undefined).then(() => true, error => {
            if (!isGone(error)) platform.onError(error);
            return isGone(error);
        }).then(isKnown => {
            // It was never sent. While Discord is open it can still be in its queue, or wait for a file
            const isOld = ({ sentAt }: Pending) => sentAt <= startedAt || platform.now() - sentAt > DAY_MS;
            if (!isKnown) return;
            entries.filter(entry => state.pending.includes(entry) && !entry.isBroken && (entry.hasFailed || isOld(entry))).forEach(dropUnsent);
        });
    };

    const check = (id: number) => {
        const broken = state.pending.filter(({ isBroken }) => isBroken);
        return inOrder(broken, entry => repair(entry).catch(platform.onError))
            .then(() => inOrder(Array.from(new Set(state.pending.map(({ channelId }) => channelId))), checkChat))
            .then(() => { if (id === checkId && state.pending.length) schedule(Math.min(delay * 2, MAX_CHECK_MS)); });
    };

    const isUnsure = () => state.pending.filter(({ sentAt }) => platform.now() - sentAt > UNKNOWN_MS).length >= MAX_UNKNOWN;

    return {
        /** Resolves with what to send instead of the base64 text, or with its short form if it can't be hidden. Never rejects */
        hide({ channelId, text, editedId, phrase }: Outgoing): Promise<string> {
            // Otherwise that could replace the edit
            return Promise.resolve(editedId && repairs.get(editedId)).then(() => {
                // What is sent again or edited doesn't count anymore. What failed has to be checked first, and until then nothing is hidden
                const isReplaced = (entry: Pending) => editedId ? entry.messageId === editedId : !entry.messageId && !entry.hasFailed && entry.text === text;
                state.pending.filter(isReplaced).forEach(drop);

                const phrases = platform.getPhrases();
                const isRefused = state.pending.some(entry => entry.channelId === channelId && entry.hasFailed);
                if (isStopped || !phrases.isOn || !isEncryptedText(text) || isRefused || isUnsure()) return shorten(text);
                const isKept = phrase !== undefined && !getPhraseProblem(phrase);
                const chosen = choose(text, [...isKept ? [phrase] : [], ...getNextPhrases(phrases, state.lastPhrase), DEFAULT_PHRASE]);
                if (!chosen) return shorten(text);

                const after = platform.getLastMessageId(channelId) ?? toSnowflake(platform.now() - MAX_DELAY_MS);
                const entry: Pending = { channelId, text, content: chosen.content, method: chosen.method, sentAt: platform.now(), after, messageId: editedId };
                state.pending.push(entry);
                if (chosen.phrase !== phrase) state.lastPhrase = chosen.phrase;
                // If Discord is closed right after this, the message is checked the next time
                const limit = platform.wait(MAX_SAVE_MS).then(() => { throw new Error("Saving took too long"); });
                return Promise.race([save(), limit]).then(() => {
                    schedule(FIRST_CHECK_MS);
                    return chosen.content;
                }, error => {
                    platform.onError(error);
                    state.pending = state.pending.filter(it => it !== entry);
                    return shorten(text);
                });
            });
        },

        /** Needs every event of Discord's dispatcher */
        onEvent(event: any) {
            if (isStopped || !state.pending.length) return;
            const { type, channelId, message } = event;
            // The answer to a sent message is also called optimistic, but it has its real id
            if (type === "MESSAGE_CREATE" && event.optimistic && (!message?.nonce || message.id === message.nonce)) {
                const entry = state.pending.filter(({ content, messageId }) => content === message?.content && !messageId).pop();
                if (!entry || !message.nonce) return;
                entry.nonce = String(message.nonce);
                saveLater();
            } else if ((type === "MESSAGE_CREATE" || type === "MESSAGE_UPDATE") && message?.id) {
                compare(message, channelId ?? message.channel_id, false);
            } else if (type === "MESSAGE_SEND_FAILED") {
                const entry = state.pending.find(({ nonce, messageId }) => !messageId && nonce !== undefined && nonce === event.messageId);
                if (!entry) return;
                entry.hasFailed = true;
                saveLater();
            } else if (type === "MESSAGE_DELETE" || type === "MESSAGE_DELETE_BULK") {
                const ids: string[] = event.ids ?? [event.id];
                state.pending.filter(({ messageId }) => messageId && ids.includes(messageId)).forEach(drop);
            }
        },

        /** Checks everything that is still unknown */
        onConnected() {
            if (state.pending.length) schedule(CONNECTED_MS);
        },

        /** Whether messages can be hidden in this phrase, as far as this is known */
        isWorking,

        /** Tries everything again */
        reset() {
            state.methods = {};
            saveLater();
            platform.onChange();
        },

        stop() { isStopped = true; }
    };
}

export type Delivery = ReturnType<typeof createDelivery>;
