/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
    ArrowLargeLeftIcon,
    cl,
    getName,
    goTo,
    icon,
    IconType,
    text,
    TextIcon,
    XLargeIcon,
} from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openScreen } from "@plugins/mobileLayout.browser/overlays";
import { Group, Icon, Row, SearchInput, TextField, UserAvatar } from "@plugins/mobileLayout.browser/ui";
import { ChannelType } from "@vencord/discord-types/enums";
import {
    ChannelStore,
    Constants,
    GuildMemberStore,
    GuildRoleStore,
    GuildStore,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    UserStore,
    useState,
} from "@webpack/common";
import { ReactNode } from "react";

const MAX_MEMBERS = 100;
const OVERWRITE_ROLE = 0;
const OVERWRITE_MEMBER = 1;

const VoiceIcon = icon("VoiceNormalIcon");
const LockIcon = icon("LockIcon");
const FolderIcon = icon("FolderIcon");

interface ChannelKind {
    type: ChannelType;
    label: string;
    description?: string;
    icon: IconType;
    // The feature that the server needs
    feature?: string;
}

const KINDS: ChannelKind[] = [
    { type: ChannelType.GUILD_TEXT, label: "pnuRXC", description: "m8VZuv", icon: TextIcon },
    { type: ChannelType.GUILD_VOICE, label: "K3lovD", description: "pqfkoF", icon: VoiceIcon },
    { type: ChannelType.GUILD_FORUM, label: "eAVID5", description: "iZ5pgg", icon: icon("ForumIcon") },
    { type: ChannelType.GUILD_ANNOUNCEMENT, label: "qr9dEP", description: "gBkfzu", icon: icon("AnnouncementsIcon"), feature: "NEWS" },
    { type: ChannelType.GUILD_STAGE_VOICE, label: "pNWst0", description: "VPAwgo", icon: icon("StageIcon"), feature: "COMMUNITY" },
];

export interface CreateChannelProps {
    guildId: string;
    channelType: ChannelType;
    categoryId?: string;
    cloneChannelId?: string;
    onClose(): void;
}

export const openCreateChannel = (props: Omit<CreateChannelProps, "onClose">, host?: Element | null) =>
    openScreen(<CreateChannel {...props} onClose={closeOverlay} />, host);

// In place of Discord's own dialog
export const CreateChannelDialog = (props: CreateChannelProps) => (
    <div className={cl("screen-overlay")} role="dialog">
        <CreateChannel {...props} />
    </div>
);

const isVocal = (type: ChannelType) =>
    type === ChannelType.GUILD_VOICE || type === ChannelType.GUILD_STAGE_VOICE;

export function CreateChannel({ guildId, channelType, categoryId, cloneChannelId, onClose }: CreateChannelProps) {
    const original = ChannelStore.getChannel(cloneChannelId!);
    const [type, setType] = useState(original?.type ?? channelType ?? ChannelType.GUILD_TEXT);
    const [name, setName] = useState(original?.name ?? "");
    const [isPrivate, setPrivate] = useState(false);
    const [isChoosing, setChoosing] = useState(false);
    const [allowed, setAllowed] = useState<Record<string, number>>({});
    const [error, setError] = useState<ReactNode>();
    const [isSubmitting, setSubmitting] = useState(false);

    const guild = GuildStore.getGuild(guildId);
    const isCategory = type === ChannelType.GUILD_CATEGORY;
    const hasNext = isPrivate && !isChoosing;

    async function create() {
        // Those who can see it can also connect
        const access = String(PermissionsBits.VIEW_CHANNEL | (isVocal(type) || isCategory ? PermissionsBits.CONNECT : 0n));
        const overwrites = [
            { id: guildId, type: OVERWRITE_ROLE, allow: "0", deny: access },
            ...Object.entries(allowed).map(([id, type]) => ({ id, type, allow: access, deny: "0" })),
        ];
        setSubmitting(true);
        try {
            const { body } = await RestAPI.post({
                url: Constants.Endpoints.GUILD_CHANNELS(guildId),
                body: {
                    type,
                    name,
                    parent_id: isCategory ? undefined : (original?.parent_id ?? categoryId),
                    bitrate: original?.bitrate || undefined,
                    user_limit: original?.userLimit || undefined,
                    permission_overwrites: isPrivate
                        ? overwrites
                        : Object.values(original?.permissionOverwrites ?? {}).map(({ id, type, allow, deny }) => ({
                              id,
                              type,
                              allow: String(allow),
                              deny: String(deny),
                          })),
                },
                oldFormErrors: true,
            });
            onClose();
            if (type === ChannelType.GUILD_TEXT) goTo(`/channels/${guildId}/${body.id}`);
        } catch (e: any) {
            setError(e.body?.name?.[0] ?? e.body?.message ?? text("QL1y93"));
            setChoosing(false);
        }
        setSubmitting(false);
    }

    return (
        <div className={cl("screen")}>
            <header className={cl("screen-header")}>
                <button
                    className={cl("back")}
                    aria-label={isChoosing ? "Back" : "Close"}
                    onClick={() => (isChoosing ? setChoosing(false) : onClose())}
                >
                    <Icon as={isChoosing ? ArrowLargeLeftIcon : XLargeIcon} />
                </button>
                <h1>{text(isChoosing ? "LR+Ptf" : isCategory ? "ISN+NM" : original ? "dEaPc4" : "fUYU+j")}</h1>
                <button
                    className={cl("text-button")}
                    disabled={!name || isSubmitting}
                    onClick={() => (hasNext ? setChoosing(true) : create())}
                >
                    {text(hasNext ? "PDTjLN" : "CumH4u")}
                </button>
            </header>
            {isChoosing ? (
                <AccessPicker guildId={guildId} allowed={allowed} setAllowed={setAllowed} />
            ) : (
                <div className={cl("screen-body", "fields")}>
                    <TextField
                        label={text(isCategory ? "OCAkGP" : "PVbHDl")}
                        description={original && text("s2ZzZZ", { name: original.name })}
                        value={name}
                        onChange={setName}
                        placeholder={text(isCategory ? "eTVbtx" : type === ChannelType.GUILD_FORUM ? "5z1Xat" : "bw/b8E")}
                        maxLength={100}
                        error={error}
                    />
                    {!isCategory && !original && (
                        <Group title={text("7ZcXG2")}>
                            {KINDS.filter(({ feature }) => !feature || guild.features.has(feature as any)).map(kind => (
                                <Row
                                    key={kind.type}
                                    icon={<Icon as={kind.icon} />}
                                    label={text(kind.label)}
                                    subLabel={text(kind.description!)}
                                    isSelected={kind.type === type}
                                    onClick={() => setType(kind.type)}
                                />
                            ))}
                        </Group>
                    )}
                    {!original && PermissionStore.can(PermissionsBits.MANAGE_ROLES, guild) && (
                        <Group note={text(isCategory ? "RQUk61" : isVocal(type) ? "cLjvKg" : "hfbjIH")}>
                            <Row
                                icon={<Icon as={isCategory ? FolderIcon : LockIcon} />}
                                label={text(isCategory ? "lEPAZ5" : "aUI70g")}
                                isOn={isPrivate}
                                onClick={() => setPrivate(!isPrivate)}
                            />
                        </Group>
                    )}
                </div>
            )}
        </div>
    );
}

function AccessPicker({
    guildId,
    allowed,
    setAllowed,
}: {
    guildId: string;
    allowed: Record<string, number>;
    setAllowed(allowed: Record<string, number>): void;
}) {
    const [query, setQuery] = useState("");
    const matches = (name: string) => name.toLowerCase().includes(query.toLowerCase());
    const roles = GuildRoleStore.getSortedRoles(guildId).filter(({ id, name }) => id !== guildId && matches(name));
    const members = GuildMemberStore.getMemberIds(guildId)
        .map(id => UserStore.getUser(id))
        .filter(user => user && !user.bot && matches(`${getName(user)} ${user.username}`))
        .slice(0, MAX_MEMBERS);

    function toggle(id: string, type: number) {
        const { [id]: current, ...others } = allowed;
        setAllowed(current === undefined ? { ...allowed, [id]: type } : others);
    }

    return (
        <div className={cl("screen-body", "fields")}>
            <SearchInput placeholder={text("TVZdKh")} value={query} onChange={setQuery} />
            {roles.length > 0 && (
                <Group title={text("LPJmL/")}>
                    {roles.map(({ id, name, colorString }) => (
                        <Row
                            key={id}
                            icon={
                                <span style={{ color: colorString ?? undefined }}>
                                    <Icon as={icon("ShieldUserIcon")} />
                                </span>
                            }
                            label={name}
                            isSelected={id in allowed}
                            onClick={() => toggle(id, OVERWRITE_ROLE)}
                        />
                    ))}
                </Group>
            )}
            {members.length > 0 && (
                <Group title={text("9Oq93m")}>
                    {members.map(user => (
                        <Row
                            key={user.id}
                            icon={<UserAvatar user={user} hasStatus={false} />}
                            label={getName(user)}
                            subLabel={user.username}
                            isSelected={user.id in allowed}
                            onClick={() => toggle(user.id, OVERWRITE_MEMBER)}
                        />
                    ))}
                </Group>
            )}
        </div>
    );
}
