/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openChannelPins } from "@plugins/mobileLayout.browser/ChannelDetails";
import {
    BellIcon,
    cl,
    icon,
    LinkIcon,
    text,
    XLargeIcon,
} from "@plugins/mobileLayout.browser/common";
import {
    category,
    customRow,
    define,
    NodeType,
    Overrides,
    radio,
    SettingNode,
    toggle,
} from "@plugins/mobileLayout.browser/settings/nodes";
import { Settings } from "@plugins/mobileLayout.browser/settings/SettingsPage";
import { Icon, Row, TextField } from "@plugins/mobileLayout.browser/ui";
import { copyWithToast } from "@utils/discord";
import { Channel } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    ChannelStore,
    Constants,
    GuildChannelStore,
    GuildStore,
    lodash,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    showToast,
    useEffect,
    useMemo,
    useState,
    useStateFromStores,
} from "@webpack/common";
import { ComponentProps, ReactNode } from "react";

import { openChannelNotifications } from "./Notifications";
import { confirmClose, getSection, getViewElement, openChoice, openSection, View, ViewHeader } from "./SettingsView";

const ChannelSettingsStore = findStoreLazy("ChannelSettingsStore");
const ChannelSettingsActions = findByPropsLazy("selectPermissionOverwrite", "saveChannel") as {
    updateChannel(changes: object): void;
    saveChannel(channelId: string, channel: object): Promise<void>;
};
const ThreadActions = findByPropsLazy("archiveThread", "lockThread") as Record<
    "archiveThread" | "unarchiveThread",
    (channel: Channel, isLocking: boolean) => void
> &
    Record<"lockThread" | "unlockThread", (channel: Channel) => void> &
    Record<"joinThread" | "leaveThread", (channel: Channel, location: string) => void>;

const SLOWMODES = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];
const DEFAULT_BITRATE = 64000;
const MAX_BITRATES = [96000, 128000, 256000, 384000];
const HIDE_DURATIONS = [
    { value: 60, label: "cs8A1c" },
    { value: 1440, label: "zFKbrF" },
    { value: 4320, label: "TmPIZX" },
    { value: 10080, label: "/7i2el" },
];
const ANNOUNCEMENT_ARTICLE = "https://support.discord.com/hc/articles/360032008192";

const TEXT_TYPES = [ChannelType.GUILD_TEXT, ChannelType.GUILD_ANNOUNCEMENT, ChannelType.GUILD_FORUM, ChannelType.GUILD_MEDIA];
const SAVED_FIELDS = [
    "name",
    "type",
    "topic",
    "bitrate",
    "userLimit",
    "nsfw",
    "rateLimitPerUser",
    "defaultAutoArchiveDuration",
    "rtcRegion",
    "videoQualityMode",
    "defaultSortOrder",
    "defaultForumLayout",
    "defaultTagSetting",
];
const THREAD_FIELDS = ["autoArchiveDuration", "invitable"];

const useChannel = () => useStateFromStores([ChannelSettingsStore], () => ChannelSettingsStore.getChannel()) as Channel;
const update = (changes: object) => ChannelSettingsActions.updateChannel(changes);

const isVoice = ({ type }: Channel) => type === ChannelType.GUILD_VOICE || type === ChannelType.GUILD_STAGE_VOICE;

function getText(channel: Channel, thread: string, post: string, category: string, other: string) {
    if (channel.isForumPost()) return text(post);
    if (channel.isThread()) return text(thread);
    return text(channel.isCategory() ? category : other);
}

export function ChannelOverview({ view }: { view: View }) {
    const channel = useChannel();
    const [hasChanges, isSubmitting] = useStateFromStores(
        [ChannelSettingsStore],
        () => [ChannelSettingsStore.hasChanges(), ChannelSettingsStore.getProps().submitting],
        [],
        lodash.isEqual,
    );
    const id = channel?.id;
    const categories = useMemo(() => channel && buildOverview(view, channel), [id]);
    if (!channel) return null;

    function save() {
        const fields = channel.isThread() ? ["name", "rateLimitPerUser"] : SAVED_FIELDS;
        ChannelSettingsActions.saveChannel(channel.id, {
            ...lodash.pick(channel, fields),
            ...(channel.isThread() && lodash.pick(channel.threadMetadata, THREAD_FIELDS)),
        });
    }

    return (
        <>
            <ViewHeader
                isRoot
                title={getText(channel, "d4n5Q1", "SGuVbR", "/uELTj", "XPDhcc")}
                onBack={() => confirmClose(view, hasChanges as boolean)}
                trailing={
                    <button className={cl("text-button")} disabled={!hasChanges || isSubmitting} onClick={save}>
                        {text("TY+auE")}
                    </button>
                }
            />
            <div className={cl("view-body", "fields")}>
                <TextField
                    label={getText(channel, "j3XWjD", "uyVrTN", "OCAkGP", "PVbHDl")}
                    value={channel.name}
                    maxLength={100}
                    error={ChannelSettingsStore.getProps().errors.name}
                    onChange={name => update({ name })}
                />
                {TEXT_TYPES.includes(channel.type) && (
                    <TextField
                        isMultiline
                        label={text(channel.isForumLikeChannel() ? "yR6HwZ" : "X8jMDh")}
                        value={channel.topic ?? ""}
                        maxLength={channel.isForumLikeChannel() ? 4096 : 1024}
                        onChange={topic => update({ topic })}
                    />
                )}
                <Settings key={id} categories={categories} />
            </div>
        </>
    );
}

// ---- Rows ----

const row = (key: string, props: () => ComponentProps<typeof Row>) =>
    customRow(key, key, () => <Row {...props()} />);

const card = (key: string, rows: SettingNode[], overrides?: Overrides) =>
    category(`channel_${key}`, undefined, rows, overrides);

function getSlowmodeLabel(seconds: number) {
    if (!seconds) return text("zvDu4h");
    if (seconds < 60) return text("geSp4K", { seconds });
    if (seconds < 3600) return text("TS3eJb", { minutes: seconds / 60 });
    return text("Rea2gR", { hours: seconds / 3600 });
}

function buildOverview(view: View, channel: Channel): SettingNode[] {
    const { id, type } = channel;
    const isThread = channel.isThread();
    const canManage = PermissionStore.can(isThread ? PermissionsBits.MANAGE_THREADS : PermissionsBits.MANAGE_CHANNELS, channel);

    // Discord's own pages
    const section = (id: string, label: string, icon: ReactNode) => {
        const target = getSection(view, id);
        return target ? [row(id, () => ({ icon, label, hasArrow: true, onClick: () => openSection(view, target) }))] : [];
    };

    const common = card("common", [
        row("notifications", () => ({
            icon: <Icon as={BellIcon} />,
            label: text("h850Ss"),
            hasArrow: true,
            onClick: () => openChannelNotifications(id, getViewElement()),
        })),
        ...(channel.isCategory() || isVoice(channel) || channel.isForumLikeChannel()
            ? []
            : [
                  row("pins", () => ({
                      icon: <Icon as={icon("PinIcon")} />,
                      label: text("mp1N/2"),
                      hasArrow: true,
                      onClick: () => openChannelPins(id, getViewElement()),
                  })),
              ]),
        ...section("INSTANT_INVITES", text("ngRFjZ"), <Icon as={LinkIcon} />),
    ]);
    const slowmode = card(
        "slowmode",
        [
            define("slowmode", NodeType.SLIDER, {
                title: text("piZgKF"),
                markers: SLOWMODES,
                stickToMarkers: true,
                useExternalValue: () => useChannel().rateLimitPerUser,
                asValueChanges: rateLimitPerUser => update({ rateLimitPerUser }),
                onValueRender: getSlowmodeLabel,
            }),
        ],
        { note: text(isThread ? "OMmNCv" : channel.isForumLikeChannel() ? "a+1pdO" : "HEA/DU") },
    );
    const remove = getSection(view, "DELETE");
    const removeRows = remove
        ? [
              row("delete", () => ({
                  icon: <Icon as={icon("TrashIcon")} />,
                  label: getText(channel, "H7vTe2", "nEOg1N", "ifbXnL", "8D8Rsb"),
                  isDanger: true,
                  onClick: remove.onClick,
              })),
          ]
        : [];

    if (isThread)
        return [
            common,
            buildThreadActions(channel, canManage),
            ...(canManage
                ? [slowmode, buildHideDurations("YUXr4Z", () => useChannel().threadMetadata?.autoArchiveDuration, autoArchiveDuration => update({ autoArchiveDuration }))]
                : []),
            ...(type === ChannelType.PRIVATE_THREAD
                ? [
                      card(
                          "invitable",
                          [toggle("invitable", text("s2rpNf"), () => !!useChannel().threadMetadata?.invitable, invitable => update({ invitable }))],
                          { subtitle: text("cSyXJk") },
                      ),
                  ]
                : []),
            card("delete", [
                ...(channel.hasFlag !== undefined && ChannelStore.getChannel(id)
                    ? [
                          row("leave", () => ({
                              icon: <Icon as={icon("UserMinusIcon")} />,
                              label: getText(channel, "fa/84m", "2LsZdT", "", ""),
                              isDanger: true,
                              onClick: () => ThreadActions.leaveThread(channel, "Context Menu"),
                          })),
                      ]
                    : []),
                ...removeRows,
            ]),
        ];

    const permissions = card(
        "permissions",
        section("PERMISSIONS", text(channel.isCategory() ? "PgkvDf" : "BAZMBn"), <Icon as={icon("ShieldUserIcon")} />),
        { note: text("UAoMCL") },
    );
    if (channel.isCategory()) return [permissions, common, card("delete", removeRows)];

    return [
        card("category", [row("category", () => useCategoryRow(channel))]),
        permissions,
        common,
        ...(channel.isForumLikeChannel() ? buildForum() : []),
        ...buildAnnouncement(channel),
        card(
            "nsfw",
            [toggle("nsfw", text("Es25Yf"), () => !!useChannel().nsfw, nsfw => update({ nsfw }))],
            { note: text("9eUgwR") },
        ),
        slowmode,
        ...(isVoice(channel)
            ? buildVoice(channel)
            : [
                  buildHideDurations(
                      "W3Noi9",
                      () => useChannel().defaultAutoArchiveDuration ?? 4320,
                      defaultAutoArchiveDuration => update({ defaultAutoArchiveDuration }),
                  ),
              ]),
        card("integrations", section("INTEGRATIONS", text("CIsNZw"), <Icon as={icon("PuzzlePieceIcon")} />)),
        card("delete", removeRows),
    ];
}

function useCategoryRow(channel: Channel): ComponentProps<typeof Row> {
    const parentId = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channel.id)?.parent_id);
    return {
        icon: <Icon as={icon("FolderIcon")} />,
        label: text("vHCZwr"),
        trailing: (
            <span className={cl("row-trailing")}>{ChannelStore.getChannel(parentId!)?.name ?? text("GSfOoo")}</span>
        ),
        hasArrow: true,
        onClick() {
            const categories = GuildChannelStore.getChannels(channel.guild_id)[ChannelType.GUILD_CATEGORY];
            openChoice(
                text("vHCZwr"),
                [
                    { value: null, name: text("GSfOoo") },
                    ...categories
                        .filter(({ channel }) => channel.id !== "null")
                        .map(({ channel: { id, name } }) => ({ value: id, name })),
                ],
                () => parentId ?? null,
                async parent_id => {
                    try {
                        await RestAPI.patch({ url: Constants.Endpoints.CHANNEL(channel.id), body: { parent_id } });
                    } catch {
                        showToast({ text: text("QL1y93") });
                    }
                },
            );
        },
    };
}

const buildHideDurations = (description: string, useValue: () => any, setValue: (value: number) => void) =>
    category(
        "hide_duration",
        text("FGjMZS"),
        [
            radio(
                "hide_duration",
                "",
                HIDE_DURATIONS.map(({ value, label }) => ({ value, name: text(label) })),
                useValue,
                setValue,
            ),
        ],
        { subtitle: text(description) },
    );

const buildThreadActions = (channel: Channel, canManage: boolean) =>
    card("thread", [
        row("open", () => {
            const isArchived = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channel.id)?.isArchivedThread());
            return isArchived
                ? {
                      icon: <Icon as={icon("ClockIcon")} />,
                      label: getText(channel, "S9E4G7", "cnRubV", "", ""),
                      onClick: () => ThreadActions.unarchiveThread(channel, false),
                  }
                : {
                      icon: <Icon as={XLargeIcon} />,
                      label: getText(channel, "wiIevd", "BTs4Kb", "", ""),
                      onClick: () => ThreadActions.archiveThread(channel, false),
                  };
        }),
        ...(canManage
            ? [
                  row("lock", () => {
                      const isLocked = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channel.id)?.threadMetadata?.locked);
                      return {
                          icon: <Icon as={icon("LockIcon")} />,
                          label: isLocked ? getText(channel, "jeyb/W", "/OKSxp", "", "") : getText(channel, "HoCqm8", "Ur/0Na", "", ""),
                          onClick: () => (isLocked ? ThreadActions.unlockThread(channel) : ThreadActions.lockThread(channel)),
                      };
                  }),
              ]
            : []),
        row("copy", () => ({
            icon: <Icon as={LinkIcon} />,
            label: text("WqhZss"),
            onClick: () => copyWithToast(`https://discord.com/channels/${channel.guild_id}/${channel.id}`),
        })),
    ]);

const buildForum = () => [
    category(
        "sort_order",
        text("gePre2"),
        [
            radio(
                "sort_order",
                "",
                [
                    { value: 0, name: text("ElZtzj") },
                    { value: 1, name: text("w28f3F") },
                ],
                () => useChannel().defaultSortOrder ?? 0,
                defaultSortOrder => update({ defaultSortOrder }),
            ),
        ],
        { subtitle: text("165cVX") },
    ),
    category(
        "forum_layout",
        text("kQvoC/"),
        [
            radio(
                "forum_layout",
                "",
                [
                    { value: 1, name: text("4HXEZG") },
                    { value: 2, name: text("8RswJG") },
                ],
                () => useChannel().defaultForumLayout || 1,
                defaultForumLayout => update({ defaultForumLayout }),
            ),
        ],
        { subtitle: text("mOSViT") },
    ),
];

function buildAnnouncement({ guild_id, type }: Channel) {
    const canChange = type === ChannelType.GUILD_TEXT || type === ChannelType.GUILD_ANNOUNCEMENT;
    if (!canChange || !GuildStore.getGuild(guild_id).features.has("NEWS")) return [];
    return [
        card(
            "announcement",
            [
                toggle(
                    "announcement",
                    text("Au2b7m"),
                    () => useChannel().type === ChannelType.GUILD_ANNOUNCEMENT,
                    isOn => update({ channelType: isOn ? ChannelType.GUILD_ANNOUNCEMENT : ChannelType.GUILD_TEXT }),
                ),
            ],
            { subtitle: text("tI7KNX", { documentationLink: ANNOUNCEMENT_ARTICLE }) },
        ),
    ];
}

function buildVoice({ guild_id, type }: Channel) {
    const { premiumTier } = GuildStore.getGuild(guild_id);
    const isStage = type === ChannelType.GUILD_STAGE_VOICE;
    return [
        card(
            "bitrate",
            [
                define("bitrate", NodeType.SLIDER, {
                    title: text("w2d0vU"),
                    minValue: 8000,
                    maxValue: isStage ? DEFAULT_BITRATE : MAX_BITRATES[premiumTier],
                    step: 1000,
                    useExternalValue: () => useChannel().bitrate,
                    asValueChanges: bitrate => update({ bitrate }),
                    onValueRender: bitrate => text("w1gmLt", { bitrate: Math.round(bitrate / 1000) }),
                }),
            ],
            { subtitle: text("SbQJk5", { bitrate: DEFAULT_BITRATE / 1000 }) },
        ),
        category(
            "video_quality",
            text("jhJEJs"),
            [
                radio(
                    "video_quality",
                    "",
                    [
                        { value: 1, name: text("FMWYvb") },
                        { value: 2, name: text("7jOoJE") },
                    ],
                    () => useChannel().videoQualityMode ?? 1,
                    videoQualityMode => update({ videoQualityMode }),
                ),
            ],
            { subtitle: text("c5W7Ss", {}) },
        ),
        card(
            "user_limit",
            [
                define("user_limit", NodeType.SLIDER, {
                    title: text("/AoSGN"),
                    minValue: 0,
                    maxValue: isStage ? 10000 : 99,
                    useExternalValue: () => useChannel().userLimit,
                    asValueChanges: userLimit => update({ userLimit }),
                    onValueRender: num => (num ? text("3uHFUR", { num }) : text("XX5ciX")),
                }),
            ],
            { subtitle: text(isStage ? "OqZI8D" : "8yb3JT", {}) },
        ),
        category(
            "region",
            text("Ms8bX+"),
            [row("region", () => useRegionRow(guild_id))],
            { subtitle: text("dbTs+z") },
        ),
    ];
}

function useRegionRow(guildId: string): ComponentProps<typeof Row> {
    const [regions, setRegions] = useState<{ id: string; name: string; deprecated: boolean }[]>([]);
    const region = useChannel().rtcRegion;
    useEffect(() => {
        RestAPI.get({ url: Constants.Endpoints.REGIONS(guildId) }).then(
            ({ body }) => setRegions(body.filter(({ deprecated }) => !deprecated)),
            () => {},
        );
    }, []);

    return {
        label: text("Ms8bX+"),
        trailing: (
            <span className={cl("row-trailing")}>
                {region ? (regions.find(({ id }) => id === region)?.name ?? region) : text("JEmsap")}
            </span>
        ),
        hasArrow: true,
        onClick: () =>
            openChoice(
                text("Ms8bX+"),
                [{ value: null, name: text("JEmsap") }, ...regions.map(({ id, name }) => ({ value: id, name }))],
                () => useChannel().rtcRegion ?? null,
                rtcRegion => update({ rtcRegion }),
            ),
    };
}
