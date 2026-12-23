/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getUserSettingLazy } from "@api/UserSettings";
import { cl, getName, icon, RelationshipActions } from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openSheet } from "@plugins/mobileLayout.browser/overlays";
import { Button, Empty, Group, Icon, Row, Sheet, Tabs, UserAvatar } from "@plugins/mobileLayout.browser/ui";
import { getGuildAcronym } from "@utils/discord";
import { findByCodeLazy, mapMangledModuleLazy } from "@webpack";
import {
    GuildStore,
    IconUtils,
    lodash,
    RelationshipStore,
    SortedGuildStore,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";
import { ReactNode } from "react";

import { getOriginal, SettingNode } from "./nodes";
import { openPage, Settings } from "./SettingsPage";

const DenyIcon = icon("DenyIcon");
const EyeSlashIcon = icon("EyeSlashIcon");
const ServerIcon = icon("ServerIcon");

// ---- Tabs ----

export function ContentTabs({ discord, games }: { discord: SettingNode[]; games: SettingNode[] }) {
    const [tab, setTab] = useState<"discord" | "games">("discord");
    return (
        <>
            <Tabs
                isSegmented
                tabs={[
                    { id: "discord", label: "Discord" },
                    { id: "games", label: "Connected Games" },
                ]}
                selected={tab}
                onSelect={setTab}
            />
            <Settings categories={tab === "discord" ? discord : games} />
        </>
    );
}

export function NoGames() {
    const hasGames = getOriginal("allow_game_friend_dms_setting")?.usePredicate?.();
    if (hasGames) return null;
    return (
        <div className={cl("intro-section")}>
            <b>No games Connected</b>
            <p>
                Want to connect a game to your account?{" "}
                <a
                    href="https://support.discord.com/hc/en-us/search?query=connect+game"
                    target="_blank"
                    rel="noreferrer"
                >
                    Learn how
                </a>
            </p>
        </div>
    );
}

// ---- Sensitive content ----

const Redaction = { UNSET: 0, SHOW: 1, BLUR: 2, BLOCK: 3 } as const;
const REDACTION_NAMES: Record<number, string> = {
    [Redaction.SHOW]: "Show",
    [Redaction.BLUR]: "Blur",
    [Redaction.BLOCK]: "Block",
};

const EXPLICIT = {
    setting: getUserSettingLazy("textAndImages", "explicitContentSettings")!,
    getValues: findByCodeLazy(".getSetting();return{explicitContentGuilds:"),
    prefix: "explicitContent",
};
const GORE = {
    setting: getUserSettingLazy("textAndImages", "goreContentSettings")!,
    getValues: findByCodeLazy(".getSetting();return{goreContentGuilds:"),
    prefix: "goreContent",
};
const SOURCES = [
    { key: "FriendDm", label: "Direct messages from friends" },
    { key: "NonFriendDm", label: "Direct messages from others" },
    { key: "Guilds", label: "Messages in server channels" },
];

function RedactionSheet({
    title,
    value,
    options,
    onSelect,
}: {
    title: string;
    value: number;
    options: number[];
    onSelect(value: number): void;
}) {
    return (
        <Sheet title={title}>
            <Group>
                {options.map(option => (
                    <Row
                        key={option}
                        label={REDACTION_NAMES[option]}
                        isSelected={option === value}
                        onClick={() => {
                            onSelect(option);
                            closeOverlay();
                        }}
                    />
                ))}
            </Group>
        </Sheet>
    );
}

function FilterRows({ filter: { setting, getValues, prefix } }: { filter: typeof EXPLICIT }) {
    const values = getValues(setting.useSetting());
    const isAdult = UserStore.getCurrentUser().nsfwAllowed !== false;

    return SOURCES.map(({ key, label }) => {
        const value = values[prefix + key];
        const isGuild = key === "Guilds";
        const options = [
            ...(isAdult ? [Redaction.SHOW] : []),
            Redaction.BLUR,
            ...(isGuild ? [] : [Redaction.BLOCK]),
        ];
        return (
            <Row
                key={key}
                label={label}
                trailing={<span className={cl("row-trailing")}>{REDACTION_NAMES[value]}</span>}
                hasArrow
                isDisabled={isGuild && !isAdult}
                onClick={() =>
                    openSheet(
                        <RedactionSheet
                            title={label}
                            value={value}
                            options={options}
                            onSelect={value =>
                                setting.updateSetting({
                                    ...getValues(setting.getSetting()),
                                    [prefix + key]: value,
                                })
                            }
                        />,
                    )
                }
            />
        );
    });
}

const SensitiveFilters = () => (
    <div className={cl("settings")}>
        <Group
            title="Mature Sexual Media"
            note="Helps detect image-based media that may contain sexually explicit or suggestive material involving adults."
        >
            <FilterRows filter={EXPLICIT} />
        </Group>
        <Group
            title="Graphic Media"
            note="Helps detect image-based media that may contain violent or potentially disturbing visual content."
        >
            <FilterRows filter={GORE} />
        </Group>
    </div>
);

export const openSensitiveFilters = () => openPage("Sensitive content filters", <SensitiveFilters />);

// ---- Settings of one server ----

const ALL_SERVERS = "0";
const { useSelectedGuild } = mapMangledModuleLazy('selectedGuildId:"0"', {
    useSelectedGuild: (m: any) => typeof m?.getState === "function",
}) as {
    useSelectedGuild: {
        (): { selectedGuildId: string; setSelectedGuildId(id: string): void };
        getState(): { selectedGuildId: string };
    };
};

const RestrictedGuilds = getUserSettingLazy<string[]>("privacy", "restrictedGuildIds")!;
const MessageRequestGuilds = getUserSettingLazy<string[]>("privacy", "messageRequestRestrictedGuildIds")!;
const ActivityGuilds = getUserSettingLazy<string[]>("privacy", "activityRestrictedGuildIds")!;
const JoiningGuilds = getUserSettingLazy<string[]>("privacy", "activityJoiningRestrictedGuildIds")!;

const GuildIcon = ({ id }: { id: string }) => {
    const guild = GuildStore.getGuild(id);
    return guild.icon ? (
        <img
            className={cl("server-icon")}
            src={IconUtils.getGuildIconURL({ id, icon: guild.icon, size: 64 })}
            alt=""
        />
    ) : (
        <span className={cl("server-icon")}>{getGuildAcronym(guild)}</span>
    );
};

function ServerSheet() {
    const { selectedGuildId, setSelectedGuildId } = useSelectedGuild();
    const guildIds = useStateFromStores([SortedGuildStore], () => SortedGuildStore.getFlattenedGuildIds());

    function select(id: string) {
        setSelectedGuildId(id);
        closeOverlay();
    }

    return (
        <Sheet title="Select a server">
            <Group>
                <Row
                    icon={<Icon as={ServerIcon} />}
                    label="All servers"
                    isSelected={selectedGuildId === ALL_SERVERS}
                    onClick={() => select(ALL_SERVERS)}
                />
                {guildIds.map(id => (
                    <Row
                        key={id}
                        icon={<GuildIcon id={id} />}
                        label={GuildStore.getGuild(id).name}
                        isSelected={selectedGuildId === id}
                        onClick={() => select(id)}
                    />
                ))}
            </Group>
        </Sheet>
    );
}

export function ServerRow() {
    const { selectedGuildId } = useSelectedGuild();
    const customized = new Set([
        ...RestrictedGuilds.useSetting(),
        ...MessageRequestGuilds.useSetting(),
        ...ActivityGuilds.useSetting(),
        ...JoiningGuilds.useSetting(),
    ]).size;
    const isAll = selectedGuildId === ALL_SERVERS;

    return (
        <Row
            icon={isAll ? <Icon as={ServerIcon} /> : <GuildIcon id={selectedGuildId} />}
            label={isAll ? "All servers" : GuildStore.getGuild(selectedGuildId).name}
            subLabel={
                isAll &&
                customized > 0 &&
                `${customized} ${customized === 1 ? "server has" : "servers have"} custom settings`
            }
            hasArrow
            onClick={() => openSheet(<ServerSheet />)}
        />
    );
}

export const useHasSelectedServer = () => useSelectedGuild().selectedGuildId !== ALL_SERVERS;

const guildSwitch = (setting: typeof ActivityGuilds) => ({
    useValue: () => !setting.useSetting().includes(useSelectedGuild().selectedGuildId),
    setValue(isAllowed: boolean) {
        const { selectedGuildId } = useSelectedGuild.getState();
        const others = setting.getSetting().filter(id => id !== selectedGuildId);
        setting.updateSetting(isAllowed ? others : [...others, selectedGuildId]);
    },
});
export const activityStatus = guildSwitch(ActivityGuilds);
export const activityJoining = guildSwitch(JoiningGuilds);

// ---- Blocked & ignored ----

const ACTIONS = {
    blocked: {
        getIds: () => RelationshipStore.getBlockedIDs(),
        title: "Blocked accounts",
        action: "Unblock",
        empty: "You don't have any blocked users",
        Icon: DenyIcon,
    },
    ignored: {
        getIds: () => RelationshipStore.getIgnoredIDs(),
        title: "Ignored accounts",
        action: "Unignore",
        empty: "You don't have any ignored accounts",
        Icon: EyeSlashIcon,
    },
};
type Kind = keyof typeof ACTIONS;

const useRestricted = (kind: Kind) =>
    useStateFromStores([RelationshipStore], () => [...ACTIONS[kind].getIds()], [kind], lodash.isEqual);

const countAccounts = (count: number, adjective = "") =>
    `${count} ${adjective}${count === 1 ? "account" : "accounts"}`;

function RestrictedUsers({ kind }: { kind: Kind }) {
    const { action, empty } = ACTIONS[kind];
    const users = useRestricted(kind).map(id => UserStore.getUser(id)).filter(Boolean);
    if (!users.length) return <Empty title={empty} />;

    return (
        <Group title={countAccounts(users.length, `${kind} `)}>
            {users.map(user => (
                <Row
                    key={user.id}
                    icon={<UserAvatar user={user} hasStatus={false} />}
                    label={getName(user)}
                    trailing={
                        <Button
                            size="sm"
                            onClick={() =>
                                kind === "blocked"
                                    ? RelationshipActions.unblockUser(user.id, { location: "Settings" })
                                    : RelationshipActions.unignoreUser(user.id, "Settings")
                            }
                        >
                            {action}
                        </Button>
                    }
                />
            ))}
        </Group>
    );
}

export const RestrictedRow = ({ kind }: { kind: Kind }): ReactNode => {
    const { title, Icon: KindIcon } = ACTIONS[kind];
    return (
        <Row
            icon={<Icon as={KindIcon} />}
            label={title}
            subLabel={countAccounts(useRestricted(kind).length)}
            hasArrow
            onClick={() => openPage(title, <RestrictedUsers kind={kind} />)}
        />
    );
};
