/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ActiveJoinedThreadsStore, FluxDispatcher, GuildChannelStore, ReadStateStore } from "@webpack/common";

/** Ack context that makes Discord flush the ack to the server instead of only marking it read locally */
const ACK_CONTEXT = "APP";
/** ReadStateType.CHANNEL */
const READ_STATE_CHANNEL = 0;

/** Marks the given channels as read up to the given messages */
export function ackChannels(channels: { channelId: string; messageId: string | null; }[]) {
    if (channels.length === 0) return;

    FluxDispatcher.dispatch({
        type: "BULK_ACK",
        context: ACK_CONTEXT,
        channels: channels.map(channel => ({ ...channel, readStateType: READ_STATE_CHANNEL }))
    });
}

/** Marks every unread channel & joined thread of a guild as read */
export function ackGuild(guildId: string) {
    // during startup the stores are still empty, in which case there is nothing to ack yet
    const guildChannels = GuildChannelStore.getChannels(guildId);
    if (guildChannels?.SELECTABLE == null) return;

    const channels = [...guildChannels.SELECTABLE, ...(guildChannels.VOCAL ?? [])]
        .concat(
            Object.values(ActiveJoinedThreadsStore.getActiveJoinedThreadsForGuild(guildId) ?? {})
                .flatMap(threads => Object.values(threads))
        )
        .filter(({ channel }) => ReadStateStore.hasUnread(channel.id))
        .map(({ channel }) => ({
            channelId: channel.id,
            messageId: ReadStateStore.lastMessageId(channel.id)
        }));

    ackChannels(channels);
}
