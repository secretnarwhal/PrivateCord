/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { describeMessage } from "@plugins/dmBubbles.browser/describeMessage";
import { debounce } from "@shared/debounce";
import { openUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { Activity, Channel, Message } from "@vencord/discord-types";
import { ActivityType } from "@vencord/discord-types/enums";
import { findByPropsLazy } from "@webpack";
import {
    Avatar,
    Constants,
    FluxDispatcher,
    lodash,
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

import { openSearch } from "./ChannelDetails";
import {
    cl,
    formatAge,
    getAvatar,
    getName,
    MagnifyingGlassIcon,
    PlusLargeIcon,
    UserPlusIcon,
} from "./common";
import { openAddFriends, openNewMessage } from "./Friends";
import { ActivityCardsDisabled, MessagePreviews } from "./settings/stored";
import { Button, Icon } from "./ui";

const MessagePreviewStore = findByPropsLazy("isLocalFetchNeeded", "isLatest");

const MAX_CARDS = 12;
const PREVIEWS_PER_REQUEST = 30;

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

    const mode = MessagePreviews.useSetting();
    const isUnread = useStateFromStores([ReadStateStore], () => ReadStateStore.hasUnread(channel.id));

    if (isTyping) return <div className={cl("preview")}>Typing…</div>;
    if (mode === "none" || (mode === "unreads" && !isUnread)) return original;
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
                src={getAvatar(user)}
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
    const isDisabled = ActivityCardsDisabled.useSetting();
    const kept = rows.filter(row => row?.key === "message-requests");
    if (!friends.length || isDisabled) return kept;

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

export const MessagesHeader = () => (
    <header className={cl("messages-header")}>
        <h1>Messages</h1>
        <div className={cl("actions")}>
            <Button size="sm" onClick={() => openSearch()} aria-label="Search">
                <Icon as={MagnifyingGlassIcon} size={16} />
            </Button>
            <Button size="sm" icon={UserPlusIcon} onClick={openAddFriends}>
                Add Friends
            </Button>
            <Button size="sm" variant="primary" onClick={openNewMessage} aria-label="New Message">
                <Icon as={PlusLargeIcon} size={16} />
            </Button>
        </div>
    </header>
);
