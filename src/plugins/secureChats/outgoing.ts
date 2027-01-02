/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { MessageObject } from "@api/MessageEvents";
import { MessageActions, showToast } from "@webpack/common";

export interface Outgoing {
    channelId: string;
    content: string;
    /** The message that is edited */
    editedId?: string;
    hasStickerOrPoll: boolean;
    /** Discord sends it later, maybe while this isn't running */
    isScheduled?: boolean;
}

/** The user already knows why */
export class NotSentError extends Error { }

export const refuse = (text: string): never => {
    showToast({ text: `Message not sent: ${text}`, variant: "critical" });
    throw new NotSentError(text);
};

/** Returns what to send instead, or undefined to leave it as it is. Nothing is sent if it rejects */
type Encoder = (outgoing: Outgoing) => Promise<string | undefined>;

const encoders = new Set<Encoder>();
let unpatch: (() => void) | undefined;

async function encode(outgoing: Outgoing) {
    let { content } = outgoing;
    for (const encoder of Array.from(encoders)) content = await encoder({ ...outgoing, content }) ?? content;
    return content;
}

/** GIFs, stickers, commands and other plugins don't go through the text box, but everything ends up in these functions */
function patchActions() {
    const { _sendMessage, editMessage } = MessageActions;

    MessageActions._sendMessage = async function (channelId: string, message: MessageObject, options: any, ...rest: unknown[]) {
        const hasStickerOrPoll = Boolean(options?.stickerIds?.length || options?.poll);
        const isScheduled = options?.scheduledTimestamp != null;
        const content = await encode({ channelId, content: message.content, hasStickerOrPoll, isScheduled });
        return _sendMessage.call(this, channelId, { ...message, content }, options, ...rest);
    };
    MessageActions.editMessage = async function (channelId: string, messageId: string, message: MessageObject, ...rest: unknown[]) {
        const content = message.content && await encode({ channelId, content: message.content, editedId: messageId, hasStickerOrPoll: false });
        return editMessage.call(this, channelId, messageId, { ...message, content }, ...rest);
    };
    return () => Object.assign(MessageActions, { _sendMessage, editMessage });
}

/** Shared by all plugins that encrypt, so that stopping one of them can't remove the other one's patch */
export function addEncoder(encoder: Encoder) {
    unpatch ??= patchActions();
    encoders.add(encoder);
    return () => {
        encoders.delete(encoder);
        if (encoders.size) return;
        unpatch?.();
        unpatch = undefined;
    };
}
