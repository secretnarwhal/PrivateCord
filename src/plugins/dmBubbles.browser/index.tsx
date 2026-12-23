/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import { Channel, MessageJSON, User } from "@vencord/discord-types";
import { ChannelType, MessageType } from "@vencord/discord-types/enums";
import { ChannelStore, IconUtils, Menu, RelationshipStore, SelectedChannelStore, SelfPresenceStore, UserGuildSettingsStore, UserStore } from "@webpack/common";

// Both only exist inside the Android app, see /android
declare global {
    interface Window {
        PrivateCordAndroid?: { postMessage(data: string): void; };
        __privatecord?: { bubble: string | null; };
    }
}

const isAndroidApp = !!window.PrivateCordAndroid;
// Every open bubble runs its own Discord client. Only the main one should report messages
const isMainClient = isAndroidApp && !window.__privatecord?.bubble;

const settings = definePluginSettings({
    bubbleByDefault: {
        type: OptionType.BOOLEAN,
        description: "Show a bubble when anyone messages you. Change it for one person by long pressing them in your DM list",
        default: true
    },
    systemSettings: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={() => send({ type: "settings" })}>Open Android bubble settings</Button>
    }
}).withPrivateSettings<{ perUser?: Record<string, boolean>; }>();

type NewMessage = MessageJSON & { sticker_items?: unknown[]; };

function send(data: { type: string; [key: string]: unknown; }) {
    window.PrivateCordAndroid?.postMessage(JSON.stringify(data));
}

const shouldBubble = (userId: string) => settings.store.perUser?.[userId] ?? settings.store.bubbleByDefault;

function describeConversation(channelId: string, user: User) {
    return {
        channelId,
        name: RelationshipStore.getNickname(user.id) ?? user.globalName ?? user.username,
        avatar: new URL(IconUtils.getUserAvatarURL(user, false, 128), location.origin).href
    };
}

function popOut(channel: Channel) {
    const user = UserStore.getUser(channel.recipients[0]);
    if (user) send({ type: "pop", ...describeConversation(channel.id, user) });
}

function describeMessage(message: NewMessage) {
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
    if (message.sticker_items?.length) return "Sent a sticker";
    return "Sent a message";
}

const BubbleIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} className={className}>
        <path fill="currentColor" d="M10 3a8 8 0 0 0-6.9 12L2 19.6a.6.6 0 0 0 .7.7L7.5 19A8 8 0 1 0 10 3Z" />
        <circle fill="currentColor" cx="20" cy="19" r="3" />
    </svg>
);

const PopOutButton: ChatBarButtonFactory = ({ channel, isMainChat }) => {
    if (!isMainClient || !isMainChat || channel.type !== ChannelType.DM) return null;

    return (
        <ChatBarButton tooltip="Open in a bubble" onClick={() => popOut(channel)}>
            <BubbleIcon />
        </ChatBarButton>
    );
};

const userContextPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!isMainClient || !user) return;

    const channel = ChannelStore.getChannel(ChannelStore.getDMFromUserId(user.id)!);
    const group = findGroupChildrenByChildId("close-dm", children);
    if (!channel || !group) return;

    const enabled = shouldBubble(user.id);
    group.unshift(
        <Menu.MenuItem
            id="vc-dm-bubbles-pop"
            label="Open in a Bubble"
            action={() => popOut(channel)}
        />,
        <Menu.MenuCheckboxItem
            id="vc-dm-bubbles-toggle"
            label="Bubble New Messages"
            checked={enabled}
            action={() => settings.store.perUser = { ...settings.store.perUser, [user.id]: !enabled }}
        />
    );
};

export default definePlugin({
    name: "DMBubbles",
    description: "Shows direct messages as floating Android chat bubbles, one per person",
    authors: [{ name: "Ryan", id: 0n }],
    tags: ["Chat", "Notifications"],
    enabledByDefault: isAndroidApp,
    hidden: !isAndroidApp,
    settings,

    chatBarButton: {
        icon: BubbleIcon,
        render: PopOutButton
    },

    contextMenus: {
        "user-context": userContextPatch
    },

    start() {
        if (isMainClient && UserStore.getCurrentUser()) send({ type: "ready" });
    },

    flux: {
        CONNECTION_OPEN() {
            if (isMainClient) send({ type: "ready" });
        },

        MESSAGE_ACK({ channelId }: { channelId: string; }) {
            if (isMainClient && ChannelStore.getChannel(channelId)?.type === ChannelType.DM) send({ type: "read", channelId });
        },

        MESSAGE_CREATE({ channelId, message, optimistic }: { channelId: string; message: NewMessage; optimistic: boolean; }) {
            if (!isMainClient || optimistic || SelfPresenceStore.getStatus() === "dnd") return;

            const channel = ChannelStore.getChannel(channelId);
            const userId = message.author.id;
            if (channel?.type !== ChannelType.DM || userId === UserStore.getCurrentUser().id) return;
            if (RelationshipStore.isBlockedOrIgnored(userId) || UserGuildSettingsStore.isChannelMuted(null, channelId)) return;

            const user = UserStore.getUser(userId);
            if (!user) return;

            send({
                type: "message",
                ...describeConversation(channelId, user),
                text: describeMessage(message),
                timestamp: Date.parse(message.timestamp),
                bubble: shouldBubble(userId),
                isSelected: SelectedChannelStore.getChannelId() === channelId
            });
        }
    }
});
