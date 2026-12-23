/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { GlobalContextMenuPatchCallback } from "@api/ContextMenu";
import ErrorBoundary from "@components/ErrorBoundary";
import { getCurrentGuild, getGuildAcronym } from "@utils/discord";
import { ackGuild } from "@utils/readState";
import { Guild } from "@vencord/discord-types";
import {
    ContextMenuApi,
    GuildMemberCountStore,
    GuildReadStateStore,
    IconUtils,
    Menu,
    useStateFromStores,
} from "@webpack/common";
import { ReactElement } from "react";

import { FilePickers } from "./attachMenu";
import {
    BellIcon,
    BellSlashIcon,
    BoostGemIcon,
    ChatIcon,
    cl,
    GroupPlusIcon,
    icon,
    IconType,
    LinkIcon,
    PencilIcon,
    PhoneCallIcon,
    PlusLargeIcon,
    ReactionIcon,
    SettingsIcon,
    UserPlusIcon,
} from "./common";
import { openChannelNotifications, openServerNotifications } from "./server/Notifications";
import { Icon, LabelledButton } from "./ui";

// Discord's menus already become sheets with css. This sorts what's inside of them like the real app does.
// Everything that the real app doesn't have, like items of other plugins, goes above the last group

type Item = ReactElement<any>;

const LAYOUTS: Record<string, string[][]> = {
    message: [
        ["edit", "reply", "forward", "thread"],
        [
            "jump",
            "copy-text",
            "mark-unread",
            "reactions",
            "publish",
            "pin",
            "bookmark",
            "reminder",
            "apps",
            "copy-link",
            "devmode-copy-id",
        ],
        ["remove-reactions", "report", "delete"],
    ],
    "user-context": [
        ["user-profile", "call", "message-user", "mention"],
        ["mark-channel-read", "pin-dm", "favorite-channel", "mute-channel", "unmute-channel"],
        ["vc-dm-bubbles-pop", "vc-dm-bubbles-toggle"],
        ["add-friend-nickname", "note", "invite-to-server", "apps"],
        ["close-dm", "remove-friend", "ignore", "block", "report"],
    ],
    "channel-attach": [
        ["poll", "thread", "apps", "scheduled_message", "vc-dm-bubbles-pop"],
        [],
    ],
    "gdm-context": [
        ["mark-channel-read", "favorite-channel", "mute-channel", "unmute-channel"],
        ["change-icon", "edit-group", "invites"],
        ["leave-channel"],
    ],
    "channel-context": [
        ["mark-channel-read", "favorite-channel", "invite-people", "channel-copy-link"],
        ["mute-channel", "unmute-channel", "channel-notifications"],
        ["edit-channel", "clone-channel", "create-text-channel", "create-voice-channel"],
        ["delete-channel"],
    ],
    "guild-context": [
        ["mark-guild-read", "invite-people"],
        [
            "mute-guild",
            "unmute-guild",
            "guild-notifications",
            "hide-muted-channels",
            "opt-into-all-channels",
        ],
        ["guild-settings", "create-channel", "create-category", "create-event"],
        ["change-nickname", "privacy"],
        ["report-raid", "report", "leave-guild"],
    ],
    "guild-header-popout": [
        ["vc-mobile-read"],
        ["create-channel", "create-category", "create-event"],
        [
            "change-nickname",
            "use-server-theme",
            "guild-tag",
            "opt-into-all-channels",
            "hide-muted-channels",
            "privacy",
        ],
        ["report-raid", "report", "leave", "leave-guild"],
        ["devmode-copy-id"],
    ],
};

// For the items that only have one in the real app
const ICONS: Record<string, IconType> = {
    apps: icon("RobotIcon"),
    reminder: icon("ClockIcon"),
    "user-profile": icon("UserCircleIcon"),
    call: PhoneCallIcon,
    "mark-channel-read": icon("ChatCheckIcon"),
    "pin-dm": icon("PinIcon"),
    "favorite-channel": icon("StarIcon"),
    "mute-channel": BellSlashIcon,
    "unmute-channel": BellIcon,
    "channel-notifications": BellIcon,
    "vc-dm-bubbles-pop": ChatIcon,
    "vc-dm-bubbles-toggle": icon("ChatPlusIcon"),
    "add-friend-nickname": PencilIcon,
    note: icon("PaperIcon"),
    "pin-channel": icon("PinIcon"),
    "move-to": icon("FolderIcon"),
    "invite-to-server": GroupPlusIcon,
    "invite-people": UserPlusIcon,
    invites: LinkIcon,
    "edit-group": PencilIcon,
    "leave-channel": icon("UserMinusIcon"),
    "close-dm": icon("UserMinusIcon"),
    "remove-friend": icon("UserMinusIcon"),
    ignore: icon("EyeSlashIcon"),
    block: icon("DenyIcon"),
    report: icon("FlagIcon"),
    "channel-copy-link": LinkIcon,
    "edit-channel": SettingsIcon,
    "clone-channel": icon("CopyIcon"),
    "create-text-channel": PlusLargeIcon,
    "create-voice-channel": PlusLargeIcon,
    "delete-channel": icon("TrashIcon"),
};
const MENUS_WITHOUT_ICONS = ["guild-header-popout", "guild-context"];

const MAX_QUICK_REACTIONS = 5;

// Not part of the real app, or shown as a button in the header instead
const HIDDEN = new Set([
    "add-reaction",
    "tts",
    "application-directory",
    "premium-subscribe",
    "channel-attach/upload-file",
    "guild-header-popout/invite-people",
    "guild-header-popout/settings",
    "guild-header-popout/notifications",
]);

function flatten(children: any): Item[] {
    if (Array.isArray(children)) return children.flatMap(flatten);
    if (!children?.props || children.type === Menu.MenuSeparator) return [];
    // Groups and fragments
    if (!children.props.id && children.props.children) return flatten(children.props.children);
    return [children];
}

function openSubmenu(label: string, children: any) {
    const { body } = document;
    const event = new MouseEvent("contextmenu");
    // It appears at the bottom of the screen, no matter where this is
    Object.defineProperties(event, { target: { value: body }, currentTarget: { value: body } });

    // The menu that this is called from closes first
    setTimeout(() =>
        ContextMenuApi.openContextMenu(event as any, () => (
            <Menu.Menu
                navId="vc-mobile-submenu"
                aria-label={label}
                onClose={ContextMenuApi.closeContextMenu}
            >
                <Menu.MenuGroup>{children}</Menu.MenuGroup>
            </Menu.Menu>
        )),
    );
}

// Items with a submenu open it instead of doing something by themselves
function toRow(item: Item, hasIcons: boolean): Item {
    if (hasIcons && item.type === Menu.MenuItem && !item.props.icon && !item.props.iconLeft)
        item = <Menu.MenuItem key={item.key} {...item.props} icon={ICONS[item.props.id]} />;
    const { children, renderSubmenu, label, ...props } = item.props;
    if (item.type !== Menu.MenuItem || (!children && !renderSubmenu)) return item;

    return (
        <Menu.MenuItem
            {...(props as any)}
            key={item.key}
            label={label}
            action={() => openSubmenu(label, children ?? renderSubmenu())}
        />
    );
}

// Items that lead to one of our screens instead
const ACTIONS: Record<string, (props: any) => void> = {
    "guild-notifications": ({ guild }) => openServerNotifications(guild.id),
    "channel-notifications": ({ channel }) => openChannelNotifications(channel.id),
};

const withAction = (item: Item, props: any): Item =>
    item.props.id in ACTIONS ? (
        <Menu.MenuItem
            key={item.key}
            id={item.props.id}
            label={item.props.label}
            action={() => ACTIONS[item.props.id](props)}
        />
    ) : (
        item
    );

// Something other than an item. Discord passes a function that closes the menu
const renderCustom = (id: string, render: (close: () => void) => ReactElement) => (
    <Menu.MenuControlItem
        key={id}
        id={id}
        control={({ onClose }) => <ErrorBoundary noop>{render(onClose)}</ErrorBoundary>}
    />
);

function getEmoji({ emojiId, animated, src }: { emojiId?: string; animated: boolean; src?: string }) {
    return emojiId ? IconUtils.getEmojiURL({ id: emojiId, animated, size: 48 }) : src;
}

function QuickReactions({ item, close }: { item: Item; close(): void }) {
    const reactions = flatten(item.props.children).filter(
        ({ props }) => props.leadingAccessory?.type === "emoji",
    );
    return (
        <div className={cl("reactions")}>
            {reactions.slice(0, MAX_QUICK_REACTIONS).map(({ props }) => (
                <button
                    key={props.id}
                    aria-label={props.label}
                    onClick={e => {
                        props.action(e);
                        close();
                    }}
                >
                    <img src={getEmoji(props.leadingAccessory)} alt="" />
                </button>
            ))}
            <button
                aria-label="Add Reaction"
                onClick={e => {
                    item.props.action(e);
                    close();
                }}
            >
                <Icon as={ReactionIcon} />
            </button>
        </div>
    );
}

function Counts({ guildId }: { guildId: string }) {
    const [online, members] = useStateFromStores(
        [GuildMemberCountStore],
        () => [
            GuildMemberCountStore.getOnlineCount(guildId),
            GuildMemberCountStore.getMemberCount(guildId),
        ],
        [guildId],
        (a, b) => a[0] === b[0] && a[1] === b[1],
    );
    return (
        <div className={cl("counts")}>
            <span data-online>{online?.toLocaleString() ?? "—"} Online</span>
            <span>{members?.toLocaleString() ?? "—"} Members</span>
        </div>
    );
}

function ServerHeader({
    guild,
    items,
    close,
}: {
    guild: Guild;
    items: Item[];
    close(): void;
}) {
    const iconUrl = IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, size: 128 });
    const banner = IconUtils.getGuildBannerURL(guild as any, false);
    const buttons = [
        { id: "premium-subscribe", label: "Boost", icon: BoostGemIcon },
        { id: "invite-people", label: "Invite", icon: UserPlusIcon },
        {
            id: "notifications",
            label: "Notifications",
            icon: BellIcon,
            action: () => openServerNotifications(guild.id),
        },
        { id: "settings", label: "Settings", icon: SettingsIcon },
    ];

    return (
        <div className={cl("server")}>
            {guild.banner && banner && <img className={cl("server-banner")} src={banner} alt="" />}
            {iconUrl ? (
                <img className={cl("server-icon")} src={iconUrl} alt="" />
            ) : (
                <div className={cl("server-icon")}>{getGuildAcronym(guild)}</div>
            )}
            <h2>{guild.name}</h2>
            {guild.description && <p>{guild.description}</p>}
            <Counts guildId={guild.id} />
            <div className={cl("labelled-buttons")}>
                {buttons.map(({ id, label, icon, action }) => {
                    const item = items.find(({ props }) => props.id === id);
                    return (
                        item && (
                            <LabelledButton
                                key={id}
                                icon={icon}
                                label={label}
                                onClick={() => {
                                    (action ?? item.props.action)();
                                    close();
                                }}
                            />
                        )
                    );
                })}
            </div>
        </div>
    );
}

export const sortMenu: GlobalContextMenuPatchCallback = (navId, children, props) => {
    const layout = LAYOUTS[navId];
    if (!layout) {
        if (navId === "vc-mobile-submenu") return;
        const items = children.map(child => child && toRow(child as Item, false));
        children.splice(0, children.length, ...items);
        return;
    }

    const items = flatten(children);
    const hasIcons = !MENUS_WITHOUT_ICONS.includes(navId);
    const guild = getCurrentGuild();
    const groups: Item[][] = [];

    if (navId === "channel-attach" && items.some(item => item.props.id === "upload-file")) {
        groups.push([
            renderCustom("vc-mobile-files", close => (
                <FilePickers channel={props.channel} close={close} />
            )),
        ]);
    }
    if (navId === "message") {
        const addReaction = items.find(item => item.props.id === "add-reaction");
        if (addReaction)
            groups.push([
                renderCustom("vc-mobile-reactions", close => (
                    <QuickReactions item={addReaction} close={close} />
                )),
            ]);
    }
    if (navId === "guild-header-popout" && guild) {
        groups.push([
            renderCustom("vc-mobile-server", close => (
                <ServerHeader guild={guild} items={items} close={close} />
            )),
        ]);
        items.push(
            <Menu.MenuItem
                key="vc-mobile-read"
                id="vc-mobile-read"
                label="Mark As Read"
                disabled={!GuildReadStateStore.hasUnread(guild.id)}
                action={() => ackGuild(guild.id)}
            />,
        );
    }

    const headerCount = groups.length;
    const shown = items
        .filter(({ props: { id } }) => !HIDDEN.has(id) && !HIDDEN.has(`${navId}/${id}`))
        .map(item => withAction(item, props));
    const known = new Set(layout.flat());
    for (const ids of layout)
        groups.push(
            ids.flatMap(id => shown.filter(item => item.props.id === id)).map(item => toRow(item, hasIcons)),
        );
    const others = shown.filter(item => !known.has(item.props.id)).map(item => toRow(item, hasIcons));
    groups.splice(headerCount + layout.length - 1, 0, others);

    children.splice(
        0,
        children.length,
        ...groups
            .filter(group => group.length)
            .map((group, i) => <Menu.MenuGroup key={i}>{group}</Menu.MenuGroup>),
    );
};
