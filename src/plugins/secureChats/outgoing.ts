/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { MessageObject } from "@api/MessageEvents";
import { copyToClipboard } from "@utils/clipboard";
import { insertTextIntoChatInputBox } from "@utils/discord";
import { DraftStore, DraftType, FluxDispatcher, MessageActions, MessageStore, SelectedChannelStore, showToast } from "@webpack/common";

import { reveal } from "./protocol/carrier";
import { isEncryptedText, MAX_TEXT_BYTES } from "./protocol/messages";
import { createSender } from "./protocol/parts";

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

/** The text box may only tell the draft store later */
const DRAFT_DELAY_MS = 1000;

const encoders = new Set<Encoder>();
/** Chats where everything has to be encrypted now */
const checks = new Set<(channelId: string) => boolean>();
const sendInOrder = createSender();
let unpatch: (() => void) | undefined;

async function encode(outgoing: Outgoing) {
    let encoded: Encoded = { content: outgoing.content };
    for (const encoder of Array.from(encoders)) {
        const { content, rest } = await encoder({ ...outgoing, content: encoded.content }) ?? encoded;
        encoded = { content, rest: encoded.rest ?? rest };
    }
    const isPlain = encoded.content === outgoing.content && outgoing.content && !isEncryptedText(outgoing.content);
    if (isPlain && outgoing.part === "encrypted") refuse("encryption was turned off before all of it was sent.");
    return encoded;
}

/** For what Discord took out of the text box already. Never over something that was typed since then */
async function giveBack(channelId: string, text: string, reason: string) {
    const getDraft = () => DraftStore.getDraft(channelId, DraftType.ChannelMessage);
    if (!getDraft()) {
        if (SelectedChannelStore.getChannelId() === channelId) insertTextIntoChatInputBox(text);
        else FluxDispatcher.dispatch({ type: "DRAFT_SAVE", channelId, draft: text, draftType: DraftType.ChannelMessage });
        await new Promise(resolve => setTimeout(resolve, DRAFT_DELAY_MS));
    }
    const isBack = getDraft()?.includes(text);
    if (!isBack) await copyToClipboard(text);
    showToast({ text: `${reason} ${isBack ? "The rest is back in the text box." : "The rest was copied, so you can paste it."}`, variant: "critical" });
}

/** GIFs, stickers, commands and other plugins don't go through the text box, but everything ends up in these functions */
function patchActions() {
    const { _sendMessage, editMessage } = MessageActions;

    MessageActions._sendMessage = async function (channelId: string, message: MessageObject, options: any, ...rest: unknown[]) {
        const hasStickerOrPoll = Boolean(options?.stickerIds?.length || options?.poll);
        const isScheduled = options?.scheduledTimestamp != null;
        const mustEncrypt = Array.from(checks).some(isEncrypting => isEncrypting(channelId));
        return sendInOrder<Encoded>(channelId, message.content, {
            prepare: async (text, isFirst) => {
                try {
                    return await encode({ channelId, content: text, hasStickerOrPoll: isFirst && hasStickerOrPoll, isScheduled, part: isFirst && !mustEncrypt ? "any" : "encrypted" });
                } catch (error) {
                    // Others were refused before they left the text box
                    const wasLong = !isFirst || new TextEncoder().encode(text).length > MAX_TEXT_BYTES;
                    if (wasLong) await giveBack(channelId, text, `Message not sent: ${error instanceof NotSentError ? error.message : "something went wrong."}`);
                    throw error;
                }
            },
            post: ({ content }, isFirst, isLast) => _sendMessage.call(this, channelId, { ...message, content }, {
                ...options,
                // A reply, stickers and the like belong to the first part, and files to the last one
                ...!isFirst && { messageReference: undefined, stickerIds: undefined, poll: undefined, nonce: undefined },
                ...!isLast && { attachmentsToUpload: undefined }
            }, ...rest),
            giveBack: async ({ prepared, text, rest, isUnanswered }) => {
                // Discord keeps messages that failed in the chat, where they can be sent again
                const hasFailed = MessageStore.getMessages(channelId)?._array.some(it => it.state === "SEND_FAILED" && reveal(it.content) === reveal(prepared.content));
                if (isUnanswered) await giveBack(channelId, rest, "Message not sent completely: Discord didn't answer, so check what arrived.");
                else if (hasFailed) await giveBack(channelId, rest, "Message not sent completely: send the part that failed again first.");
                else await giveBack(channelId, text, "Message not sent completely: Discord refused a part of it.");
                throw new NotSentError("A part of the message wasn't sent");
            }
        });
    };
    MessageActions.editMessage = async function (channelId: string, messageId: string, message: MessageObject, ...rest: unknown[]) {
        const content = message.content && (await encode({ channelId, content: message.content, editedId: messageId, hasStickerOrPoll: false })).content;
        return editMessage.call(this, channelId, messageId, { ...message, content }, ...rest);
    };
    return () => Object.assign(MessageActions, { _sendMessage, editMessage });
}

/** Shared by all plugins that encrypt, so that stopping one of them can't remove the other one's patch */
export function addEncoder(encoder: Encoder, isEncrypting?: (channelId: string) => boolean) {
    unpatch ??= patchActions();
    encoders.add(encoder);
    if (isEncrypting) checks.add(isEncrypting);
    return () => {
        encoders.delete(encoder);
        if (isEncrypting) checks.delete(isEncrypting);
        if (encoders.size) return;
        unpatch?.();
        unpatch = undefined;
    };
}
