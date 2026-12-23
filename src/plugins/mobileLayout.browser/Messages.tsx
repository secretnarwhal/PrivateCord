/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { describeMessage } from "@plugins/dmBubbles.browser/describeMessage";
import { debounce } from "@shared/debounce";
import { openUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { Activity, Channel, Message, User } from "@vencord/discord-types";
import { ActivityType } from "@vencord/discord-types/enums";
import { findByCodeLazy, findByPropsLazy, findComponentByCodeLazy } from "@webpack";
import {
    Avatar,
    Constants,
    FluxDispatcher,
    IconUtils,
    lodash,
    NavigationRouter,
    PresenceStore,
    ReadStateStore,
    RelationshipStore,
    RestAPI,
    SnowflakeUtils,
    TypingStore,
    useEffect,
    UserStore,
    useStateFromStores,
} from "@webpack/common";
import { ReactElement, ReactNode } from "react";

import { cl, MagnifyingGlassIcon, PlusLargeIcon } from "./common";

const MessagePreviewStore = findByPropsLazy("isLocalFetchNeeded", "isLatest");
const openQuickSwitcher = findByCodeLazy('"KEYBIND"', '"QUICKSWITCHER_SHOW"') as () => void;
const NewMessageButton = findComponentByCodeLazy<any>(
    "subscribeToGlobalHotkey:",
    'variant:"primary"',
    "buttonRef:",
);

const MAX_CARDS = 12;
const PREVIEWS_PER_REQUEST = 30;

const getName = (user: User) =>
    RelationshipStore.getNickname(user.id) ?? user.globalName ?? user.username;

// ---- Previews ----

const wantedPreviews = new Set<string>();

// Discord's website has everything for previews except for this
const fetchPreviews = debounce(async () => {
    const ids = [...wantedPreviews];
    wantedPreviews.clear();

    for (const channelIds of lodash.chunk(ids, PREVIEWS_PER_REQUEST)) {
        try {
            const { body } = await RestAPI.post({
                url: Constants.Endpoints.MESSAGE_PREVIEWS,
                body: { channel_ids: channelIds },
            });
            FluxDispatcher.dispatch({
                type: "MESSAGE_PREVIEWS_LOADED",
                guildId: null,
                messages: body,
            });
        } catch (e) {
            new Logger("MobileLayout").error("Failed to load message previews", e);
        }
    }
}, 100);

export function Preview({ channel, original }: { channel: Channel; original: ReactNode }) {
    const [message, isLatest] = useStateFromStores(
        [MessagePreviewStore as any],
        (): [Message | null, boolean] => [
            MessagePreviewStore.message(null, channel.id),
            MessagePreviewStore.isLatest(null, channel.id),
        ],
        [channel.id],
        lodash.isEqual,
    );
    const isTyping = useStateFromStores([TypingStore], () =>
        Object.keys(TypingStore.getTypingUsers(channel.id)).some(
            id => id !== UserStore.getCurrentUser()?.id,
        ),
    );

    useEffect(() => {
        if (isLatest) return;
        wantedPreviews.add(channel.id);
        fetchPreviews();
    }, [isLatest]);

    if (isTyping) return <div className={cl("preview")}>Typing…</div>;
    if (!message) return original;

    const author =
        message.author.id === UserStore.getCurrentUser().id
            ? "You"
            : getName(UserStore.getUser(message.author.id) ?? message.author);
    return (
        <div className={cl("preview")}>
            {author}: {describeMessage(message)}
        </div>
    );
}

function formatAge(timestamp: number) {
    const minutes = (Date.now() - timestamp) / 60_000;
    if (minutes < 60) return `${Math.max(1, Math.floor(minutes))}m`;
    if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
    const days = Math.floor(minutes / 60 / 24);
    if (days < 30) return `${days}d`;
    if (days < 365) return `${Math.floor(days / 30)}mo`;
    return `${Math.floor(days / 365)}y`;
}

export function LastActive({ channel }: { channel: Channel }) {
    const messageId = useStateFromStores([ReadStateStore], () =>
        ReadStateStore.lastMessageId(channel.id),
    );
    return (
        <span className={cl("time")}>
            {formatAge(SnowflakeUtils.extractTimestamp(messageId ?? channel.id))}
        </span>
    );
}

// ---- What friends are up to ----

const VERBS: Partial<Record<ActivityType, string>> = {
    [ActivityType.PLAYING]: "Playing",
    [ActivityType.STREAMING]: "Streaming",
    [ActivityType.LISTENING]: "Listening to",
    [ActivityType.WATCHING]: "Watching",
    [ActivityType.COMPETING]: "Competing in",
};

function describeActivities(activities: Activity[]) {
    const activity = activities.find(a => VERBS[a.type]);
    if (activity) return `${VERBS[activity.type]} ${activity.name}`;
    return activities.find(a => a.type === ActivityType.CUSTOM_STATUS)?.state;
}

const useActiveFriends = () =>
    useStateFromStores(
        [PresenceStore, RelationshipStore],
        () =>
            lodash
                .sortBy(
                    RelationshipStore.getFriendIDs().flatMap(id => {
                        const activities = PresenceStore.getActivities(id);
                        const text = describeActivities(activities);
                        return text ? [{ id, text, isIdle: !activities.some(a => VERBS[a.type]) }] : [];
                    }),
                    "isIdle",
                )
                .slice(0, MAX_CARDS),
        [],
        lodash.isEqual,
    );

function FriendCard({ id, text }: { id: string; text: string }) {
    const user = useStateFromStores([UserStore], () => UserStore.getUser(id));
    const status = useStateFromStores([PresenceStore], () => PresenceStore.getStatus(id));
    if (!user) return null;

    return (
        <button className={cl("card")} onClick={() => openUserProfile(id)}>
            <Avatar
                src={IconUtils.getUserAvatarURL(user, false, 96)}
                size="SIZE_48"
                status={status}
                aria-hidden
            />
            <div className={cl("card-text")}>
                <div className={cl("card-name")}>{getName(user)}</div>
                <div className={cl("card-status")}>{text}</div>
            </div>
        </button>
    );
}

// Everything above the DMs. The rest of the links live on the You screen
export function useRows(rows: ReactElement[]) {
    const friends = useActiveFriends();
    const kept = rows.filter(row => row?.key === "message-requests");
    if (!friends.length) return kept;

    return [
        <li key="vc-mobile-cards" className={cl("cards")}>
            {friends.map(friend => (
                <FriendCard key={friend.id} {...friend} />
            ))}
        </li>,
        ...kept,
    ];
}

// ---- Header ----

const UserPlusIcon = () => (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor">
        <circle cx="10" cy="7" r="5" />
        <path d="M10 14c-4.7 0-8 2.6-8 6.4 0 .9.7 1.6 1.6 1.6h9.2a6.5 6.5 0 0 1 .6-7.6 11 11 0 0 0-3.4-.4ZM18 14a1 1 0 0 1 1 1v2h2a1 1 0 1 1 0 2h-2v2a1 1 0 1 1-2 0v-2h-2a1 1 0 1 1 0-2h2v-2a1 1 0 0 1 1-1Z" />
    </svg>
);

function addFriends() {
    FluxDispatcher.dispatch({ type: "FRIENDS_SET_SECTION", section: "ADD_FRIEND" });
    NavigationRouter.transitionTo("/channels/@me");
    FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_CLOSE" });
}

export const MessagesHeader = () => (
    <header className={cl("messages-header")}>
        <h1>Messages</h1>
        <div className={cl("actions")}>
            <button className={cl("action")} aria-label="Search" onClick={() => openQuickSwitcher()}>
                <MagnifyingGlassIcon width={20} height={20} size="custom" color="currentColor" />
            </button>
            <button className={cl("action", "action-wide")} onClick={addFriends}>
                <UserPlusIcon />
                Add Friends
            </button>
            <NewMessageButton text="" size="sm" icon={PlusLargeIcon} />
        </div>
    </header>
);
