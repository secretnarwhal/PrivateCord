/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, icon, IconType, LinkIcon, PencilIcon, ReactionIcon, text } from "@plugins/mobileLayout.browser/common";
import {
    category,
    customRow,
    link,
    Overrides,
    radio,
    SettingNode,
    toggle,
} from "@plugins/mobileLayout.browser/settings/nodes";
import { Settings } from "@plugins/mobileLayout.browser/settings/SettingsPage";
import { Button, Group, Icon, Row, TextField } from "@plugins/mobileLayout.browser/ui";
import { getGuildAcronym } from "@utils/discord";
import { chooseFile } from "@utils/web";
import { Channel, Guild } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    ChannelStore,
    GuildChannelStore,
    GuildMemberCountStore,
    IconUtils,
    lodash,
    PermissionsBits,
    PermissionStore,
    useMemo,
    UserStore,
    useStateFromStores,
} from "@webpack/common";

import { ServerChannels } from "./ServerChannels";
import { ServerMembers } from "./ServerMembers";
import { ServerRoles } from "./ServerRoles";
import { confirmClose, getSection, openChoice, openInView, openSection, openSubpage, View, ViewHeader } from "./SettingsView";

// What can be edited in the real app
type EditedGuild = Guild & {
    premiumProgressBarEnabled: boolean;
    ownerConfiguredContentLevel: number;
    systemChannelFlags: number;
};

const GuildSettingsStore = findStoreLazy("GuildSettingsStore");
const GuildSettingsActions = findByPropsLazy("saveGuild", "updateGuild") as {
    updateGuild(changes: Partial<Record<keyof EditedGuild, unknown>>): void;
    saveGuild(guildId: string, guild: object): Promise<void>;
    updateIcon(guildId: string, icon: string | null): void;
    updateMFALevel(options: { guildId: string; level: number }): Promise<void>;
    setSection(section: string): void;
};
const Articles = findByPropsLazy("getArticleURL");

const SAVED_FIELDS = [
    "name",
    "description",
    "afkChannelId",
    "afkTimeout",
    "systemChannelId",
    "systemChannelFlags",
    "defaultMessageNotifications",
    "premiumProgressBarEnabled",
    "verificationLevel",
    "explicitContentFilter",
    "ownerConfiguredContentLevel",
] as const;

const useGuild = () =>
    useStateFromStores([GuildSettingsStore], () => GuildSettingsStore.getGuild()) as EditedGuild;

const update = GuildSettingsActions.updateGuild;
const readFile = (file: File) =>
    new Promise<string>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(file);
    });

function SaveButton() {
    const [hasChanges, isSubmitting] = useStateFromStores(
        [GuildSettingsStore],
        () => [GuildSettingsStore.hasChanges(), GuildSettingsStore.isSubmitting()],
        [],
        lodash.isEqual,
    );
    if (!hasChanges) return null;

    function save() {
        const guild = GuildSettingsStore.getGuild();
        // The images are only sent if they're new
        const images = lodash.pickBy(lodash.pick(guild, ["banner", "splash"]), image =>
            image?.startsWith("data:"),
        );
        GuildSettingsActions.saveGuild(guild.id, { ...lodash.pick(guild, SAVED_FIELDS), ...images });
    }
    return (
        <button className={cl("text-button")} disabled={isSubmitting} onClick={save}>
            {text("TY+auE")}
        </button>
    );
}

const useCanManage = (guild: Guild) =>
    useStateFromStores([PermissionStore], () => PermissionStore.can(PermissionsBits.MANAGE_GUILD, guild));

// ---- List ----

interface Item {
    label: string;
    icon: IconType;
    // Discord's own page
    section?: string;
    isVisible?(guild: Guild): boolean;
    open?(view: View): void;
}

const isAdmin = (guild: Guild) => PermissionStore.can(PermissionsBits.MANAGE_GUILD, guild);

const ITEMS: { title: string; items: Item[] }[] = [
    {
        title: "3D5yo/",
        items: [
            {
                label: "qHmbyh",
                icon: icon("CircleInformationIcon"),
                open: view => openSubpage(text("qHmbyh"), <Overview view={view} />, <SaveButton />),
            },
            {
                label: "OGiMXJ",
                icon: icon("ChannelListIcon"),
                isVisible: guild => PermissionStore.can(PermissionsBits.MANAGE_CHANNELS, guild),
                open: () => openInView(<ServerChannels guildId={GuildSettingsStore.getGuildId()} />),
            },
            { label: "CIsNZw", icon: icon("PuzzlePieceIcon"), section: "INTEGRATIONS" },
            { label: "2QmKZ2", icon: icon("TagIcon"), section: "TAG" },
            {
                label: "/bX4Jn",
                icon: LinkIcon,
                section: "BOOST_PERKS",
                isVisible: guild => guild.features.has("VANITY_URL"),
            },
            { label: "KUw7Ss", icon: icon("CopyIcon"), section: "GUILD_TEMPLATES" },
        ],
    },
    {
        title: "m6lkGy",
        items: [
            { label: "sMOuuS", icon: ReactionIcon, section: "EMOJI" },
            { label: "nf1s3u", icon: icon("StickerIcon"), section: "STICKERS" },
            { label: "OWQNYr", icon: icon("SoundboardIcon"), section: "SOUNDBOARD" },
            { label: "nC2XBl", icon: icon("StampIcon"), section: "OFFICIAL_MESSAGES" },
        ],
    },
    {
        title: "GX594D",
        items: [
            {
                label: "9Oq93m",
                icon: icon("GroupIcon"),
                open: () => openSubpage(text("9Oq93m"), <ServerMembers guildId={GuildSettingsStore.getGuildId()} />),
            },
            {
                label: "LPJmL/",
                icon: icon("ShieldUserIcon"),
                isVisible: guild => PermissionStore.can(PermissionsBits.MANAGE_ROLES, guild),
                open: () => openInView(<ServerRoles guildId={GuildSettingsStore.getGuildId()} />),
            },
            { label: "ngRFjZ", icon: LinkIcon, section: "INVITES" },
        ],
    },
    {
        title: "5tbTdV",
        items: [
            {
                label: "5tbTdV",
                icon: icon("ModerationIcon"),
                isVisible: isAdmin,
                open: () => openSubpage(text("5tbTdV"), <Moderation />, <SaveButton />),
            },
            {
                label: "hG1StD",
                icon: icon("RobotIcon"),
                isVisible: isAdmin,
                open(view) {
                    view.setState({ sidebarOpen: false });
                    // It's part of another section in community servers, which this function knows about
                    GuildSettingsActions.setSection("GUILD_AUTOMOD");
                },
            },
            { label: "SPWLyT", icon: icon("ClipboardListIcon"), section: "AUDIT_LOG" },
            { label: "ZbeITS", icon: icon("HammerIcon"), section: "BANS" },
            {
                label: "Am9YHi",
                icon: icon("ShieldUserIcon"),
                isVisible: guild => guild.ownerId === UserStore.getCurrentUser().id,
                open: () => openSubpage(text("Am9YHi"), <Security />),
            },
        ],
    },
    {
        title: "1g9A/f",
        items: [
            { label: "nRtNqn", icon: icon("GlobeEarthIcon"), section: "COMMUNITY" },
            { label: "0wWfUG", icon: icon("AnalyticsIcon"), section: "ANALYTICS" },
        ],
    },
];

export function ServerLanding({ view }: { view: View }) {
    const guild = useGuild();
    const canManage = useCanManage(guild);
    if (!guild) return null;

    const isVisible = ({ section, isVisible }: Item) =>
        (!section || getSection(view, section)) && (isVisible?.(guild) ?? true);

    return (
        <>
            <ViewHeader
                isRoot
                title={text("154/bL")}
                trailing={<SaveButton />}
                onBack={() => confirmClose(view, GuildSettingsStore.hasChanges())}
            />
            <div className={cl("view-body")}>
                <ServerIcon guild={guild} canManage={canManage} />
                {ITEMS.map(({ title, items }) => {
                    const visible = items.filter(isVisible);
                    if (!visible.length) return null;
                    return (
                        <Group key={title} title={text(title)}>
                            {visible.map(({ label, icon, section, open }) => (
                                <Row
                                    key={label}
                                    icon={<Icon as={icon} />}
                                    label={text(label)}
                                    hasArrow
                                    onClick={() =>
                                        open ? open(view) : openSection(view, getSection(view, section!)!)
                                    }
                                />
                            ))}
                        </Group>
                    );
                })}
            </div>
        </>
    );
}

function ServerIcon({ guild, canManage }: { guild: Guild; canManage: boolean }) {
    async function upload() {
        const file = await chooseFile("image/*");
        if (file) GuildSettingsActions.updateIcon(guild.id, await readFile(file));
    }

    const url = guild.icon?.startsWith("data:")
        ? guild.icon
        : IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, size: 128 });
    return (
        <div className={cl("server-uploader")}>
            <button disabled={!canManage} aria-label={text("3UB9ad")} onClick={upload}>
                {url ? <img src={url} alt="" /> : <span>{getGuildAcronym(guild)}</span>}
                {canManage && (
                    <i>
                        <Icon as={PencilIcon} size={16} />
                    </i>
                )}
            </button>
            <h2>{guild.name}</h2>
        </div>
    );
}

// ---- Overview ----

const SYSTEM_MESSAGES = [
    { label: "+f0bXQ", flag: 1 << 0 },
    { label: "72k7jf", flag: 1 << 3 },
    { label: "2L8NCN", flag: 1 << 1 },
    { label: "NvnW+V", flag: 1 << 2 },
];

const TIMEOUTS = [60, 300, 900, 1800, 3600];
const getTimeout = (seconds: number) =>
    seconds < 3600 ? text("TS3eJb", { minutes: seconds / 60 }) : text("Rea2gR", { hours: seconds / 3600 });

const useChannelName = (id: string | null | undefined, fallback: string) =>
    useStateFromStores([ChannelStore], () => ChannelStore.getChannel(id!)?.name ?? text(fallback));

function openChannelChoice(title: string, none: string, field: "afkChannelId" | "systemChannelId", types: number[]) {
    const { SELECTABLE, VOCAL } = GuildChannelStore.getChannels(GuildSettingsStore.getGuildId());
    const channels = [...SELECTABLE, ...VOCAL].map(({ channel }) => channel).filter(({ type }) => types.includes(type));
    openChoice(text(title), [
        { value: null, name: text(none) },
        ...channels.map(({ id, name }: Channel) => ({ value: id, name })),
    ], () => useGuild()[field], value => update({ [field]: value }));
}

function Overview({ view }: { view: View }) {
    const guild = useGuild();
    const canManage = useCanManage(guild);
    const categories = useMemo(() => buildOverview(view, canManage), [canManage]);
    if (!guild) return null;

    return (
        <div className={cl("fields")}>
            <TextField
                label={text("dBih7e")}
                value={guild.name}
                disabled={!canManage}
                maxLength={100}
                error={GuildSettingsStore.getErrors().name?.[0]}
                onChange={name => update({ name })}
            />
            <Settings categories={categories} />
        </div>
    );
}

function buildOverview(view: View, canManage: boolean): SettingNode[] {
    const base: Overrides = { useDisabled: () => !canManage };
    const guildId = GuildSettingsStore.getGuildId();
    const { features } = GuildSettingsStore.getGuild();

    return [
        category(
            "afk",
            text("qyGmGt"),
            [
                link("afk_channel", text("KuYcnU"), () => openChannelChoice("KuYcnU", "wGiHkK", "afkChannelId", [ChannelType.GUILD_VOICE]), {
                    ...base,
                    useTrailingDecoration: () => ({ text: useChannelName(useGuild().afkChannelId, "wGiHkK") }),
                }),
                link("afk_timeout", text("brhYaR"), () =>
                    openChoice(
                        text("brhYaR"),
                        TIMEOUTS.map(value => ({ value, name: getTimeout(value) })),
                        () => useGuild().afkTimeout,
                        afkTimeout => update({ afkTimeout }),
                    ), {
                    useDisabled: () => !useGuild().afkChannelId || !canManage,
                    useTrailingDecoration: () => ({ text: getTimeout(useGuild().afkTimeout) }),
                }),
            ],
            { subtitle: text("ffEOKP") },
        ),
        category(
            "system_messages",
            text("DP39VH"),
            [
                link("system_channel", text("GK18KJ"), () => openChannelChoice("GK18KJ", "ibUhoa", "systemChannelId", [ChannelType.GUILD_TEXT]), {
                    ...base,
                    useTrailingDecoration: () => ({ text: useChannelName(useGuild().systemChannelId, "ibUhoa") }),
                }),
                ...SYSTEM_MESSAGES.map(({ label, flag }) =>
                    toggle(
                        `system_${flag}`,
                        text(label),
                        () => !(useGuild().systemChannelFlags & flag),
                        () => update({ systemChannelFlags: GuildSettingsStore.getGuild().systemChannelFlags ^ flag }),
                        base,
                    ),
                ),
            ],
            { subtitle: text("BT9zR3") },
        ),
        category(
            "default_notifications",
            text("23TVhl"),
            [
                radio(
                    "default_notifications",
                    "",
                    [
                        {
                            value: 0,
                            name: text("n/bTaY"),
                            desc: (GuildMemberCountStore.getMemberCount(guildId) ?? 0) >= 2500 ? text("L+P4t2") : undefined,
                        },
                        { value: 1, name: text("L2hmYy", {}) },
                    ],
                    () => useGuild().defaultMessageNotifications,
                    defaultMessageNotifications => update({ defaultMessageNotifications }),
                    base,
                ),
            ],
            { subtitle: text("PA2MZv") },
        ),
        category(
            "boost_bar",
            text("0morVD"),
            [
                toggle(
                    "boost_bar",
                    text("Dl4mJS"),
                    () => useGuild().premiumProgressBarEnabled,
                    premiumProgressBarEnabled => update({ premiumProgressBarEnabled }),
                    base,
                ),
            ],
            { subtitle: text("O87mwg") },
        ),
        category("description", undefined, [
            { ...customRow("description", "", () => <Description canManage={canManage} />), isRow: false },
        ]),
        ...(features.has("BANNER") ? [image("banner", "0r0AzF", "UfqmIb", canManage)] : []),
        ...(features.has("INVITE_SPLASH") ? [image("splash", "tzGY0q", "FEFkkG", canManage)] : []),
        ...(getSection(view, "DELETE")
            ? [
                  category("delete", undefined, [
                      link("delete", text("l3hWP6"), () => getSection(view, "DELETE")!.onClick!(), { isDanger: true }),
                  ]),
              ]
            : []),
    ];
}

function Description({ canManage }: { canManage: boolean }) {
    const guild = useGuild();
    return (
        <TextField
            isMultiline
            label={text("RSfm+i")}
            description={text("/B6PRw")}
            placeholder={text("Nvfowl")}
            maxLength={300}
            value={guild.description ?? ""}
            disabled={!canManage}
            onChange={description => update({ description })}
        />
    );
}

function image(field: "banner" | "splash", title: string, description: string, canManage: boolean) {
    const Image = () => <GuildImage field={field} canManage={canManage} />;
    return category(field, text(title), [{ ...customRow(field, "", Image), isRow: false }], {
        subtitle: text(description),
    });
}

function GuildImage({ field, canManage }: { field: "banner" | "splash"; canManage: boolean }) {
    const guild = useGuild();
    const hash = guild[field];
    const path = field === "banner" ? "banners" : "splashes";
    const url = hash?.startsWith("data:") ? hash : `https://${window.GLOBAL_ENV.CDN_HOST}/${path}/${guild.id}/${hash}.png?size=512`;

    async function upload() {
        const file = await chooseFile("image/*");
        if (file) update({ [field]: await readFile(file) });
    }
    return (
        <button className={cl("image-picker")} disabled={!canManage} aria-label={text("3UB9ad")} onClick={upload}>
            {hash ? <img src={url} alt="" /> : <Icon as={icon("ImageIcon")} size={32} />}
        </button>
    );
}

// ---- Moderation ----

const COLORS = ["", "--text-feedback-positive", "--text-feedback-warning", "--text-feedback-warning", "--text-feedback-critical"];

const colored = (key: string, level: number): any =>
    COLORS[level] ? <b style={{ color: `var(${COLORS[level]})` }}>{text(key)}</b> : text(key);

function Moderation() {
    const guild = useGuild();
    const canManage = useCanManage(guild);
    const categories = useMemo(() => buildModeration(canManage), [canManage]);
    return <Settings categories={categories} />;
}

function buildModeration(canManage: boolean): SettingNode[] {
    const base: Overrides = { useDisabled: () => !canManage };
    const article = (name: string) => Articles.getArticleURL(name);

    return [
        category(
            "verification",
            text("DpRdYK"),
            [
                radio(
                    "verification",
                    "",
                    [
                        { value: 0, name: text("PoWNfe"), desc: text("nDQy0p") },
                        { value: 1, name: colored("SsCK8I", 1), desc: text("8GCOX6") },
                        { value: 2, name: colored("2fmTpT", 2), desc: text("VS14ga", { min: 5 }) },
                        { value: 3, name: colored("I2jMUF", 3), desc: text("r+b3I4", { min: 10 }) },
                        { value: 4, name: colored("cJY8w9", 4), desc: text("PWaKme") },
                    ],
                    () => useGuild().verificationLevel,
                    verificationLevel => update({ verificationLevel }),
                    base,
                ),
            ],
            { subtitle: text("iuRk2j", {}) },
        ),
        category(
            "content_filter",
            text("bPgfJz"),
            [
                radio(
                    "content_filter",
                    "",
                    [
                        { value: 2, name: text("iHuPE6") },
                        { value: 1, name: text("ynfFaI") },
                        { value: 0, name: text("VbSyAx") },
                    ],
                    () => useGuild().explicitContentFilter,
                    explicitContentFilter => update({ explicitContentFilter }),
                    base,
                ),
            ],
            { subtitle: text("BI4ukC", { helpdeskArticle: article("115000068672") }) },
        ),
        category(
            "age_restriction",
            text("YJlvBM"),
            [
                toggle(
                    "age_restriction",
                    text("N9xEJF"),
                    () => useGuild().ownerConfiguredContentLevel === 3,
                    isOn => update({ ownerConfiguredContentLevel: isOn ? 3 : 0 }),
                    base,
                ),
            ],
            { subtitle: text("iyQQ62", { helpArticleLink: article("1500005292701") }) },
        ),
    ];
}

// ---- Security ----

function Security() {
    const level = useStateFromStores([GuildSettingsStore], () => GuildSettingsStore.getProps().mfaLevel);
    return (
        <div className={cl("security")}>
            <p>{text("Wi9LEV")}</p>
            <Button
                variant={level ? "danger" : "primary"}
                size="sm"
                disabled={!UserStore.getCurrentUser().mfaEnabled}
                onClick={() =>
                    GuildSettingsActions.updateMFALevel({
                        guildId: GuildSettingsStore.getGuildId(),
                        level: level ? 0 : 1,
                    })
                }
            >
                {text(level ? "MP0Ho+" : "yZcYGa")}
            </Button>
            <p>{text("FK0+iX", {})}</p>
        </div>
    );
}

