/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { lodash, UserStore } from "@webpack/common";

import { goTo, icon, IconType, NitroWheelIcon, QuestsIcon, ShopIcon } from "./common";

interface LayoutNode {
    key?: string;
    type: number;
    useTitle?(): string;
    icon?(): any;
    onClick?(): void;
    buildLayout?(): LayoutNode[];
}

const LINKS: Record<string, { title: string; as: IconType; onClick(): void }> = {
    "vc-mobile-get-nitro": {
        title: "Get Nitro",
        as: NitroWheelIcon,
        onClick: () => goTo("/store"),
    },
    "vc-mobile-shop": { title: "Shop", as: ShopIcon, onClick: () => goTo("/shop") },
    "vc-mobile-quests": { title: "Quests", as: QuestsIcon, onClick: () => goTo("/quest-home") },
    "vc-mobile-support": {
        title: "Support",
        as: icon("CircleQuestionIcon"),
        onClick: () => window.open("https://support.discord.com"),
    },
};

// The sections of the real app. What it doesn't have ends up in the app settings
const APP_SETTINGS = "App Settings";
const SECTIONS: Record<string, string[]> = {
    "Account Settings": [
        "vc-mobile-get-nitro",
        "account_sidebar_item",
        "messaging_permissions_sidebar_item",
        "data_and_privacy_sidebar_item",
        "connected_apps_sidebar_item",
        "clips_sidebar_item",
    ],
    "Billing Settings": [
        "vc-mobile-shop",
        "vc-mobile-quests",
        "nitro_sidebar_item",
        "premium_guild_subscriptions_sidebar_item",
        "gift_sidebar_item",
        "subscriptions_sidebar_item",
        "billing_sidebar_item",
    ],
    [APP_SETTINGS]: [
        "voice_and_video_sidebar_item",
        "appearance_sidebar_item",
        "accessibility_sidebar_item",
        "language_and_time_sidebar_item",
        "notifications_sidebar_item",
    ],
    Support: ["vc-mobile-support"],
};
const KEPT_SECTIONS = ["profile_section", "vencord_section", "developer_section"];

export function sortSettings({ key }: { key?: string }, layout: LayoutNode[]) {
    if (key !== "$Root") return layout;

    const [kept, sorted] = lodash.partition(layout, s => KEPT_SECTIONS.includes(s.key!));
    const { type } = layout[0];
    const items = lodash.keyBy(
        sorted.flatMap(section => section.buildLayout!()),
        "key",
    );
    const { logout_sidebar_item: logOut, ...rest } = items;
    if (!logOut) return layout;

    for (const [key, { title, as: LinkIcon, onClick }] of Object.entries(LINKS)) {
        if (key === "vc-mobile-get-nitro" && UserStore.getCurrentUser().premiumType) continue;
        rest[key] = {
            key,
            type: logOut.type,
            useTitle: () => title,
            icon: () => <LinkIcon width={24} height={24} size="custom" color="currentColor" />,
            onClick,
            buildLayout: () => [],
        };
    }

    const sections = Object.entries(SECTIONS).map(([title, keys]) => {
        const children = Object.values(lodash.pick(rest, keys));
        if (title === APP_SETTINGS)
            children.push(...Object.values(lodash.omit(rest, Object.values(SECTIONS).flat())));
        return { key: title, type, useTitle: () => title, buildLayout: () => children };
    });
    const getKept = (key: string) => kept.filter(section => section.key === key);

    return [
        ...getKept("profile_section"),
        ...sections.slice(0, 2),
        ...getKept("vencord_section"),
        ...sections.slice(2),
        ...getKept("developer_section"),
        { key: "vc-mobile-log-out", type, buildLayout: () => [logOut] },
    ];
}
