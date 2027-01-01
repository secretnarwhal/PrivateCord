/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addChatBarButton, removeChatBarButton } from "@api/ChatButtons";
import { addGlobalContextMenuPatch, removeGlobalContextMenuPatch } from "@api/ContextMenu";
import { SettingsStore } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Microphone } from "@components/Icons";
import { isAndroidApp, isAndroidBubble, sendToAndroidApp } from "@utils/androidApp";
import definePlugin, { IconComponent } from "@utils/types";
import { Channel, Guild, User } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import {
    FluxDispatcher,
    SelectedChannelStore,
    ThemeStore,
} from "@webpack/common";
import { ReactNode } from "react";

import { Banner, hideBanner, onNotification, onRead } from "./Banner";
import { openChannelDetails } from "./ChannelDetails";
import { GiftButton, HeaderButtons, VoiceMessageButton } from "./ChatHeader";
import { closeHome, GiftIcon, isWithoutPage } from "./common";
import { startGestures, stopGestures } from "./gestures";
import { sortMenu } from "./menus";
import { LastActive, MessagesHeader, Preview, useRows } from "./Messages";
import { closeOverlays, handleBack, Overlays } from "./overlays";
import { ProfileCards } from "./Profile";
import { CreateChannelDialog, CreateChannelProps } from "./server/CreateChannel";
import { InviteDialog, InviteProps, isServerInvite } from "./server/InviteSheet";
import { renderSectionHeader, renderSectionList } from "./server/SettingsView";
import { ServerHeader } from "./ServerHeader";
import { sortSettings } from "./settings/layout";
import { SettingNode } from "./settings/nodes";
import { Settings } from "./settings/SettingsPage";
import { settings } from "./settings/stored";
import style from "./style.css?managed";
import { Welcome } from "./Welcome";
import { YouBar } from "./YouBar";

const MobileWebSidebarStore = findStoreLazy("MobileWebSidebarStore");

const isHomeOpen = () =>
    !isAndroidBubble && (MobileWebSidebarStore.getIsOpen() || isWithoutPage());

// The area behind the system bars belongs to the app, so it has to know our color
function updateSystemBars() {
    const probe = document.createElement("div");
    probe.style.backgroundColor = `var(--background-base-${isHomeOpen() ? "lowest" : "lower"})`;
    (document.querySelector('[class*="app_"] [class*="bg_"]') ?? document.body).append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();

    const context = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true })!;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    sendToAndroidApp({ type: "background", red, green, blue });
}

function onHomeToggled() {
    // Not possible during the dispatch that this can be called from
    if (isHomeOpen() && !MobileWebSidebarStore.getIsOpen())
        setTimeout(() => {
            if (isWithoutPage()) FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_OPEN" });
        });

    // Discord overwrites the class list
    document.documentElement.dataset.vcMobile = isAndroidBubble
        ? "bubble"
        : isHomeOpen()
          ? "home"
          : "page";
    updateSystemBars();

    // Catch up on what arrived while the chat was covered
    const channelId = SelectedChannelStore.getChannelId();
    if (channelId && !isHomeOpen())
        setTimeout(() => FluxDispatcher.dispatch({ type: "TRY_ACK", channelId }));
}

// Discord closes the sidebar when the page changes, so it stays open when tapping what's already selected
function onClick({ target }: MouseEvent) {
    const link = (target as Element).closest?.('[class*="sidebarList_"] a[href]');
    if (link?.getAttribute("href") === location.pathname) closeHome();
}

// Runs before Discord, which would open the profile or the list of members
function onTitleClick(event: MouseEvent) {
    const channelId = SelectedChannelStore.getChannelId();
    const title = (event.target as Element).closest?.(
        'section[class*="title_"][class*="themedMobile_"] :is([class*="titleWrapper_"], [class*="avatar_"], .vc-mobile-online)',
    );
    if (!title || !channelId || isAndroidBubble) return;

    event.stopPropagation();
    event.preventDefault();
    openChannelDetails(channelId);
}

const onThemeChange = () => setTimeout(updateSystemBars, 300);

const sendSettings = () => {
    const { zoom, usesInAppBrowser } = settings.store;
    sendToAndroidApp({ type: "preferences", zoom, usesInAppBrowser });
};

export default definePlugin({
    name: "MobileLayout",
    description:
        "Makes Discord's website look and work like the Discord app for phones",
    authors: [{ name: "Ryan", id: 0n }],
    tags: ["Appearance"],
    enabledByDefault: isAndroidApp,
    hidden: !isAndroidApp,
    managedStyle: style,

    patches: [
        {
            find: '"aria-label":"Resize Sidebar"',
            replacement: [
                {
                    // Keep the sidebar mounted, so that it can be revealed by swiping and keeps its scroll position
                    match: /hideSidebar:!\i(?=\})/,
                    replace: "hideSidebar:!1",
                },
                {
                    match: /"data-collapsed":\i,className:.{0,100}?children:\[/,
                    replace: "$&$self.renderYouBar(),",
                },
            ],
        },
        {
            find: '"dm-quick-launcher"===',
            replacement: [
                {
                    match: /"dm-quick-launcher"===(\i)\.key/,
                    replace: '"vc-mobile-cards"===$1.key?111:$&',
                },
                {
                    match: /"compact"===\i\?40:"default"===\i\?44:50/,
                    replace: "53",
                },
                {
                    // Pinned DMs have their own headers, but the only one of a normal list is redundant
                    match: /24\*\(0!==\i\)/,
                    replace: '(Vencord.Plugins.isPluginEnabled("PinDMs")?$&:0)',
                },
            ],
        },
        {
            find: '.FRIENDS},"friends"',
            replacement: [
                {
                    match: /"nav",\{className:\i\.\i,"aria-label":.{0,60}?,children:\[(?=.{0,80}"direct-messages")/,
                    replace: "$&$self.renderMessagesHeader(),",
                },
                {
                    match: /(?<=listScrollerRef:\i,children:)\[.+?"section-divider-top"\)\]/,
                    replace: "$self.useRows($&)",
                },
            ],
        },
        {
            find: "PrivateChannel.renderAvatar: Invalid prop configuration",
            replacement: [
                {
                    match: /subText:((\i)\.isSystemDM\(\)\?.+?:null)(?=,name:)/,
                    replace: "subText:$self.renderPreview($2,$1)",
                },
                {
                    match: /decorators:((\i)\.isSystemDM\(\)\?.+?:null)(?=,withDisplayNameStyles:)/,
                    replace: "decorators:[$1,$self.renderLastActive($2)]",
                },
            ],
        },
        {
            find: "mobileToolbar:",
            replacement: {
                match: /(channelId:(\i),.+?return \i\.\i\?)(\i)(:\(.+?\?)(\(0,\i\.jsx\)\(\i,\{guildId:.+?\},.+?\))(?=:null\])/,
                replace: "$1$self.renderHeaderButtons($2,$3)$4$5",
            },
        },
        {
            find: '"data-has-banner":',
            replacement: {
                match: /guild:(\i),onClick:\i,onContextMenu:\i,ariaControls:.{0,60}?children:\i\}\)\}\),/,
                replace: "$&$self.renderServerHeader($1),",
            },
        },
        {
            // The calendar button in the header opens these instead
            find: "`upcoming-events-${",
            replacement: [
                {
                    match: /(?<=;)(function \i\(\i\)\{let\{guild:(\i),selected:\i\}=\i,\{hasUnread:.{0,900}?id:`upcoming-events-.{0,250}?onClick:)(async function\(\)\{.+?guildId:\i\.id\}\)\}\)\})(?=,onContextMenu)/,
                    replace: "$self.openEvents=$2=>($3)();$1$3",
                },
                {
                    match: /\i&&\i\.push\(\i\.\i\.GUILD_SCHEDULED_EVENTS\),/,
                    replace: "",
                },
            ],
        },
        {
            find: '"UserProfileModalV2Tabs"',
            replacement: [
                {
                    match: /(?<=\.length>0;return)(?=\(\i\|\|\i\)&&(\i)\.push\(\{text:.{0,60}?section:\i\.\i\.WIDGETS)/,
                    replace: ' $1.push({text:"Main",section:"vc-main"}),',
                },
                {
                    // Between the note and everything above it, like on the You screen
                    match: /!\i\.isNonUserBot\(\)&&\(0,\i\.jsx\)\(\i,\{userId:(\i)\.id\}\)(?=\]\}\),\(0,\i\.jsx\)\(\i,\{displayProfile:\i,profileEffectOverride:)/,
                    replace: "$self.renderProfileCards($1),$&",
                },
            ],
        },
        {
            find: ".buildLayout().map",
            replacement: {
                // Includes the sections that the Settings plugin adds
                match: /Vencord\.Plugins\.plugins\["Settings"\]\.buildLayout\((\i)\)/,
                replace: "$self.sortSettings($1,$&)",
            },
        },
        {
            // The rows of a settings page. Everything around them stays Discord's
            find: '"Panels must have a list of categories"',
            replacement: {
                match: /(?<=\{node:(\i),renderSetting:.{0,300}?children:)\(0,\i\.jsx\)\(\i,\{layout:\i,decoration:\i\.decoration,renderSetting:\i\}\)/,
                replace: "$self.renderSettings($1,$&)",
            },
        },
        {
            find: '"username webauthn"',
            replacement: {
                match: /handleGotoRegister:(\i),.+?"div",\{className:\i\.\i,children:\[(?=\i&&\i&&)/,
                replace: "$&$self.renderWelcome($1),",
            },
        },
        {
            // The settings of servers and channels start with a list, like in the real app
            find: "handleNoticeStoreUpdate",
            replacement: {
                match: /renderSidebar\(\i\)\{/,
                replace: "$&return $self.renderSectionList(this);",
            },
        },
        {
            find: '"notice-transition-group"',
            replacement: {
                match: /(?<=section:(\i),closeAction:.+?let \i=null!=\i&&null!=\i&&\i,\i=\i\.\i&&)\(0,\i\.jsxs\)/,
                replace: "$self.renderSectionHeader($1)||$&",
            },
        },
        {
            find: "InstantInviteModal: user cannot be undefined",
            replacement: {
                match: /function \i\((\i)\)\{(?=let \i,\i,\{channel:\i,guild:\i,source:\i,guildScheduledEvent:)/,
                replace: "$&if($self.isServerInvite($1))return $self.renderInvite($1);",
            },
        },
        {
            find: "CreateChannel: user cannot be undefined",
            replacement: {
                match: /function \i\((\i)\)\{(?=let\{ref:\i,\.\.\.\i\}=\1,\{channelType:)/,
                replace: "$&return $self.renderCreateChannel($1);",
            },
        },
        {
            // Don't mark messages as read while the chat is covered
            find: '"Is idle"',
            replacement: {
                match: /\i\.\i\.isIdle\(\)(?=\)return \i\(\i,"Is idle"\))/,
                replace: "$&||$self.isHomeOpen()",
            },
        },
    ],

    flux: {
        ROUTE_CHANGED: onHomeToggled,
        RPC_NOTIFICATION_CREATE: onNotification,
        MESSAGE_ACK: onRead,
    },

    chatBarButton: {
        icon: Microphone,
        render: VoiceMessageButton,
    },

    settings,
    sortSettings,

    renderSettings: ({ isMobilePage, layout }: SettingNode, original: ReactNode) =>
        isMobilePage ? <Settings categories={layout!} /> : original,

    renderSectionList,
    renderSectionHeader,

    isServerInvite,
    renderInvite: (props: InviteProps) => <InviteDialog {...props} />,

    renderCreateChannel: (props: CreateChannelProps) => (
        <ErrorBoundary>
            <CreateChannelDialog {...props} />
        </ErrorBoundary>
    ),

    useRows,

    renderWelcome: (onRegister: () => void) => (
        <ErrorBoundary noop key="vc-mobile-welcome">
            <Welcome onRegister={onRegister} />
        </ErrorBoundary>
    ),

    renderYouBar: () => (
        <ErrorBoundary noop key="vc-mobile-you">
            <YouBar />
            <Overlays />
            <Banner />
        </ErrorBoundary>
    ),

    renderMessagesHeader: () => (
        <ErrorBoundary noop key="vc-mobile-messages">
            <MessagesHeader />
        </ErrorBoundary>
    ),

    renderProfileCards: (user: User) => (
        <ErrorBoundary noop key="vc-mobile-profile">
            <ProfileCards user={user} />
        </ErrorBoundary>
    ),

    renderPreview: (channel: Channel, original: ReactNode) => (
        <ErrorBoundary noop>
            <Preview channel={channel} original={original} />
        </ErrorBoundary>
    ),

    renderLastActive: (channel: Channel) => (
        <ErrorBoundary noop key="vc-mobile-time">
            <LastActive channel={channel} />
        </ErrorBoundary>
    ),

    // Replaced by the patch above
    openEvents(guild: Guild) {},

    renderServerHeader(guild: Guild) {
        // Discord's fake server for the favorites
        if (guild.id === "373") return null;
        return (
            <ErrorBoundary noop key="vc-mobile-server">
                <ServerHeader guild={guild} openEvents={() => this.openEvents(guild)} />
            </ErrorBoundary>
        );
    },

    renderHeaderButtons: (
        channelId: string | undefined,
        original: ReactNode,
    ) => (
        <ErrorBoundary noop>
            <HeaderButtons
                channelId={channelId}
                original={original}
            />
        </ErrorBoundary>
    ),

    isHomeOpen() {
        try {
            return isHomeOpen();
        } catch {
            return false;
        }
    },

    start() {
        MobileWebSidebarStore.addChangeListener(onHomeToggled);
        ThemeStore.addChangeListener(onThemeChange);
        document.addEventListener("click", onClick);
        document.addEventListener("click", onTitleClick, true);
        addGlobalContextMenuPatch(sortMenu);
        addChatBarButton("MobileLayoutGift", GiftButton, GiftIcon as IconComponent);
        if (window.__privatecord) window.__privatecord.closeOverlay = handleBack;
        startGestures(isHomeOpen, closeHome);
        SettingsStore.addPrefixChangeListener("plugins.MobileLayout", sendSettings);
        sendSettings();

        onHomeToggled();
    },

    stop() {
        delete document.documentElement.dataset.vcMobile;
        MobileWebSidebarStore.removeChangeListener(onHomeToggled);
        ThemeStore.removeChangeListener(onThemeChange);
        document.removeEventListener("click", onClick);
        document.removeEventListener("click", onTitleClick, true);
        removeGlobalContextMenuPatch(sortMenu);
        removeChatBarButton("MobileLayoutGift");
        SettingsStore.removePrefixChangeListener("plugins.MobileLayout", sendSettings);
        closeOverlays();
        hideBanner();
        stopGestures();
    },
});
