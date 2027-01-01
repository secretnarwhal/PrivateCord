/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openUserProfile } from "@utils/discord";
import { User } from "@vencord/discord-types";
import { ChannelType, RelationshipType } from "@vencord/discord-types/enums";
import { findStoreLazy } from "@webpack";
import {
    ChannelActionCreators,
    ChannelStore,
    lodash,
    PresenceStore,
    RelationshipStore,
    showToast,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";
import { ReactNode } from "react";

import {
    AtIcon,
    ChatIcon,
    CheckmarkLargeIcon,
    cl,
    closeHome,
    FriendsIcon,
    getName,
    GroupPlusIcon,
    RelationshipActions,
    UserPlusIcon,
    XLargeIcon,
} from "./common";
import { closeOverlay, closeOverlays, openScreen } from "./overlays";
import {
    BackButton,
    Button,
    Empty,
    Group,
    Icon,
    IconButton,
    Row,
    Screen,
    SearchInput,
    Tabs,
    UserAvatar,
} from "./ui";

const PrivateChannelSortStore = findStoreLazy("PrivateChannelSortStore");

const MAX_INCOMING_SHOWN = 3;
const MAX_GROUP_MEMBERS = 9;

const context = { location: "Friends" };

export const useRelationships = (type: RelationshipType) =>
    useStateFromStores(
        [RelationshipStore, UserStore],
        () =>
            [...RelationshipStore.getMutableRelationships()]
                .filter(([, t]) => t === type)
                .map(([id]) => UserStore.getUser(id))
                .filter(Boolean),
        [type],
        lodash.isEqual,
    );

const matches = (user: User, query: string) =>
    [getName(user), user.username].some(name => name.toLowerCase().includes(query.toLowerCase()));

function openChat(userIds: string[]) {
    closeOverlays();
    ChannelActionCreators.openPrivateChannel({ recipientIds: userIds });
    closeHome();
}

function UserRow({
    user,
    subLabel = user.username,
    trailing,
    onClick,
}: {
    user: User;
    subLabel?: ReactNode;
    trailing?: ReactNode;
    onClick(): void;
}) {
    return (
        <Row
            icon={<UserAvatar user={user} />}
            label={getName(user)}
            subLabel={subLabel}
            trailing={trailing}
            onClick={onClick}
        />
    );
}

// ---- Friends ----

export const openFriends = () => openScreen(<Friends />);

const isOnline = (user: User) => PresenceStore.getStatus(user.id) !== "offline";

function Friends() {
    const [query, setQuery] = useState("");
    const friends = useRelationships(RelationshipType.FRIEND);
    const incoming = useRelationships(RelationshipType.INCOMING_REQUEST).length;
    const outgoing = useRelationships(RelationshipType.OUTGOING_REQUEST).length;
    const [online, offline] = useStateFromStores(
        [PresenceStore],
        () =>
            lodash.partition(
                lodash.sortBy(
                    friends.filter(friend => matches(friend, query)),
                    friend => getName(friend).toLowerCase(),
                ),
                isOnline,
            ),
        [friends, query],
        lodash.isEqual,
    );

    const renderFriend = (friend: User) => (
        <UserRow
            key={friend.id}
            user={friend}
            onClick={() => openUserProfile(friend.id)}
            trailing={
                <div onClick={e => e.stopPropagation()}>
                    <IconButton
                        icon={ChatIcon}
                        label="Message"
                        onClick={() => openChat([friend.id])}
                    />
                </div>
            }
        />
    );

    return (
        <Screen
            title="Friends"
            trailing={
                <IconButton icon={UserPlusIcon} label="Add Friends" onClick={openAddFriends} />
            }
            header={
                friends.length > 0 && (
                    <div className={cl("screen-search")}>
                        <SearchInput value={query} onChange={setQuery} />
                    </div>
                )
            }
        >
            <Group>
                <Row
                    icon={<Icon as={FriendsIcon} />}
                    label="Friend Requests"
                    subLabel={`${incoming} received  •  ${outgoing} sent`}
                    hasArrow
                    onClick={openRequests}
                />
            </Group>
            {online.length > 0 && (
                <Group title={`Online — ${online.length}`}>{online.map(renderFriend)}</Group>
            )}
            {offline.length > 0 && (
                <Group title={`Offline — ${offline.length}`}>{offline.map(renderFriend)}</Group>
            )}
            {!friends.length && (
                <Empty title="Wumpus is waiting on friends. You don’t have to though!">
                    <Button size="lg" variant="primary" onClick={openAddFriends}>
                        Add Friends
                    </Button>
                </Empty>
            )}
        </Screen>
    );
}

// ---- Requests ----

export const openRequests = () => openScreen(<Requests />);

const IncomingRequest = ({ user }: { user: User }) => (
    <UserRow
        user={user}
        onClick={() => openUserProfile(user.id)}
        trailing={
            <div className={cl("row-buttons")} onClick={e => e.stopPropagation()}>
                <IconButton
                    icon={CheckmarkLargeIcon}
                    label="Accept"
                    onClick={() =>
                        RelationshipActions.acceptFriendRequest({ userId: user.id, context })
                    }
                />
                <IconButton
                    icon={XLargeIcon}
                    label="Ignore"
                    onClick={() => RelationshipActions.cancelFriendRequest(user.id, context)}
                />
            </div>
        }
    />
);

function Requests() {
    const [tab, setTab] = useState<"received" | "sent">("received");
    const incoming = useRelationships(RelationshipType.INCOMING_REQUEST);
    const outgoing = useRelationships(RelationshipType.OUTGOING_REQUEST);
    const users = tab === "received" ? incoming : outgoing;

    return (
        <Screen
            title="Friend Requests"
            header={
                <Tabs
                    isSegmented
                    selected={tab}
                    onSelect={setTab}
                    tabs={[
                        { id: "received", label: "Received" },
                        { id: "sent", label: "Sent" },
                    ]}
                />
            }
        >
            {users.length ? (
                <Group>
                    {users.map(user =>
                        tab === "received" ? (
                            <IncomingRequest key={user.id} user={user} />
                        ) : (
                            <UserRow
                                key={user.id}
                                user={user}
                                onClick={() => openUserProfile(user.id)}
                                trailing={
                                    <div onClick={e => e.stopPropagation()}>
                                        <IconButton
                                            icon={XLargeIcon}
                                            label="Cancel"
                                            onClick={() =>
                                                RelationshipActions.cancelFriendRequest(
                                                    user.id,
                                                    context,
                                                )
                                            }
                                        />
                                    </div>
                                }
                            />
                        ),
                    )}
                </Group>
            ) : (
                <Empty
                    title={tab === "received" ? "No friend requests" : "No requests sent"}
                    text="Add people by their username to start chatting."
                >
                    <Button size="lg" variant="primary" onClick={openAddFriends}>
                        Add Friends
                    </Button>
                </Empty>
            )}
        </Screen>
    );
}

// ---- Add friends ----

export const openAddFriends = () => openScreen(<AddFriends />);

function AddFriends() {
    const incoming = useRelationships(RelationshipType.INCOMING_REQUEST);

    return (
        <Screen title="Add Friends">
            <Group>
                <Row
                    icon={<Icon as={AtIcon} />}
                    label="Add by Username"
                    hasArrow
                    onClick={() => openScreen(<AddByUsername />)}
                />
            </Group>
            {incoming.length > 0 && (
                <Group
                    title="Incoming Friend Requests"
                    trailing={
                        incoming.length > MAX_INCOMING_SHOWN && (
                            <button onClick={openRequests}>View All</button>
                        )
                    }
                >
                    {incoming.slice(0, MAX_INCOMING_SHOWN).map(user => (
                        <IncomingRequest key={user.id} user={user} />
                    ))}
                </Group>
            )}
        </Screen>
    );
}

function AddByUsername() {
    const [username, setUsername] = useState("");
    const [isSending, setSending] = useState(false);
    const { username: ownUsername } = UserStore.getCurrentUser();

    async function send() {
        setSending(true);
        try {
            await RelationshipActions.sendRequest({ discordTag: username.trim(), context });
            showToast({ text: `Friend request sent to ${username.trim()}`, variant: "success" });
            closeOverlay();
        } catch {
            // Discord already explains what went wrong
        }
        setSending(false);
    }

    return (
        <Screen
            title="Add by Username"
            footer={
                <Button
                    size="lg"
                    variant="primary"
                    disabled={!username.trim() || isSending}
                    onClick={send}
                >
                    Send Friend Request
                </Button>
            }
        >
            <form
                className={cl("form")}
                onSubmit={e => {
                    e.preventDefault();
                    if (username.trim()) send();
                }}
            >
                <label>
                    Who would you like to add as a friend?
                    <input
                        autoFocus
                        autoCapitalize="none"
                        autoComplete="off"
                        placeholder="Enter a username"

                        value={username}
                        onChange={e => setUsername(e.currentTarget.value)}
                    />
                </label>
                <p>
                    By the way, your username is <b>{ownUsername}</b>.
                </p>
            </form>
        </Screen>
    );
}

// ---- New message ----

export const openNewMessage = () => openScreen(<NewMessage />);

function getSuggested() {
    const recent = (PrivateChannelSortStore.getPrivateChannelIds() as string[]).flatMap(id => {
        const channel = ChannelStore.getChannel(id);
        return channel?.type === ChannelType.DM ? channel.recipients : [];
    });
    return lodash
        .uniq([...recent, ...RelationshipStore.getFriendIDs()])
        .map(id => UserStore.getUser(id))
        .filter(user => user && !user.bot);
}

function NewMessage() {
    const [query, setQuery] = useState("");
    const [isGroup, setGroup] = useState(false);
    const [selected, setSelected] = useState<string[]>([]);
    const [users] = useState(getSuggested);

    function toggle(userId: string) {
        if (selected.includes(userId)) setSelected(selected.filter(id => id !== userId));
        else if (selected.length < MAX_GROUP_MEMBERS) setSelected([...selected, userId]);
        setQuery("");
    }

    const remaining = MAX_GROUP_MEMBERS - selected.length;
    return (
        <Screen
            header={
                <>
                    <header className={cl("screen-header")}>
                        <BackButton />
                        <h1>
                            {isGroup ? "New Group" : "New Message"}
                            {isGroup && (
                                <small>
                                    {remaining
                                        ? `You can add ${remaining} more friend${remaining === 1 ? "" : "s"}.`
                                        : "You can't add any more friends."}
                                </small>
                            )}
                        </h1>
                    </header>
                    <label className={cl("recipients")}>
                        To:
                        {selected.map(id => (
                            <button key={id} onClick={() => toggle(id)}>
                                {getName(UserStore.getUser(id))}
                            </button>
                        ))}
                        <input
                            value={query}
                            placeholder={selected.length ? "" : "Search"}
                            autoCapitalize="none"
                            onChange={e => setQuery(e.currentTarget.value)}
                        />
                    </label>
                </>
            }
            footer={
                isGroup &&
                selected.length > 0 && (
                    <Button size="lg" variant="primary" onClick={() => openChat(selected)}>
                        {selected.length > 1 ? "Create Group" : "Message"}
                    </Button>
                )
            }
        >
            {!isGroup && !query && (
                <Group>
                    <Row
                        icon={<Icon as={GroupPlusIcon} />}
                        label="New Group"
                        hasArrow
                        onClick={() => setGroup(true)}
                    />
                    <Row
                        icon={<Icon as={UserPlusIcon} />}
                        label="Add a Friend"
                        hasArrow
                        onClick={openAddFriends}
                    />
                </Group>
            )}
            {users.length ? (
                <Group title="Suggested">
                    {users
                        .filter(user => matches(user, query))
                        .map(user => (
                            <Row
                                key={user.id}
                                icon={<UserAvatar user={user} />}
                                label={getName(user)}
                                subLabel={user.username}
                                isSelected={isGroup ? selected.includes(user.id) : undefined}
                                onClick={() => (isGroup ? toggle(user.id) : openChat([user.id]))}
                            />
                        ))}
                </Group>
            ) : (
                <Empty
                    title="No one's around to play with Wumpus."
                    text="Add some friends to start chatting, playing games, and more!"
                >
                    <Button size="lg" variant="primary" onClick={openAddFriends}>
                        Add Friends
                    </Button>
                </Empty>
            )}
        </Screen>
    );
}
