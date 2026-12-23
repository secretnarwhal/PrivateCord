/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Message, MessageJSON } from "@vencord/discord-types";
import { MessageType } from "@vencord/discord-types/enums";
import { UserStore } from "@webpack/common";

export type NewMessage = MessageJSON & { sticker_items?: unknown[]; };

export function describeMessage(message: NewMessage | Message) {
    if (message.type === MessageType.CALL) return "📞 Started a call";

    const { content } = message;
    // EncryptDMs messages are nothing but base64
    if (/^[A-Za-z\d+/]{38,}={0,2}$/.test(content)) return "🔒 Encrypted message";
    if (content) {
        return content
            .replace(/<a?(:\w+:)\d+>/g, "$1")
            .replace(/<@!?(\d+)>/g, (mention, id) => {
                const user = UserStore.getUser(id);
                return user ? `@${user.globalName ?? user.username}` : mention;
            });
    }

    if (message.attachments?.length) return "📎 Sent an attachment";
    if (("stickerItems" in message ? message.stickerItems : message.sticker_items)?.length) return "Sent a sticker";
    return "Sent a message";
}
