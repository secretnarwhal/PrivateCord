/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { describeMessage } from "@plugins/dmBubbles.browser/describeMessage";
import { openImageModal, openUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { useAwaiter } from "@utils/react";
import { Channel, MessageJSON, User } from "@vencord/discord-types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    ChannelStore,
    Constants,
    GuildMemberStore,
    GuildStore,
    IconUtils,
    lodash,
    PresenceStore,
    RestAPI,
    showToast,
    useEffect,
    UserGuildSettingsStore,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";
import { ComponentProps, ReactNode } from "react";

import {
    BellIcon,
    BellSlashIcon,
    cl,
    FileIcon,
    formatAge,
    getName,
    goTo,
    LinkIcon,
    MagnifyingGlassIcon,
    SettingsIcon,
    TextIcon,
    ThreadIcon,
} from "./common";
import { closeOverlay, closeOverlays, openScreen, openSheet } from "./overlays";
import {
    BackButton,
    Empty,
    Group,
    Icon,
    IconButton,
    Row,
    Screen,
    SearchInput,
    Sheet,
    Tabs,
    UserAvatar,
} from "./ui";

const ChannelPinsStore = findStoreLazy("ChannelPinsStore");
const ActiveThreadsStore = findStoreLazy("ActiveThreadsStore");
const PrivateChannelSortStore = findStoreLazy("PrivateChannelSortStore");
const ChannelMemberStore = findStoreLazy("ChannelMemberStore");
const PinActions = findByPropsLazy("fetchPins", "ackPins") as {
    fetchPins(channelId: string): void;
};
const NotificationSettings = findByPropsLazy("updateChannelOverrideSettings") as {
    updateChannelOverrideSettings(options: object): void;
};

type Tab = "people" | "messages" | "members" | "media" | "pins" | "threads" | "links" | "files";

type AvatarSize = ComponentProps<typeof UserAvatar>["size"];

interface Context {
    guildId?: string;
    channelId?: string;
}

type SearchResult = MessageJSON & { timestamp: string };

const TAB_LABELS: Record<Tab, string> = {
    people: "People",
    messages: "Messages",
    members: "Members",
    media: "Media",
    pins: "Pins",
    threads: "Threads",
    links: "Links",
    files: "Files",
};

const MAX_MEMBERS = 200;
const SEARCH_DELAY_MS = 500;
const IMAGE = /\.(png|jpe?g|gif|webp|avif)$/i;
const URL_PATTERN = /https?:\/\/[^\s>)]+/;

export const openChannelDetails = (channelId: string, isSearching = false) =>
    openScreen(<ChannelDetails channelId={channelId} startsSearching={isSearching} />);

// Searches all DMs when there's no server
export const openSearch = (guildId?: string) => openScreen(<Search guildId={guildId} />);

// ---- Search ----

async function searchMessages({ guildId, channelId }: Context, query: Record<string, any>) {
    const { SEARCH_CHANNEL, SEARCH_GUILD, SEARCH_TABS_DMS } = Constants.Endpoints as any;
    try {
        if (!guildId && !channelId) {
            const messages = { sort_by: "timestamp", sort_order: "desc", limit: 25, ...query };
            const { body } = await RestAPI.post({
                url: SEARCH_TABS_DMS,
                body: { tabs: { messages }, include_nsfw: true },
            });
            return (body.tabs?.messages?.messages ?? []).flat() as SearchResult[];
        }

        const { body, status } = await RestAPI.get({
            url: channelId ? SEARCH_CHANNEL(channelId) : SEARCH_GUILD(guildId),
            query,
        });
        if (status === 202) showToast({ text: "Discord is still indexing. Try again in a moment" });
        return (body.messages ?? []).flat() as SearchResult[];
    } catch (e) {
        new Logger("MobileLayout").error("Failed to search", e);
        return [];
    }
}

function useSearch(context: Context, query: Record<string, any>) {
    const [messages, , isLoading] = useAwaiter(() => searchMessages(context, query), {
        fallbackValue: [] as SearchResult[],
        deps: [context.channelId, context.guildId, JSON.stringify(query)],
    });
    return { messages, isLoading };
}

function goToMessage(message: { id: string; channel_id: string }) {
    const channel = ChannelStore.getChannel(message.channel_id);
    goTo(`/channels/${channel?.guild_id ?? "@me"}/${message.channel_id}/${message.id}`);
}

const Nothing = ({ isLoading, title }: { isLoading?: boolean; title: string }) =>
    isLoading ? <div className={cl("spinner")} /> : <Empty title={title} />;

function MessageRow({ message }: { message: SearchResult }) {
    const user = UserStore.getUser(message.author.id);
    const image = message.attachments?.find(a => IMAGE.test(a.filename));
    return (
        <div className={cl("message")} onClick={() => goToMessage(message)}>
            {user && <UserAvatar user={user} size="SIZE_40" hasStatus={false} />}
            <div>
                <b>{user ? getName(user) : message.author.username}</b>
                <time>{formatAge(Date.parse(message.timestamp))}</time>
                <p>{describeMessage(message as any)}</p>
                {image && <img src={image.proxy_url} alt="" loading="lazy" />}
            </div>
        </div>
    );
}

interface ResultsProps {
    context: Context;
    query: Record<string, any>;
}

function MessageResults({ context, query }: ResultsProps) {
    const { messages, isLoading } = useSearch(context, query);
    if (!messages.length)
        return (
            <Nothing
                isLoading={isLoading}
                title="We searched far and wide. Unfortunately, no results were found."
            />
        );
    return messages.map(message => <MessageRow key={message.id} message={message} />);
}

function MediaResults({ context, query }: ResultsProps) {
    const { messages, isLoading } = useSearch(context, { ...query, has: ["image", "video"] });
    const media = messages.flatMap(({ attachments, embeds }) => [
        ...attachments.filter(a => a.width),
        ...embeds.flatMap((embed: any) => embed.image ?? embed.thumbnail ?? []),
    ]) as { url: string; proxy_url: string; filename?: string; width: number; height: number }[];
    if (!media.length) return <Nothing isLoading={isLoading} title="No media yet" />;

    return (
        <div className={cl("media")}>
            {media.map((item, i) => {
                const isImage = !item.filename || IMAGE.test(item.filename);
                const { url, width, height } = item;
                return isImage ? (
                    <img
                        key={i}
                        src={`${item.proxy_url}${item.proxy_url.includes("?") ? "&" : "?"}width=300&height=300`}
                        alt=""
                        loading="lazy"
                        onClick={() => openImageModal({ url, original: url, width, height })}
                    />
                ) : (
                    <video key={i} src={item.proxy_url} preload="metadata" controls />
                );
            })}
        </div>
    );
}

function LinkResults({ context, query }: ResultsProps) {
    const { messages, isLoading } = useSearch(context, { ...query, has: ["link"] });
    if (!messages.length) return <Nothing isLoading={isLoading} title="No links yet" />;

    return (
        <Group>
            {messages.map(message => {
                const link = URL_PATTERN.exec(message.content)?.[0] ?? message.embeds[0]?.url;
                const title = (message.embeds[0] as any)?.title ?? link;
                return (
                    <Row
                        key={message.id}
                        icon={<Icon as={LinkIcon} />}
                        label={title ?? "Link"}
                        subLabel={link}
                        onClick={() => goToMessage(message)}
                    />
                );
            })}
        </Group>
    );
}

function FileResults({ context, query }: ResultsProps) {
    const { messages, isLoading } = useSearch(context, { ...query, has: ["file"] });
    if (!messages.length) return <Nothing isLoading={isLoading} title="No files yet" />;

    return (
        <Group>
            {messages.flatMap(message =>
                message.attachments.map(attachment => (
                    <Row
                        key={attachment.id}
                        icon={<Icon as={FileIcon} />}
                        label={attachment.filename}
                        subLabel={`${Math.ceil(attachment.size / 1024).toLocaleString()} KB • ${formatAge(Date.parse(message.timestamp))}`}
                        onClick={() => goToMessage(message)}
                    />
                )),
            )}
        </Group>
    );
}

function People({ query }: { query: string }) {
    const channels = (PrivateChannelSortStore.getPrivateChannelIds() as string[])
        .map(id => ChannelStore.getChannel(id))
        .filter(
            channel => channel && getTitle(channel).toLowerCase().includes(query.toLowerCase()),
        );
    if (!channels.length) return <Empty title="No one goes by that name." />;

    return (
        <Group title={query ? undefined : "Recent"}>
            {channels.map(channel => (
                <Row
                    key={channel.id}
                    icon={<ChannelIcon channel={channel} />}
                    label={getTitle(channel)}
                    onClick={() => goTo(`/channels/@me/${channel.id}`)}
                />
            ))}
        </Group>
    );
}

// ---- Everything else in a channel ----

function Pins({ channelId }: { channelId: string }) {
    useEffect(() => void PinActions.fetchPins(channelId), [channelId]);
    const pins = useStateFromStores([ChannelPinsStore as any], () =>
        ChannelPinsStore.getPins(channelId),
    );
    if (!pins?.items.length)
        return (
            <Nothing
                isLoading={!pins || pins.state === "LOADING"}
                title="This channel doesn't have any pinned messages… yet."
            />
        );
    return pins.items.map(({ message }: { message: SearchResult }) => (
        <MessageRow key={message.id} message={message} />
    ));
}

function Threads({ channel }: { channel: Channel }) {
    const threads = useStateFromStores(
        [ActiveThreadsStore as any],
        () =>
            Object.keys(ActiveThreadsStore.getThreadsForParent(channel.guild_id, channel.id))
                .map(id => ChannelStore.getChannel(id))
                .filter(Boolean),
        [channel.id],
        lodash.isEqual,
    );
    if (!threads.length) return <Empty title="There are no threads." />;

    return (
        <Group title="Active Threads">
            {threads.map(thread => (
                <Row
                    key={thread.id}
                    icon={<Icon as={ThreadIcon} />}
                    label={thread.name}
                    hasArrow
                    onClick={() => goTo(`/channels/${thread.guild_id}/${thread.id}`)}
                />
            ))}
        </Group>
    );
}

const isOnline = (user: User) => PresenceStore.getStatus(user.id) !== "offline";

function getMembers(channel: Channel) {
    let ids = channel.recipients ?? [];
    if (channel.isGroupDM()) ids = [...ids, UserStore.getCurrentUser().id];
    if (channel.guild_id) {
        const { rows } = ChannelMemberStore.getProps(channel.guild_id, channel.id);
        ids = rows.flatMap((row: any) => (row.type === "MEMBER" ? row.user.id : []));
        if (!ids.length) ids = GuildMemberStore.getMemberIds(channel.guild_id);
    }
    const users = lodash
        .uniq(ids)
        .map(id => UserStore.getUser(id))
        .filter(Boolean);
    const [online, offline] = lodash.partition(
        lodash.sortBy(users, user => getName(user).toLowerCase()),
        isOnline,
    );
    return [online.slice(0, MAX_MEMBERS), offline.slice(0, MAX_MEMBERS)];
}

function Members({ channel }: { channel: Channel }) {
    const [online, offline] = useStateFromStores(
        [ChannelMemberStore as any, GuildMemberStore, PresenceStore],
        () => getMembers(channel),
        [channel.id],
        lodash.isEqual,
    );

    const renderMember = (user: User) => (
        <Row
            key={user.id}
            icon={<UserAvatar user={user} />}
            label={
                (channel.guild_id && GuildMemberStore.getNick(channel.guild_id, user.id)) ||
                getName(user)
            }
            subLabel={user.username}
            onClick={() => openUserProfile(user.id)}
        />
    );
    return (
        <>
            {online.length > 0 && (
                <Group title={`Online — ${online.length}`}>{online.map(renderMember)}</Group>
            )}
            {offline.length > 0 && (
                <Group title={`Offline — ${offline.length}`}>{offline.map(renderMember)}</Group>
            )}
        </>
    );
}

// ---- Mute ----

const MINUTE = 60;
const MUTE_DURATIONS = [
    { label: "For 15 Minutes", seconds: 15 * MINUTE },
    { label: "For 1 Hour", seconds: 60 * MINUTE },
    { label: "For 3 Hours", seconds: 3 * 60 * MINUTE },
    { label: "For 8 Hours", seconds: 8 * 60 * MINUTE },
    { label: "For 24 Hours", seconds: 24 * 60 * MINUTE },
    { label: "Until I turn it back on", seconds: -1 },
];

function setMuted(channel: Channel, seconds?: number) {
    NotificationSettings.updateChannelOverrideSettings({
        guildId: channel.guild_id ?? null,
        channelId: channel.id,
        settings: seconds
            ? {
                  muted: true,
                  mute_config: {
                      selected_time_window: seconds,
                      end_time:
                          seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : null,
                  },
              }
            : { muted: false },
        label: { object: "Channel Details" },
    });
}

function openMute(channel: Channel) {
    openSheet(
        <Sheet title={`Mute ${getTitle(channel)}`}>
            <Group>
                {MUTE_DURATIONS.map(({ label, seconds }) => (
                    <Row
                        key={seconds}
                        label={label}
                        onClick={() => {
                            setMuted(channel, seconds);
                            closeOverlay();
                        }}
                    />
                ))}
            </Group>
        </Sheet>,
    );
}

// ---- Screens ----

function getTitle(channel: Channel) {
    if (channel.isDM()) {
        const user = UserStore.getUser(channel.recipients[0]);
        if (user) return getName(user);
    }
    return (
        channel.name || channel.recipients.map(id => getName(UserStore.getUser(id))).join(", ")
    );
}

// The same menu as when long pressing the channel in the list
function openChannelMenu(channel: Channel) {
    const item = document.querySelector(
        channel.guild_id
            ? `[data-list-item-id="channels___${channel.id}"]`
            : `[data-list-item-id$="___${channel.id}"]`,
    );
    closeOverlays();
    item?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, view: window }),
    );
}

function Results({ context, tab, query }: { context: Context; tab: Tab; query: string }) {
    const channel = ChannelStore.getChannel(context.channelId!);
    const searchQuery = query ? { content: query } : {};
    switch (tab) {
        case "people":
            return <People query={query} />;
        case "messages":
            return query ? <MessageResults context={context} query={searchQuery} /> : null;
        case "members":
            return <Members channel={channel} />;
        case "media":
            return <MediaResults context={context} query={searchQuery} />;
        case "pins":
            return channel ? (
                <Pins channelId={channel.id} />
            ) : (
                <MessageResults context={context} query={{ ...searchQuery, pinned: true }} />
            );
        case "threads":
            return <Threads channel={channel} />;
        case "links":
            return <LinkResults context={context} query={searchQuery} />;
        case "files":
            return <FileResults context={context} query={searchQuery} />;
    }
}

const toTabs = (ids: Tab[]) => ids.map(id => ({ id, label: TAB_LABELS[id] }));

function SearchHeader({
    setQuery,
    placeholder,
}: {
    setQuery(query: string): void;
    placeholder?: string;
}) {
    const [value, setValue] = useState("");
    useEffect(() => {
        const timeout = setTimeout(() => setQuery(value.trim()), SEARCH_DELAY_MS);
        return () => clearTimeout(timeout);
    }, [value]);

    return (
        <header className={cl("screen-header")}>
            <BackButton />
            <SearchInput
                autoFocus
                value={value}
                placeholder={placeholder}
                onChange={setValue}
                onSubmit={() => setQuery(value.trim())}
            />
        </header>
    );
}

function Search({ guildId }: { guildId?: string }) {
    const [query, setQuery] = useState("");
    const tabs: Tab[] = ["messages", "media", "links", "pins", "files"];
    if (!guildId) tabs.unshift("people");
    const [tab, setTab] = useState(tabs[0]);

    return (
        <Screen
            header={
                <>
                    <SearchHeader
                        setQuery={setQuery}
                        placeholder={`Search in ${guildId ? GuildStore.getGuild(guildId).name : "DMs"}`}
                    />
                    <Tabs tabs={toTabs(tabs)} selected={tab} onSelect={setTab} />
                </>
            }
        >
            <Results context={{ guildId }} tab={tab} query={query} />
        </Screen>
    );
}

function ChannelIcon({ channel, size = "SIZE_32" }: { channel: Channel; size?: AvatarSize }) {
    const user = channel.isDM() && UserStore.getUser(channel.recipients[0]);
    if (user) return <UserAvatar user={user} size={size} />;
    if (channel.isGroupDM())
        return <img className={cl("group-icon")} src={IconUtils.getChannelIconURL(channel as any)} alt="" />;
    return <Icon as={TextIcon} />;
}

function ChannelDetails({
    channelId,
    startsSearching,
}: {
    channelId: string;
    startsSearching: boolean;
}) {
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channelId));
    const isMuted = useStateFromStores([UserGuildSettingsStore], () =>
        UserGuildSettingsStore.isChannelMuted(channel?.guild_id ?? null, channelId),
    );
    const [isSearching, setSearching] = useState(startsSearching);
    const [query, setQuery] = useState("");
    const [isTopicExpanded, setTopicExpanded] = useState(false);

    const tabs: Tab[] = channel?.isDM()
        ? ["media", "pins", "links", "files"]
        : channel?.guild_id
          ? ["members", "media", "pins", "threads", "links", "files"]
          : ["members", "media", "pins", "links", "files"];
    const [tab, setTab] = useState(tabs[0]);
    if (!channel) return null;

    let header: ReactNode = (
        <>
            <header className={cl("screen-header", "details-header")}>
                <BackButton />
                <span />
                <IconButton
                    icon={MagnifyingGlassIcon}
                    size={24}
                    label="Search"
                    onClick={() => setSearching(true)}
                />
                <IconButton
                    icon={isMuted ? BellSlashIcon : BellIcon}
                    size={24}
                    label={isMuted ? "Unmute" : "Mute"}
                    onClick={() => (isMuted ? setMuted(channel) : openMute(channel))}
                />
                <IconButton
                    icon={SettingsIcon}
                    size={24}
                    label="Settings"
                    onClick={() => openChannelMenu(channel)}
                />
            </header>
            <div
                className={cl("details", { "details-expanded": isTopicExpanded })}
                onClick={() => setTopicExpanded(!isTopicExpanded)}
            >
                <h1>
                    <ChannelIcon channel={channel} size="SIZE_48" />
                    {getTitle(channel)}
                </h1>
                {channel.topic && <p>{channel.topic}</p>}
            </div>
        </>
    );
    if (isSearching)
        header = (
            <SearchHeader
                setQuery={newQuery => {
                    setQuery(newQuery);
                    if (!!newQuery !== !!query) setTab(newQuery ? "messages" : tabs[0]);
                }}
            />
        );

    return (
        <Screen
            header={
                <>
                    {header}
                    <Tabs
                        tabs={toTabs(query ? ["messages", ...tabs] : tabs)}
                        selected={tab}
                        onSelect={setTab}
                    />
                </>
            }
        >
            <Results context={{ channelId }} tab={tab} query={query} />
        </Screen>
    );
}
