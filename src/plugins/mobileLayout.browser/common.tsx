/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@utils/css";
import { getIntlMessageFromHash } from "@utils/discord";
import { closeAllModals } from "@utils/modal";
import { User } from "@vencord/discord-types";
import { findByPropsLazy, findExportedComponentLazy } from "@webpack";
import { FluxDispatcher, IconUtils, NavigationRouter, RelationshipStore } from "@webpack/common";
import { ComponentType } from "react";

import { closeOverlays } from "./overlays";

export const cl = classNameFactory("vc-mobile-");

// Discord's own texts, in the user's language
export const text = (key: string, values?: Record<string, any>): any =>
    getIntlMessageFromHash(key, values);

export type IconType = ComponentType<{
    width?: number;
    height?: number;
    size?: string;
    color?: string;
}>;
export const icon = (name: string) => findExportedComponentLazy(name) as IconType;

export const ArrowLargeLeftIcon = icon("ArrowLargeLeftIcon");
export const AtIcon = icon("AtIcon");
export const BellIcon = icon("BellIcon");
export const BellSlashIcon = icon("BellSlashIcon");
export const BoostGemIcon = icon("BoostGemIcon");
export const CalendarIcon = icon("CalendarIcon");
export const ChatIcon = icon("ChatIcon");
export const CheckmarkLargeIcon = icon("CheckmarkLargeIcon");
export const ChevronSmallDownIcon = icon("ChevronSmallDownIcon");
export const ChevronSmallRightIcon = icon("ChevronSmallRightIcon");
export const CircleXIcon = icon("CircleXIcon");
export const ClydeIcon = icon("ClydeIcon");
export const FileIcon = icon("AttachmentIcon");
export const FriendsIcon = icon("FriendsIcon");
export const GiftIcon = icon("GiftIcon");
export const GroupPlusIcon = icon("GroupPlusIcon");
export const LinkIcon = icon("LinkIcon");
export const MagnifyingGlassIcon = icon("MagnifyingGlassIcon");
export const MaximizeIcon = icon("MaximizeIcon");
export const NitroWheelIcon = icon("NitroWheelIcon");
export const OrbsIcon = icon("OrbsIcon");
export const PencilIcon = icon("PencilIcon");
export const PhoneCallIcon = icon("PhoneCallIcon");
export const PlusLargeIcon = icon("PlusLargeIcon");
export const QuestsIcon = icon("QuestsIcon");
export const ReactionIcon = icon("ReactionIcon");
export const SendMessageIcon = icon("SendMessageIcon");
export const SettingsIcon = icon("SettingsIcon");
export const ShopIcon = icon("ShopIcon");
export const TextIcon = icon("TextIcon");
export const ThreadIcon = icon("ThreadIcon");
export const VideoIcon = icon("VideoIcon");
export const XLargeIcon = icon("XLargeIcon");

// Discord only loads its own on some pages
export const UserPlusIcon: IconType = ({ width, height }) => (
    <svg viewBox="0 0 24 24" width={width} height={height} fill="currentColor">
        <circle cx="10" cy="7" r="5" />
        <path d="M10 14c-4.7 0-8 2.6-8 6.4 0 .9.7 1.6 1.6 1.6h9.2a6.5 6.5 0 0 1 .6-7.6 11 11 0 0 0-3.4-.4ZM18 14a1 1 0 0 1 1 1v2h2a1 1 0 1 1 0 2h-2v2a1 1 0 1 1-2 0v-2h-2a1 1 0 1 1 0-2h2v-2a1 1 0 0 1 1-1Z" />
    </svg>
);

export const ImageTextIcon: IconType = ({ width, height }) => (
    <svg viewBox="0 0 24 24" width={width} height={height} fill="currentColor" fillRule="evenodd">
        <path d="M4 2a2 2 0 0 0-2 2v8c0 1.1.9 2 2 2h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H4Zm0 10 4-5 3 3.5L14 6l6 6H4Zm12-7a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0ZM3 16h18a1 1 0 1 1 0 2H3a1 1 0 1 1 0-2Zm0 4h11a1 1 0 1 1 0 2H3a1 1 0 1 1 0-2Z" />
    </svg>
);

export const RelationshipActions = findByPropsLazy("sendRequest", "acceptFriendRequest") as {
    sendRequest(options: { discordTag: string; context: object }): Promise<unknown>;
    acceptFriendRequest(options: { userId: string; context: object }): Promise<unknown>;
    cancelFriendRequest(userId: string, context: object): Promise<unknown>;
    unblockUser(userId: string, context: object): Promise<unknown>;
    unignoreUser(userId: string, location: string): Promise<unknown>;
};

export const getName = (user: User) =>
    RelationshipStore.getNickname(user.id) ?? user.globalName ?? user.username;

export const getAvatar = (user: User) => IconUtils.getUserAvatarURL(user, false, 96);

// The website shows its friends page or nothing at all here. The app only has the list
export const isWithoutPage = () => /^\/channels\/@(me|favorites)$/.test(location.pathname);

export const closeHome = () => FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_CLOSE" });

export function goTo(path: string) {
    closeOverlays();
    closeAllModals();
    NavigationRouter.transitionTo(path);
    closeHome();
}

export function formatAge(timestamp: number) {
    const minutes = (Date.now() - timestamp) / 60_000;
    if (minutes < 60) return `${Math.max(1, Math.floor(minutes))}m`;
    if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
    const days = Math.floor(minutes / 60 / 24);
    if (days < 30) return `${days}d`;
    if (days < 365) return `${Math.floor(days / 30)}mo`;
    return `${Math.floor(days / 365)}y`;
}
