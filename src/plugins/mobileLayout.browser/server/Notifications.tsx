/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, icon, text } from "@plugins/mobileLayout.browser/common";
import {
    getMutedText,
    openGuildMute,
    openMute,
    unmute,
    unmuteGuild,
    updateChannelSettings,
    updateGuildSettings,
} from "@plugins/mobileLayout.browser/mute";
import { closeOverlay, openScreen } from "@plugins/mobileLayout.browser/overlays";
import { Group, Icon, Row, Screen, SearchInput } from "@plugins/mobileLayout.browser/ui";
import { ChannelType } from "@vencord/discord-types/enums";
import {
    ChannelStore,
    GuildChannelStore,
    GuildMemberCountStore,
    GuildStore,
    lodash,
    UserGuildSettingsStore,
    useState,
    useStateFromStores,
} from "@webpack/common";
import { ReactNode } from "react";

import { getChannelIcon } from "./ServerChannels";

const LARGE_SERVER = 2500;
const HIGHLIGHTS_ARTICLE = "https://support.discord.com/hc/articles/5304469213079";

const ALL = 0;
const MENTIONS = 1;
const NOTHING = 2;
const DEFAULT = 3;
// Only mentions, but the channel still shows up as unread for every message
const HYBRID = 4;

const LABELS: Record<number, () => ReactNode> = {
    [ALL]: () => text("n/bTaY"),
    [HYBRID]: () => text("JzbSEY"),
    [MENTIONS]: () => text("L2hmYy", {}),
    [NOTHING]: () => text("CtVGyQ"),
};

// Discord stores the unread setting in flags, whose values are different for servers and channels
const GUILD_UNREADS = { all: 1 << 11, mentions: 1 << 12 };
const CHANNEL_UNREADS = { all: 1 << 10, mentions: 1 << 9 };

function getChoice(level: number, unreads: number) {
    const isHybrid = UserGuildSettingsStore.useNewNotifications && level === MENTIONS && unreads === ALL;
    return isHybrid ? HYBRID : level;
}

function getChanges(choice: number, flags: number, { all, mentions }: typeof GUILD_UNREADS) {
    const changes = { message_notifications: choice === HYBRID ? MENTIONS : choice };
    if (!UserGuildSettingsStore.useNewNotifications) return changes;

    const unread = choice === DEFAULT ? 0 : choice === ALL || choice === HYBRID ? all : mentions;
    return { ...changes, flags: (flags & ~(all | mentions)) | unread };
}

function Choices({
    title,
    value,
    choices,
    guildId,
    isDisabled,
    defaultRow,
    onChange,
}: {
    title: string;
    value: number;
    choices: number[];
    guildId: string;
    isDisabled: boolean;
    defaultRow?: { label: string; subLabel: ReactNode };
    onChange(value: number): void;
}) {
    const isLarge = (GuildMemberCountStore.getMemberCount(guildId) ?? 0) >= LARGE_SERVER;
    return (
        <Group title={title}>
            {defaultRow && (
                <Row {...defaultRow} isSelected={value === DEFAULT} isDisabled={isDisabled} onClick={() => onChange(DEFAULT)} />
            )}
            {choices.map(choice => (
                <Row
                    key={choice}
                    label={LABELS[choice]()}
                    subLabel={choice === ALL && isLarge && text("Dh5p5j")}
                    isSelected={value === choice}
                    isDisabled={isDisabled}
                    onClick={() => onChange(choice)}
                />
            ))}
        </Group>
    );
}

const getChoices = () =>
    UserGuildSettingsStore.useNewNotifications ? [ALL, HYBRID, MENTIONS, NOTHING] : [ALL, MENTIONS, NOTHING];

// ---- Servers ----

export const openServerNotifications = (guildId: string) =>
    openScreen(<ServerNotifications guildId={guildId} />);

function ServerNotifications({ guildId }: { guildId: string }) {
    const name = GuildStore.getGuild(guildId)?.name;
    const store = UserGuildSettingsStore;
    const settings = useStateFromStores(
        [store],
        () => ({
            isMuted: store.isMuted(guildId),
            muteConfig: store.getMuteConfig(guildId),
            choice: getChoice(store.getMessageNotifications(guildId), store.getGuildUnreadSetting(guildId)),
            suppressesEveryone: store.isSuppressEveryoneEnabled(guildId),
            suppressesRoles: store.isSuppressRolesEnabled(guildId),
            highlights: store.getNotifyHighlights(guildId),
            mutesEvents: store.isMuteScheduledEventsEnabled(guildId),
            hasPush: store.isMobilePushEnabled(guildId),
            overrides: store.getChannelOverrides(guildId),
        }),
        [guildId],
        lodash.isEqual,
    );
    const { isMuted } = settings;
    const overridden = Object.values(settings.overrides)
        .filter(({ muted, message_notifications }) => muted || Number(message_notifications) !== DEFAULT)
        .map(({ channel_id }) => ChannelStore.getChannel(channel_id))
        .filter(Boolean);
    const change = (changes: object) => updateGuildSettings(guildId, changes);

    return (
        <Screen title={text("h850Ss")}>
            <div className={cl("fields")}>
                <Group note={text("8wbTQ6")}>
                    <Row
                        label={text(isMuted ? "e8hzDQ" : "J+7D9E", { name })}
                        hasArrow={!isMuted}
                        onClick={() => (isMuted ? unmuteGuild(guildId) : openGuildMute(guildId, name))}
                    />
                </Group>
                {isMuted && <p className={cl("note")}>{getMutedText(["/b/DU7", "MQfdK9"], settings.muteConfig)}</p>}
                <Choices
                    title={text("lprV7V")}
                    guildId={guildId}
                    value={settings.choice}
                    choices={getChoices()}
                    isDisabled={isMuted}
                    onChange={choice => change(getChanges(choice, store.getGuildFlags(guildId), GUILD_UNREADS))}
                />
                <Group
                    note={
                        <>
                            {text("Vw/Xn8")}
                            <br />
                            <a href={HIGHLIGHTS_ARTICLE} target="_blank" rel="noreferrer">
                                {text("PRBn9K")}
                            </a>
                        </>
                    }
                >
                    <Row
                        label={text("OWiWAp", {})}
                        isOn={settings.suppressesEveryone}
                        onClick={() => change({ suppress_everyone: !settings.suppressesEveryone })}
                    />
                    <Row
                        label={text("O/QdoD")}
                        isOn={settings.suppressesRoles}
                        onClick={() => change({ suppress_roles: !settings.suppressesRoles })}
                    />
                    <Row
                        label={text("gPuteJ")}
                        isOn={isMuted || settings.highlights === 1}
                        isDisabled={isMuted}
                        onClick={() => change({ notify_highlights: settings.highlights === 1 ? 2 : 1 })}
                    />
                </Group>
                <Group>
                    <Row
                        label={text("ONG3Yz")}
                        isOn={settings.mutesEvents}
                        onClick={() => change({ mute_scheduled_events: !settings.mutesEvents })}
                    />
                    <Row
                        label={text("h1DL66")}
                        isOn={settings.hasPush}
                        isDisabled={isMuted}
                        onClick={() => change({ mobile_push: !settings.hasPush })}
                    />
                </Group>
                <Group title={text("O4TIvi")}>
                    <Row
                        icon={<Icon as={icon("PlusMediumIcon")} />}
                        label={text("quib7R")}
                        onClick={() => openScreen(<ChannelPicker guildId={guildId} />)}
                    />
                </Group>
                {overridden.length > 0 && (
                    <Group>
                        {overridden.map(channel => {
                            const { muted, message_notifications } = settings.overrides[channel.id];
                            const unreads = store.getChannelUnreadSetting(guildId, channel.id);
                            return (
                                <Row
                                    key={channel.id}
                                    icon={<Icon as={channel.isCategory() ? icon("FolderIcon") : getChannelIcon(channel.type)} />}
                                    label={channel.name}
                                    subLabel={ChannelStore.getChannel(channel.parent_id)?.name}
                                    trailing={
                                        <span className={cl("row-trailing")}>
                                            {muted
                                                ? text("C4zCMb")
                                                : LABELS[getChoice(message_notifications, unreads)]?.()}
                                        </span>
                                    }
                                    hasArrow
                                    onClick={() => openChannelNotifications(channel.id)}
                                />
                            );
                        })}
                    </Group>
                )}
            </div>
        </Screen>
    );
}

function ChannelPicker({ guildId }: { guildId: string }) {
    const [query, setQuery] = useState("");
    const { SELECTABLE, VOCAL, ...others } = GuildChannelStore.getChannels(guildId);
    const channels = [...others[ChannelType.GUILD_CATEGORY], ...SELECTABLE, ...VOCAL]
        .map(({ channel }) => channel)
        .filter(({ id, name }) => id !== "null" && name.toLowerCase().includes(query.toLowerCase()));
    return (
        <Screen title={text("quib7R")}>
            <div className={cl("fields")}>
                <SearchInput value={query} onChange={setQuery} />
                <Group>
                    {channels.map(channel => (
                        <Row
                            key={channel.id}
                            icon={<Icon as={channel.isCategory() ? icon("FolderIcon") : getChannelIcon(channel.type)} />}
                            label={channel.name}
                            subLabel={ChannelStore.getChannel(channel.parent_id)?.name}
                            onClick={() => {
                                closeOverlay();
                                openChannelNotifications(channel.id);
                            }}
                        />
                    ))}
                </Group>
            </div>
        </Screen>
    );
}

// ---- Channels ----

export const openChannelNotifications = (channelId: string, host?: Element | null) =>
    openScreen(<ChannelNotifications channelId={channelId} />, host);

function ChannelNotifications({ channelId }: { channelId: string }) {
    const channel = ChannelStore.getChannel(channelId);
    const { guild_id: guildId, parent_id: parentId } = channel;
    const store = UserGuildSettingsStore;
    const settings = useStateFromStores(
        [store],
        () => {
            const parentLevel = parentId ? store.getChannelMessageNotifications(guildId, parentId) : DEFAULT;
            const hasParentLevel = parentLevel !== DEFAULT;
            return {
                isMuted: store.isChannelMuted(guildId, channelId),
                isGuildMuted: store.isMuted(guildId),
                muteConfig: store.getChannelMuteConfig(guildId, channelId),
                choice: getChoice(
                    store.getChannelMessageNotifications(guildId, channelId),
                    store.getChannelUnreadSetting(guildId, channelId),
                ),
                hasParentLevel,
                inherited: hasParentLevel
                    ? getChoice(parentLevel, store.getChannelUnreadSetting(guildId, parentId))
                    : getChoice(store.getMessageNotifications(guildId), store.getGuildUnreadSetting(guildId)),
            };
        },
        [channelId],
        lodash.isEqual,
    );
    const { isMuted, isGuildMuted } = settings;
    const isStage = channel.type === ChannelType.GUILD_STAGE_VOICE;

    return (
        <Screen title={text("h850Ss")}>
            <div className={cl("fields")}>
                {!isStage && (
                    <Group note={text("6yI+JS")}>
                        <Row
                            label={text(isMuted ? "e8hzDQ" : "J+7D9E", { name: channel.name })}
                            hasArrow={!isMuted}
                            onClick={() => (isMuted ? unmute(channel) : openMute(channel, channel.name))}
                        />
                    </Group>
                )}
                {isMuted && (
                    <p className={cl("note")}>
                        {getMutedText(channel.isCategory() ? ["6+wqqt", "N2NXMd"] : ["utURT8", "N/kd49"], settings.muteConfig)}
                    </p>
                )}
                <Choices
                    title={text("h850Ss")}
                    guildId={guildId}
                    value={settings.choice}
                    choices={getChoices()}
                    isDisabled={isMuted || isGuildMuted}
                    defaultRow={{
                        label: text(settings.hasParentLevel ? "wlrV1c" : "1Wn2M4"),
                        subLabel: LABELS[settings.inherited]?.(),
                    }}
                    onChange={choice =>
                        updateChannelSettings(
                            channel,
                            getChanges(choice, store.getChannelIdFlags(guildId, channelId), CHANNEL_UNREADS),
                        )
                    }
                />
            </div>
        </Screen>
    );
}
