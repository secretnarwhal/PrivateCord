/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** "X added Y to the group." and "X removed Y from the group.", also if Y left. Nobody can delete those */
const RECIPIENT_ADD = 1;
const RECIPIENT_REMOVE = 2;

export interface RawMessage {
    id: string;
    senderId: string;
    text: string;
    /** Hidden messages only count as they were sent. Otherwise an old one could become part of something newer */
    isEdited?: boolean;
    /** Discord itself says here that these people were added to the group, or aren't in it anymore */
    movedIds?: string[];
}

/** From Discord's servers, or as its client keeps it */
interface DiscordMessage {
    id: string;
    author: { id: string; };
    content?: string | null;
    type?: number;
    mentions?: (string | { id: string; })[];
    edited_timestamp?: unknown;
    editedTimestamp?: unknown;
}

export function toRaw({ id, author, content, type, mentions = [], edited_timestamp, editedTimestamp }: DiscordMessage): RawMessage {
    const isMove = type === RECIPIENT_ADD || type === RECIPIENT_REMOVE;
    return {
        id,
        senderId: author.id,
        text: isMove ? "" : content ?? "",
        ...edited_timestamp || editedTimestamp ? { isEdited: true } : {},
        ...isMove ? { movedIds: mentions.map(it => typeof it === "string" ? it : it.id) } : {}
    };
}
