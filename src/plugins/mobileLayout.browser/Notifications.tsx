/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { describeMessage } from "@plugins/dmBubbles.browser/describeMessage";
import { Message, User } from "@vencord/discord-types";
import { RelationshipType } from "@vencord/discord-types/enums";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    ChannelStore,
    GuildStore,
    lodash,
    ReadStateStore,
    RelationshipStore,
    SnowflakeUtils,
    useEffect,
    UserStore,
    useStateFromStores,
} from "@webpack/common";
import { ReactNode } from "react";

import { cl, formatAge, getName, goTo, RelationshipActions } from "./common";
import { openRequests } from "./Friends";
import { openScreen } from "./overlays";
import { Button, Empty, Screen, UserAvatar } from "./ui";

const RecentMentionsStore = findStoreLazy("RecentMentionsStore");
const MentionActions = findByPropsLazy("fetchRecentMentions") as {
    fetchRecentMentions(options: { before?: string }): void;
};

const context = { location: "Notifications" };

export const openNotifications = () => openScreen(<Notifications />);

function Item({
    user,
    timestamp,
    isUnread,
    quote,
    actions,
    children,
    onClick,
}: {
    user: User;
    timestamp: number;
    isUnread: boolean;
    quote?: string;
    actions?: ReactNode;
    children: ReactNode;
    onClick(): void;
}) {
    return (
        <div className={cl("notification")} data-unread={isUnread || undefined} onClick={onClick}>
            <UserAvatar user={user} size="SIZE_40" hasStatus={false} />
            <div className={cl("notification-text")}>
                <p>{children}</p>
                {quote && <blockquote>{quote}</blockquote>}
                {actions && (
                    <div
                        className={cl("notification-actions")}
                        onClick={e => e.stopPropagation()}
                    >
                        {actions}
                    </div>
                )}
            </div>
            <time>{formatAge(timestamp)}</time>
        </div>
    );
}

function Mention({ message }: { message: Message }) {
    const channel = ChannelStore.getChannel(message.channel_id);
    if (!channel) return null;

    const place = channel.guild_id
        ? `#${channel.name} in ${GuildStore.getGuild(channel.guild_id)?.name}`
        : channel.name || "a direct message";
    const lastRead = ReadStateStore.ackMessageId(channel.id);
    return (
        <Item
            user={message.author}
            timestamp={+message.timestamp}
            isUnread={!!lastRead && SnowflakeUtils.compare(message.id, lastRead) > 0}
            quote={describeMessage(message)}
            onClick={() =>
                goTo(`/channels/${channel.guild_id ?? "@me"}/${channel.id}/${message.id}`)
            }
        >
            <b>{getName(message.author)}</b>{" "}
            {message.messageReference ? "replied to you" : "mentioned you"} in <b>{place}</b>
        </Item>
    );
}

function Notifications() {
    const mentions = useStateFromStores(
        [RecentMentionsStore as any],
        () => (RecentMentionsStore.getMentions() ?? []) as Message[],
    );
    const isLoading = useStateFromStores([RecentMentionsStore as any], () =>
        RecentMentionsStore.loading,
    );
    const hasMore = useStateFromStores([RecentMentionsStore as any], () =>
        RecentMentionsStore.hasMore,
    );
    const requests = useStateFromStores(
        [RelationshipStore, UserStore],
        () =>
            [...RelationshipStore.getMutableRelationships()]
                .filter(([, type]) => type === RelationshipType.INCOMING_REQUEST)
                .map(([id]) => UserStore.getUser(id))
                .filter(Boolean),
        [],
        lodash.isEqual,
    );

    useEffect(() => void MentionActions.fetchRecentMentions({}), []);

    const items = [
        ...requests.map(user => ({
            time: Date.parse(RelationshipStore.getSince(user.id)),
            element: (
                <Item
                    key={user.id}
                    user={user}
                    timestamp={Date.parse(RelationshipStore.getSince(user.id))}
                    isUnread
                    onClick={openRequests}
                    actions={
                        <>
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() =>
                                    RelationshipActions.acceptFriendRequest({
                                        userId: user.id,
                                        context,
                                    })
                                }
                            >
                                Accept
                            </Button>
                            <Button
                                size="sm"
                                onClick={() =>
                                    RelationshipActions.cancelFriendRequest(user.id, context)
                                }
                            >
                                Ignore
                            </Button>
                        </>
                    }
                >
                    <b>{getName(user)}</b> sent you a friend request
                </Item>
            ),
        })),
        ...mentions.map(message => ({
            time: +message.timestamp,
            element: <Mention key={message.id} message={message} />,
        })),
    ];

    return (
        <Screen title="Notifications">
            {lodash.sortBy(items, item => -item.time).map(item => item.element)}
            {!items.length && !isLoading && (
                <Empty
                    title="Nothing here yet"
                    text="Come back for notifications on events, streams, and more."
                />
            )}
            {hasMore && mentions.length > 0 && (
                <Button
                    disabled={isLoading}
                    onClick={() =>
                        MentionActions.fetchRecentMentions({ before: mentions.at(-1)!.id })
                    }
                >
                    Show More
                </Button>
            )}
        </Screen>
    );
}
