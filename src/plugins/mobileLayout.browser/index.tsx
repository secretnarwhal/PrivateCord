/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Microphone } from "@components/Icons";
import { isAndroidApp, isAndroidBubble, sendToAndroidApp } from "@utils/androidApp";
import definePlugin from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import {
    FluxDispatcher,
    GuildMemberCountStore,
    SelectedChannelStore,
    ThemeStore,
    useStateFromStores,
} from "@webpack/common";
import { ReactElement, ReactNode } from "react";

import { HeaderButtons, VoiceMessageButton } from "./ChatHeader";
import { cl } from "./common";
import { startGestures, stopGestures } from "./gestures";
import { LastActive, MessagesHeader, Preview, useRows } from "./Messages";
import style from "./style.css?managed";
import { Welcome } from "./Welcome";
import { YouBar } from "./YouBar";

const MobileWebSidebarStore = findStoreLazy("MobileWebSidebarStore");

const isHomeOpen = () => !isAndroidBubble && MobileWebSidebarStore.getIsOpen();

const MemberCount = ErrorBoundary.wrap(
    ({ guildId }: { guildId: string }) => {
        const count = useStateFromStores([GuildMemberCountStore], () =>
            GuildMemberCountStore.getMemberCount(guildId),
        );
        return count ? (
            <div className={cl("members")}>{count.toLocaleString()} Members</div>
        ) : null;
    },
    { noop: true },
);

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

const closeHome = () => FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_CLOSE" });

// Discord closes the sidebar when the page changes, so it stays open when tapping what's already selected
function onClick({ target }: MouseEvent) {
    const link = (target as Element).closest?.('[class*="sidebarList_"] a[href]');
    if (link?.getAttribute("href") === location.pathname) closeHome();

    const isServerTitle =
        /^\/channels\/\d/.test(location.pathname) &&
        (target as Element).closest?.('section[class*="title_"] [class*="titleWrapper_"]');
    if (isServerTitle) FluxDispatcher.dispatch({ type: "CHANNEL_TOGGLE_MEMBERS_SECTION" });
}

const onThemeChange = () => setTimeout(updateSystemBars, 300);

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
                replace: "$1$self.renderHeaderButtons($2,$3,()=>$5)$4$5",
            },
        },
        {
            find: '"data-has-banner":',
            replacement: {
                match: /guild:(\i),onClick:\i,onContextMenu:\i,ariaControls:.{0,60}?children:\i\}\)\}\),/,
                replace: "$&$self.renderMemberCount($1),",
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
            // Don't mark messages as read while the chat is covered
            find: '"Is idle"',
            replacement: {
                match: /\i\.\i\.isIdle\(\)(?=\)return \i\(\i,"Is idle"\))/,
                replace: "$&||$self.isHomeOpen()",
            },
        },
    ],

    chatBarButton: {
        icon: Microphone,
        render: VoiceMessageButton,
    },

    useRows,

    renderWelcome: (onRegister: () => void) => (
        <ErrorBoundary noop key="vc-mobile-welcome">
            <Welcome onRegister={onRegister} />
        </ErrorBoundary>
    ),

    renderYouBar: () => (
        <ErrorBoundary noop key="vc-mobile-you">
            <YouBar />
        </ErrorBoundary>
    ),

    renderMessagesHeader: () => (
        <ErrorBoundary noop key="vc-mobile-messages">
            <MessagesHeader />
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

    renderMemberCount: (guild: { id: string }) => (
        <MemberCount key="vc-mobile-members" guildId={guild.id} />
    ),

    renderHeaderButtons: (
        channelId: string | undefined,
        original: ReactNode,
        renderSearch: () => ReactElement,
    ) => (
        <ErrorBoundary noop>
            <HeaderButtons
                channelId={channelId}
                original={original}
                renderSearch={renderSearch}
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
        startGestures(isHomeOpen, closeHome);

        if (!isAndroidBubble && location.pathname === "/channels/@me")
            FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_OPEN" });
        onHomeToggled();
    },

    stop() {
        delete document.documentElement.dataset.vcMobile;
        MobileWebSidebarStore.removeChangeListener(onHomeToggled);
        ThemeStore.removeChangeListener(onThemeChange);
        document.removeEventListener("click", onClick);
        stopGestures();
    },
});
