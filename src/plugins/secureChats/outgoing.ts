/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { MessageObject } from "@api/MessageEvents";
import { updateMessage } from "@api/MessageUpdater";
import { Logger } from "@utils/Logger";
import { CloudUpload } from "@vencord/discord-types";
import { FluxDispatcher, MessageActions, MessageStore, showToast, StickersStore, UserStore } from "@webpack/common";

import { reveal } from "./protocol/carrier";
import { isEncryptedText, MAX_TEXT_BYTES } from "./protocol/messages";
import { createSender } from "./protocol/parts";
import { splitText } from "./protocol/split";
import { getLocalMessageEvent, getWaitingLabel, PLACEHOLDER, showWaiting, WaitingMessage } from "./protocol/waiting";
import { keepUnsent } from "./unsent";

export interface Outgoing {
    channelId: string;
    content: string;
    /** The message that is edited */
    editedId?: string;
    hasStickerOrPoll: boolean;
    /** For texts that can be sent in parts. "encrypted" refuses to send it in another way, also if encryption was turned off while it had to wait */
    part?: "any" | "encrypted";
    /** Discord sends it later, maybe while this isn't running */
    isScheduled?: boolean;
}

export interface Encoded {
    content: string;
    /** What didn't fit */
    rest?: string;
}

/** The user already knows why */
export class NotSentError extends Error { }

export const refuse = (text: string): never => {
    showToast({ text: `Message not sent: ${text}`, variant: "critical" });
    throw new NotSentError(text);
};

/** Returns what to send instead, or undefined to leave it as it is. Nothing is sent if it rejects */
type Encoder = (outgoing: Outgoing) => Promise<Encoded | undefined>;

/** For plugins that can have to wait until they can encrypt */
interface Chats {
    /** Everything in this chat has to be encrypted now */
    isEncrypting(channelId: string): boolean;
    /** The same, or that isn't known yet. Messages are shown in the chat while they wait for that */
    mayEncrypt(channelId: string): boolean;
    /** Whether the user turned encryption off */
    isOff(channelId: string): boolean;
    /** The text of a message that was encrypted already */
    open(channelId: string, content: string): string | undefined;
}

const logger = new Logger("SecureChats");
const TURNED_OFF = "encryption was turned off before this was encrypted.";

const encoders = new Set<Encoder>();
/** With a promise that resolves when the plugin is stopped */
const encryptedChats = new Map<Chats, Promise<undefined>>();
/** What is shown while it waits, by id */
export const waitingMessages = new Map<string, WaitingMessage>();
/** Texts that were taken out of what Discord sends, by what is there instead */
const heldTexts = new Map<string, string>();
const MAX_HELD_TEXTS = 50;
let heldCount = 0;
const sendInOrder = createSender();
let unpatch: (() => void) | undefined;

async function encode(outgoing: Outgoing) {
    let encoded: Encoded = { content: outgoing.content };
    for (const encoder of Array.from(encoders)) {
        const { content, rest } = await encoder({ ...outgoing, content: encoded.content }) ?? encoded;
        encoded = { content, rest: encoded.rest ?? rest };
    }
    const isPlain = encoded.content === outgoing.content && outgoing.content && !isEncryptedText(outgoing.content);
    if (isPlain && outgoing.part === "encrypted") refuse(TURNED_OFF);
    return encoded;
}

/** Discord only gets a placeholder, so the text can't be sent unencrypted, whatever happens until it is encrypted */
export function holdText(text: string) {
    const placeholder = `${PLACEHOLDER}${Date.now()}${heldCount++}`;
    heldTexts.set(placeholder, text);
    // Others can still stop a message after that, and then it stays in the text box
    if (heldTexts.size > MAX_HELD_TEXTS) heldTexts.delete(heldTexts.keys().next().value!);
    return placeholder;
}

export const isHeld = (content: string) => heldTexts.has(content);

/** Returns nothing if Discord wouldn't show it in the chat either */
function showInChat(channelId: string, content: string, options: any, isEncrypting: boolean, chats: Chats) {
    if (options?.poll || options?.scheduledTimestamp != null) return;
    const uploads: CloudUpload[] = options?.attachmentsToUpload ?? [];
    // Discord sends failed messages again as they are
    const text = chats.open(channelId, content) ?? (isEncryptedText(content) ? "" : content);
    const parts = text && isEncrypting ? splitText(text, MAX_TEXT_BYTES) : [text || uploads.map(({ filename }) => filename).join(", ")];
    if (!parts[0]) return;
    return showWaiting(waitingMessages, {
        add: (_, id, placeholder, isFirst) => FluxDispatcher.dispatch(getLocalMessageEvent({
            channelId,
            id,
            content: placeholder,
            user: UserStore.getCurrentUser(),
            messageReference: isFirst ? options?.messageReference : undefined,
            stickers: isFirst ? options?.stickerIds?.map((stickerId: string) => StickersStore.getStickerById(stickerId)).filter(Boolean) : undefined
        })),
        change: (_, id, newContent) => updateMessage(channelId, id, { content: newContent }),
        remove: (_, id) => FluxDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId, id, local: true, mlDeleted: true }),
        onError: error => logger.error("Couldn't show a message that is being encrypted", error)
    }, { channelId, parts, id: options?.nonce, label: getWaitingLabel(isEncrypting, uploads.length) });
}

/** For what Discord took out of the text box already */
async function giveBack(channelId: string, text: string, uploads: CloudUpload[], reason?: string) {
    const where = await keepUnsent(channelId, text, uploads);
    if (reason || where) showToast({ text: [reason, where].filter(Boolean).join(" "), variant: "critical" });
}

/** GIFs, stickers, commands and other plugins don't go through the text box, but everything ends up in these functions */
function patchActions() {
    const { _sendMessage, editMessage } = MessageActions;

    MessageActions._sendMessage = async function (channelId: string, message: MessageObject, options: any, ...rest: unknown[]) {
        const content = heldTexts.get(message.content) ?? message.content;
        heldTexts.delete(message.content);
        const uploads: CloudUpload[] = options?.attachmentsToUpload ?? [];
        const hasStickerOrPoll = Boolean(options?.stickerIds?.length || options?.poll);
        const isScheduled = options?.scheduledTimestamp != null;
        const [chats, stopped] = Array.from(encryptedChats).find(([{ mayEncrypt }]) => mayEncrypt(channelId)) ?? [];
        const mustEncrypt = chats?.isEncrypting(channelId) ?? false;
        const neededEncoders = Array.from(encoders);
        const waiting = chats && showInChat(channelId, content, options, mustEncrypt, chats);

        const encodePart = async (text: string, isFirst: boolean) => {
            const encoded = await Promise.race([
                encode({ channelId, content: text, hasStickerOrPoll: isFirst && hasStickerOrPoll, isScheduled, part: isFirst && !mustEncrypt ? "any" : "encrypted" }),
                ...stopped ? [stopped] : []
            ]);
            const isOff = chats?.isOff(channelId) || neededEncoders.some(it => !encoders.has(it));
            return !encoded || isFirst && isOff ? refuse(TURNED_OFF) : encoded;
        };
        return sendInOrder<Encoded>(channelId, content, {
            prepare: async (text, isFirst) => {
                try {
                    return await encodePart(text, isFirst);
                } catch (error) {
                    waiting?.stop();
                    // Others were refused before they left the text box
                    const wasLong = !isFirst || new TextEncoder().encode(text).length > MAX_TEXT_BYTES;
                    if (chats || wasLong) await giveBack(channelId, chats?.open(channelId, text) ?? text, uploads, error instanceof NotSentError ? undefined : "Message not sent: something went wrong.");
                    throw error;
                }
            },
            post({ content, rest: textLeft }, isFirst, isLast) {
                // Discord keeps the message that is there already, so if it fails, only the encrypted text can be sent again
                const id = waiting?.handOver(content, textLeft === undefined ? [] : splitText(textLeft, MAX_TEXT_BYTES));
                return _sendMessage.call(this, channelId, { ...message, content }, {
                    ...options,
                    // A reply, stickers and the like belong to the first part, and files to the last one
                    ...!isFirst && { messageReference: undefined, stickerIds: undefined, poll: undefined, nonce: undefined },
                    ...!isLast && { attachmentsToUpload: undefined },
                    ...id && { nonce: id }
                }, ...rest);
            },
            giveBack: async ({ prepared, text, rest, isUnanswered }) => {
                waiting?.stop();
                // Discord keeps messages that failed in the chat, where they can be sent again
                const hasFailed = MessageStore.getMessages(channelId)?._array.some(it => it.state === "SEND_FAILED" && reveal(it.content) === reveal(prepared.content));
                if (isUnanswered) await giveBack(channelId, rest, uploads, "Message not sent completely: Discord didn't answer, so check what arrived.");
                else if (hasFailed) await giveBack(channelId, rest, uploads, "Message not sent completely: send the part that failed again first.");
                else await giveBack(channelId, text, uploads, "Message not sent completely: Discord refused a part of it.");
                throw new NotSentError("A part of the message wasn't sent");
            }
        });
    };
    MessageActions.editMessage = async function (channelId: string, messageId: string, message: MessageObject, ...rest: unknown[]) {
        if (waitingMessages.has(messageId)) refuse("it can be edited after it was sent.");
        const content = message.content && (await encode({ channelId, content: message.content, editedId: messageId, hasStickerOrPoll: false })).content;
        return editMessage.call(this, channelId, messageId, { ...message, content }, ...rest);
    };
    return () => Object.assign(MessageActions, { _sendMessage, editMessage });
}

/** Shared by all plugins that encrypt, so that stopping one of them can't remove the other one's patch */
export function addEncoder(encoder: Encoder, chats?: Chats) {
    unpatch ??= patchActions();
    encoders.add(encoder);
    let stop: (() => void) | undefined;
    if (chats) encryptedChats.set(chats, new Promise(resolve => { stop = () => resolve(undefined); }));
    return () => {
        encoders.delete(encoder);
        if (chats) encryptedChats.delete(chats);
        stop?.();
        if (encoders.size) return;
        unpatch?.();
        unpatch = undefined;
    };
}
