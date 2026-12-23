/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { isAndroidApp, isAndroidBubble, sendToAndroidApp } from "@utils/androidApp";
import { classNameFactory } from "@utils/css";
import { classes } from "@utils/misc";
import definePlugin from "@utils/types";
import { findStoreLazy } from "@webpack";
import {
    ComponentDispatch,
    FluxDispatcher,
    IconUtils,
    SelectedChannelStore,
    SettingsRouter,
    ThemeStore,
    UserStore,
    useStateFromStores,
} from "@webpack/common";
import { ReactNode } from "react";

import { startGestures, stopGestures } from "./gestures";
import style from "./style.css?managed";

const cl = classNameFactory("vc-mobile-");

const MobileWebSidebarStore = findStoreLazy("MobileWebSidebarStore");

const isHomeOpen = () => !isAndroidBubble && MobileWebSidebarStore.getIsOpen();

function openAccountSheet() {
    document
        .querySelector<HTMLElement>(
            '[class*="panels_"] [class*="accountPopoutButtonWrapper_"], [class*="panels_"] [class*="avatarWrapper_"]',
        )
        ?.click();
}

function Tab({
    label,
    selected,
    onClick,
    children,
}: {
    label: string;
    selected?: boolean;
    onClick?(): void;
    children: ReactNode;
}) {
    return (
        <button className={classes(cl("tab"), selected && cl("tab-selected"))} onClick={onClick}>
            {children}
            {label}
        </button>
    );
}

const Icon = ({ path }: { path: string }) => (
    <svg viewBox="0 0 24 24" width={24} height={24}>
        <path fill="currentColor" fillRule="evenodd" d={path} />
    </svg>
);

const Tabs = ErrorBoundary.wrap(
    () => {
        const user = useStateFromStores([UserStore], () => UserStore.getCurrentUser());

        return (
            <nav className={cl("tabs")}>
                <Tab label="Home" selected>
                    <Icon path="M11.3 2.6a1 1 0 0 1 1.4 0l8.5 7.7c.5.5.8 1.1.8 1.8V20a2 2 0 0 1-2 2h-4a1 1 0 0 1-1-1v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5a1 1 0 0 1-1 1H4a2 2 0 0 1-2-2v-7.9c0-.7.3-1.3.8-1.8l8.5-7.7Z" />
                </Tab>
                <Tab label="Inbox" onClick={() => ComponentDispatch.dispatch("TOGGLE_INBOX")}>
                    <Icon path="M5 2a3 3 0 0 0-3 3v14a3 3 0 0 0 3 3h14a3 3 0 0 0 3-3V5a3 3 0 0 0-3-3H5ZM4 5.5C4 4.7 4.7 4 5.5 4h13c.8 0 1.5.7 1.5 1.5v6c0 .8-.7 1.5-1.5 1.5h-2.7a1 1 0 0 0-1 .8 3 3 0 0 1-5.6 0 1 1 0 0 0-1-.8H5.5A1.5 1.5 0 0 1 4 11.5v-6Z" />
                </Tab>
                <Tab label="You" onClick={openAccountSheet}>
                    {user && (
                        <img
                            className={cl("avatar")}
                            src={IconUtils.getUserAvatarURL(user, false, 64)}
                            alt=""
                        />
                    )}
                </Tab>
                <Tab label="Settings" onClick={() => SettingsRouter.openUserSettings()}>
                    <Icon path="M10.6 2a1 1 0 0 0-1 .8l-.4 2-.9.4-1.7-1.1a1 1 0 0 0-1.3.1l-2 2a1 1 0 0 0-.1 1.3l1.1 1.7-.4 1-2 .4a1 1 0 0 0-.8 1v2.8a1 1 0 0 0 .8 1l2 .4.4.9-1.1 1.7a1 1 0 0 0 .1 1.3l2 2a1 1 0 0 0 1.3.1l1.7-1.1.9.4.4 2a1 1 0 0 0 1 .8h2.8a1 1 0 0 0 1-.8l.4-2 .9-.4 1.7 1.1a1 1 0 0 0 1.3-.1l2-2a1 1 0 0 0 .1-1.3l-1.1-1.7.4-1 2-.4a1 1 0 0 0 .8-1v-2.8a1 1 0 0 0-.8-1l-2-.4-.4-.9 1.1-1.7a1 1 0 0 0-.1-1.3l-2-2a1 1 0 0 0-1.3-.1l-1.7 1.1-.9-.4-.4-2a1 1 0 0 0-1-.8h-2.8ZM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" />
                </Tab>
            </nav>
        );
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
}

const onThemeChange = () => setTimeout(updateSystemBars, 300);

export default definePlugin({
    name: "MobileLayout",
    description:
        "Turns Discord's website into a proper phone layout: bottom tabs, swiping between screens, and menus that slide up from the bottom",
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
                    replace: "$&$self.renderTabs(),",
                },
            ],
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

    renderTabs: () => <Tabs key="vc-mobile-tabs" />,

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
