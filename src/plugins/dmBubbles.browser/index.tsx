/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { isAndroidApp, isAndroidBubble, openInFullApp, sendToAndroidApp } from "@utils/androidApp";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import { Channel, User } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { findStoreLazy } from "@webpack";
import { ChannelStore, FluxDispatcher, IconUtils, Menu, RelationshipStore, SelectedChannelStore, SelfPresenceStore, UserGuildSettingsStore, UserStore } from "@webpack/common";

import { describeMessage, NewMessage } from "./describeMessage";

// Every open bubble runs its own Discord client. Only the main one should report messages
const isMainClient = isAndroidApp && !isAndroidBubble;

const MobileWebSidebarStore = findStoreLazy("MobileWebSidebarStore");

const bubblePath = `/channels/@me/${window.__privatecord?.bubble}`;

// Returns whether to drop the event
function interceptInBubble(event: { type: string; userId?: string; }) {
    switch (event.type) {
        case "MOBILE_WEB_SIDEBAR_OPEN":
            return true;
        case "USER_PROFILE_MODAL_OPEN":
            openInFullApp({ profileId: event.userId });
            return true;
        default:
            return false;
    }
}

const settings = definePluginSettings({
    bubbleByDefault: {
        type: OptionType.BOOLEAN,
        description: "Show a bubble when anyone messages you. Change it for one person by long pressing them in your DM list",
        default: true
    },
    systemSettings: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={() => sendToAndroidApp({ type: "settings" })}>Open Android bubble settings</Button>
    }
}).withPrivateSettings<{ perUser?: Record<string, boolean>; }>();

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
    if (user) sendToAndroidApp({ type: "pop", ...describeConversation(channel.id, user) });
}

const BubbleIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} className={className}>
        <path fill="currentColor" d="M10 3a8 8 0 0 0-6.9 12L2 19.6a.6.6 0 0 0 .7.7L7.5 19A8 8 0 1 0 10 3Z" />
        <circle fill="currentColor" cx="20" cy="19" r="3" />
    </svg>
);

const attachContextPatch: NavContextMenuPatchCallback = (children, { channel }: { channel: Channel; }) => {
    if (!isMainClient || channel.type !== ChannelType.DM) return;

    children.push(
        <Menu.MenuItem
            id="vc-dm-bubbles-pop"
            label="Open in a Bubble"
            iconLeft={BubbleIcon}
            leadingAccessory={{ type: "icon", icon: BubbleIcon }}
            action={() => popOut(channel)}
        />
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

    contextMenus: {
        "user-context": userContextPatch,
        "channel-attach": attachContextPatch
    },

    // Bubbles only ever show their own chat. Anything else continues in the full app
    patches: [
        {
            find: '"Routing/Utils"',
            replacement: {
                match: /\.block\(\((\i),(\i)\)=>\{/,
                replace: "$&if($self.shouldLeaveBubble($1.pathname,$2))return!1;"
            },
            predicate: () => isAndroidBubble
        },
        {
            find: 'type:"USER_SETTINGS_MODAL_OPEN"}',
            replacement: {
                match: /(?<=\.isAuthenticated\(\)\)\{)(?=if\(null!=\i&&\i===\i\.\i\.SUBSCRIPTIONS_ROLE_SUBSCRIPTIONS)/,
                replace: "return $self.openSettingsInFullApp();"
            },
            predicate: () => isAndroidBubble
        },
        {
            find: '"Not Friend",source:"Call"',
            replacement: {
                match: /(?<=\{)call\((?:\i,?)+\)\{/,
                replace: "$&return $self.openChatInFullApp();"
            },
            predicate: () => isAndroidBubble
        }
    ],

    shouldLeaveBubble(path: string, action: string) {
        if (path.startsWith(bubblePath)) return false;
        // Anything else is Discord redirecting by itself, not something that was tapped
        if (action === "PUSH") openInFullApp({ path });
        return true;
    },

    openSettingsInFullApp: () => openInFullApp({ settings: true }),
    openChatInFullApp: () => openInFullApp({ path: bubblePath }),

    start() {
        if (isAndroidBubble) FluxDispatcher.addInterceptor(interceptInBubble);
        if (isMainClient && UserStore.getCurrentUser()) sendToAndroidApp({ type: "ready" });
    },

    flux: {
        CONNECTION_OPEN() {
            if (isMainClient) sendToAndroidApp({ type: "ready" });
        },

        MESSAGE_ACK({ channelId }: { channelId: string; }) {
            if (isMainClient && ChannelStore.getChannel(channelId)?.type === ChannelType.DM) sendToAndroidApp({ type: "read", channelId });
        },

        MESSAGE_CREATE({ channelId, message, optimistic }: { channelId: string; message: NewMessage; optimistic: boolean; }) {
            if (!isMainClient || optimistic || SelfPresenceStore.getStatus() === "dnd") return;

            const channel = ChannelStore.getChannel(channelId);
            const userId = message.author.id;
            if (channel?.type !== ChannelType.DM || userId === UserStore.getCurrentUser().id) return;
            if (RelationshipStore.isBlockedOrIgnored(userId) || UserGuildSettingsStore.isChannelMuted(null, channelId)) return;

            const user = UserStore.getUser(userId);
            if (!user) return;

            sendToAndroidApp({
                type: "message",
                ...describeConversation(channelId, user),
                text: describeMessage(message),
                timestamp: Date.parse(message.timestamp),
                bubble: shouldBubble(userId),
                isSelected: SelectedChannelStore.getChannelId() === channelId && !MobileWebSidebarStore.getIsOpen()
            });
        }
    }
});
