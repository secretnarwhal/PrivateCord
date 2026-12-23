/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, getName, icon, PlusLargeIcon, text } from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openSheet } from "@plugins/mobileLayout.browser/overlays";
import {
    BackButton,
    Button,
    Group,
    Icon,
    IconButton,
    Row,
    SearchInput,
    Sheet,
    TextField,
    UserAvatar,
} from "@plugins/mobileLayout.browser/ui";
import { Guild, Role } from "@vencord/discord-types";
import { findByPropsLazy } from "@webpack";
import {
    Alerts,
    Constants,
    GuildMemberStore,
    GuildRoleStore,
    GuildStore,
    lodash,
    PermissionStore,
    RestAPI,
    showToast,
    useEffect,
    useMemo,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";
import { ReactNode } from "react";

import { DragHandle } from "./DragHandle";
import { requestMembers } from "./ServerMembers";
import { openInView } from "./SettingsView";

type RoleChanges = Partial<Pick<Role, "name" | "color" | "hoist" | "mentionable" | "permissions">>;

const RoleActions = findByPropsLazy("batchRoleUpdate", "updateRole") as {
    createRole(
        guildId: string,
        name?: string,
        color?: number,
        colors?: object,
        options?: { skipSelect: boolean },
    ): Promise<Role>;
    updateRole(guildId: string, roleId: string, changes: object): Promise<void>;
    deleteRole(guildId: string, roleId: string): void;
    batchRoleUpdate(guildId: string, positions: { id: string; position: number }[]): Promise<void>;
};
const PermissionSpecs = findByPropsLazy("getGuildPermissionSpecMap") as {
    generateGuildPermissionSpec(guild: Guild): {
        title: string;
        permissions: { title: string; description: ReactNode; flag: bigint }[];
    }[];
};

const ShieldUserIcon = icon("ShieldUserIcon");
const GroupIcon = icon("GroupIcon");

const MAX_MEMBERS = 100;
const COLORS = [
    0x1abc9c, 0x2ecc71, 0x3498db, 0x9b59b6, 0xe91e63, 0xf1c40f, 0xe67e22, 0xe74c3c, 0x95a5a6, 0x607d8b,
    0x11806a, 0x1f8b4c, 0x206694, 0x71368a, 0xad1457, 0xc27c0e, 0xa84300, 0x992d22, 0x979c9f, 0x546e7a,
];

const toHex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
const showError = () => showToast({ text: text("QL1y93") });

const RoleIcon = ({ color }: { color: number }) => (
    <span className={cl("role-icon")} style={{ background: color ? toHex(color) : undefined }}>
        <Icon as={ShieldUserIcon} size={20} />
    </span>
);

// Only the roles below one's own can be edited
const canEdit = (guild: Guild, role: Role) =>
    PermissionStore.isRoleHigher(guild, PermissionStore.getHighestRole(guild), role);

const Header = ({ title, subtitle, children }: { title: ReactNode; subtitle?: ReactNode; children?: ReactNode }) => (
    <header className={cl("screen-header")}>
        <BackButton />
        <h1>
            {title}
            {subtitle && <small>{subtitle}</small>}
        </h1>
        {children}
    </header>
);

// ---- List ----

export function ServerRoles({ guildId }: { guildId: string }) {
    const guild = GuildStore.getGuild(guildId);
    const [query, setQuery] = useState("");
    const [order, setOrder] = useState<string[]>();
    const roles = useStateFromStores([GuildRoleStore], () => GuildRoleStore.getSortedRoles(guildId));
    const everyone = useStateFromStores([GuildRoleStore], () => GuildRoleStore.getEveryoneRole(guild));
    const [counts, setCounts] = useState<Record<string, number>>({});
    useEffect(() => {
        RestAPI.get({ url: Constants.Endpoints.GUILD_ROLE_MEMBER_COUNTS(guildId) }).then(
            ({ body }) => setCounts(body),
            () => {},
        );
    }, []);

    const others = roles.filter(({ id }) => id !== everyone.id);
    const shown = order
        ? order.map(id => others.find(role => role.id === id)!).filter(Boolean)
        : others.filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()));

    async function create() {
        try {
            const role = await RoleActions.createRole(guildId, undefined, undefined, undefined, { skipSelect: true });
            openRole(guild, role.id);
        } catch {
            showError();
        }
    }

    async function onReorder() {
        if (!order) return setOrder(others.map(({ id }) => id));
        const positions = order
            .map((id, i) => ({ id, position: order.length - i }))
            .filter(({ id, position }) => GuildRoleStore.getRole(guildId, id)?.position !== position);
        if (positions.length) await RoleActions.batchRoleUpdate(guildId, positions).catch(showError);
        setOrder(undefined);
    }

    return (
        <div className={cl("screen")}>
            <Header title={text("LPJmL/")}>
                {others.length > 1 && (
                    <button className={cl("text-button")} onClick={onReorder}>
                        {text(order ? "i4jeWR" : "0dOFq+")}
                    </button>
                )}
            </Header>
            <div className={cl("screen-body", "fields", "above-button")}>
                {!order && others.length > 0 && (
                    <SearchInput placeholder={text("Sojqsr")} value={query} onChange={setQuery} />
                )}
                {others.length === 0 && (
                    <div className={cl("empty")}>
                        <h2>{text("ALlnbi")}</h2>
                        <p>{text("1ydhVp")}</p>
                    </div>
                )}
                {!order && (
                    <Group>
                        <Row
                            icon={<Icon as={GroupIcon} />}
                            label="@everyone"
                            subLabel={text("72gF3G")}
                            hasArrow
                            onClick={() => openPermissions(guild, everyone.id)}
                        />
                    </Group>
                )}
                {shown.length > 0 && (
                    <Group title={text("38N3Vz", { numRoles: others.length })}>
                        {shown.map(role => {
                            const isEditable = canEdit(guild, role);
                            return (
                                <div key={role.id} data-id={isEditable ? role.id : undefined}>
                                    <Row
                                        icon={<RoleIcon color={role.color} />}
                                        label={role.name}
                                        subLabel={text("CxSA5N", { members: counts[role.id] ?? 0 })}
                                        trailing={
                                            order
                                                ? isEditable && <DragHandle id={role.id} order={order} setOrder={setOrder} />
                                                : !isEditable && <Icon as={icon("LockIcon")} size={16} />
                                        }
                                        hasArrow={!order}
                                        onClick={() => !order && openRole(guild, role.id)}
                                    />
                                </div>
                            );
                        })}
                    </Group>
                )}
            </div>
            {!order && (
                <div className={cl("floating-button")}>
                    <Button icon={PlusLargeIcon} variant="primary" onClick={create}>
                        {text("AbxKtv")}
                    </Button>
                </div>
            )}
        </div>
    );
}

// ---- Role ----

function useRole(guild: Guild, roleId: string) {
    const role = useStateFromStores([GuildRoleStore], () => GuildRoleStore.getRole(guild.id, roleId));
    const [changes, setChanges] = useState<RoleChanges>({});
    const edited = { ...role, ...changes };
    const hasChanges = role && Object.keys(changes).some(key => edited[key] !== role[key]);

    async function save() {
        try {
            const { color, permissions, ...others } = changes;
            await RoleActions.updateRole(guild.id, roleId, {
                ...others,
                ...(permissions !== undefined && { permissions: String(permissions) }),
                ...(color !== undefined && {
                    color,
                    colors: { primary_color: color, secondary_color: null, tertiary_color: null },
                }),
            });
            setChanges({});
        } catch {
            showError();
        }
    }

    return {
        role: edited,
        isLocked: !role || !canEdit(guild, role),
        change: (changed: RoleChanges) => setChanges(changes => ({ ...changes, ...changed })),
        saveButton: hasChanges && (
            <button className={cl("text-button")} disabled={!edited.name} onClick={save}>
                {text("TY+auE")}
            </button>
        ),
    };
}

const openRole = (guild: Guild, roleId: string) => openInView(<RoleEditor guild={guild} roleId={roleId} />);
const openPermissions = (guild: Guild, roleId: string) =>
    openInView(<RolePermissions guild={guild} roleId={roleId} />);

function RoleEditor({ guild, roleId }: { guild: Guild; roleId: string }) {
    const { role, isLocked, change, saveButton } = useRole(guild, roleId);

    const remove = () =>
        Alerts.show({
            title: text("FiMFTZ", { name: role.name }),
            body: text("TEKiiP"),
            cancelText: text("gm1Vej"),
            confirmText: text("p89ACt"),
            onConfirm() {
                RoleActions.deleteRole(guild.id, roleId);
                closeOverlay();
            },
        });

    return (
        <div className={cl("screen")}>
            <Header title={role.name} subtitle={text("XPGZXP")}>
                {saveButton}
            </Header>
            <div className={cl("screen-body", "fields")}>
                {role.managed && <p className={cl("notice")}>{text("k5d7DJ")}</p>}
                <TextField
                    label={text("dLbkBk")}
                    value={role.name ?? ""}
                    maxLength={100}
                    disabled={isLocked}
                    onChange={name => change({ name })}
                />
                <Group>
                    <Row
                        label={text("5NC5YW")}
                        trailing={
                            <span className={cl("row-trailing", "role-color")}>
                                {role.color ? toHex(role.color) : text("ERaS6f")}
                                <i style={{ background: role.color ? toHex(role.color) : undefined }} />
                            </span>
                        }
                        hasArrow
                        isDisabled={isLocked}
                        onClick={() => openSheet(<ColorPicker color={role.color} onSelect={color => change({ color })} />)}
                    />
                </Group>
                <Group>
                    <Row
                        label={text("iVW5w4")}
                        subLabel={text("vceJPk")}
                        isOn={!!role.hoist}
                        isDisabled={isLocked}
                        onClick={() => change({ hoist: !role.hoist })}
                    />
                    <Row
                        label={text("DTXoJQ", {})}
                        isOn={!!role.mentionable}
                        isDisabled={isLocked}
                        onClick={() => change({ mentionable: !role.mentionable })}
                    />
                </Group>
                <Group>
                    <Row label={text("xrmhRX")} hasArrow onClick={() => openPermissions(guild, roleId)} />
                    <Row
                        label={text("9Oq93m")}
                        hasArrow
                        onClick={() => openInView(<RoleMembers guild={guild} roleId={roleId} />)}
                    />
                </Group>
                {!isLocked && !role.managed && (
                    <Group>
                        <Row label={text("c9ej8n")} isDanger onClick={remove} />
                    </Group>
                )}
            </div>
        </div>
    );
}

function ColorPicker({ color, onSelect }: { color: number; onSelect(color: number): void }) {
    const [hex, setHex] = useState(color ? toHex(color) : "");

    function select(color: number) {
        onSelect(color);
        closeOverlay();
    }

    return (
        <Sheet title={text("5NC5YW")}>
            <div className={cl("colors")}>
                {[0, ...COLORS].map(option => (
                    <button
                        key={option}
                        aria-label={option ? toHex(option) : text("ERaS6f")}
                        aria-pressed={option === color}
                        style={{ background: option ? toHex(option) : undefined }}
                        onClick={() => select(option)}
                    />
                ))}
            </div>
            <TextField label={text("FHBa/1")} placeholder="#5865f2" maxLength={7} value={hex} onChange={setHex} />
            <Button
                variant="primary"
                disabled={!/^#?[\da-f]{6}$/i.test(hex)}
                onClick={() => select(parseInt(hex.replace("#", ""), 16))}
            >
                {text("TY+auE")}
            </Button>
        </Sheet>
    );
}

function RolePermissions({ guild, roleId }: { guild: Guild; roleId: string }) {
    const [query, setQuery] = useState("");
    const { role, isLocked, change, saveButton } = useRole(guild, roleId);
    const groups = useMemo(() => PermissionSpecs.generateGuildPermissionSpec(guild), []);
    const matches = ({ title }: { title: string }) => title.toLowerCase().includes(query.trim().toLowerCase());

    return (
        <div className={cl("screen")}>
            <Header title={text("xrmhRX")} subtitle={role.name}>
                {saveButton}
            </Header>
            <div className={cl("screen-body", "fields")}>
                <SearchInput value={query} onChange={setQuery} />
                {groups
                    .map(({ title, permissions }) => ({ title, permissions: permissions.filter(matches) }))
                    .filter(({ permissions }) => permissions.length)
                    .map(({ title, permissions }) => (
                        <Group key={title} title={title}>
                            {permissions.map(({ title, description, flag }) => (
                                <Row
                                    key={String(flag)}
                                    label={title}
                                    subLabel={description}
                                    isOn={(role.permissions & flag) === flag}
                                    // Nobody can give what they don't have
                                    isDisabled={isLocked || !PermissionStore.can(flag, guild)}
                                    onClick={() => change({ permissions: role.permissions ^ flag })}
                                />
                            ))}
                        </Group>
                    ))}
            </div>
        </div>
    );
}

// ---- Members of a role ----

function useMembers(guildId: string, query: string, isShown: (roles: string[]) => boolean) {
    const members = useStateFromStores(
        [GuildMemberStore],
        () => GuildMemberStore.getMembers(guildId),
        [guildId],
        lodash.isEqual,
    );
    return members
        .filter(({ roles }) => isShown(roles))
        .map(({ userId, nick }) => ({ user: UserStore.getUser(userId), nick }))
        .filter(({ user }) => user)
        .map(({ user, nick }) => ({ user, name: nick ?? getName(user) }))
        .filter(({ user, name }) => `${name} ${user.username}`.toLowerCase().includes(query.trim().toLowerCase()))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, MAX_MEMBERS);
}

function RoleMembers({ guild, roleId }: { guild: Guild; roleId: string }) {
    const [query, setQuery] = useState("");
    const { role, isLocked } = useRole(guild, roleId);
    const members = useMembers(guild.id, query, roles => roles.includes(roleId));
    const isFixed = isLocked || role.managed;
    useEffect(() => {
        // Only the ids of those that aren't known yet
        RestAPI.get({ url: Constants.Endpoints.GUILD_ROLE_MEMBER_IDS(guild.id, roleId) }).then(
            ({ body }) => requestMembers(guild.id, "", body),
            () => {},
        );
    }, []);

    const remove = (userId: string, name: string) =>
        Alerts.show({
            title: text("N86XcP"),
            body: `${name} – ${role.name}`,
            cancelText: text("ETE/oC"),
            confirmText: text("N86XcP"),
            async onConfirm() {
                const roles = GuildMemberStore.getMember(guild.id, userId)!.roles.filter(id => id !== roleId);
                await RestAPI.patch({
                    url: Constants.Endpoints.GUILD_MEMBER(guild.id, userId),
                    body: { roles },
                }).catch(showError);
            },
        });

    return (
        <div className={cl("screen")}>
            <Header title={text("9Oq93m")} subtitle={role.name} />
            <div className={cl("screen-body", "fields")}>
                <SearchInput placeholder={text("qVQ9ud")} value={query} onChange={setQuery} />
                <Group>
                    {!isFixed && (
                        <Row
                            icon={<Icon as={icon("CirclePlusIcon")} />}
                            label={text("ZYOK46")}
                            hasArrow
                            onClick={() => openSheet(<AddMembers guildId={guild.id} roleId={roleId} />)}
                        />
                    )}
                    {members.map(({ user, name }) => (
                        <Row
                            key={user.id}
                            icon={<UserAvatar user={user} hasStatus={false} />}
                            label={name}
                            subLabel={user.username}
                            trailing={
                                !isFixed && (
                                    <IconButton
                                        icon={icon("CircleXIcon")}
                                        label={text("N86XcP")}
                                        onClick={() => remove(user.id, name)}
                                    />
                                )
                            }
                        />
                    ))}
                </Group>
            </div>
        </div>
    );
}

function AddMembers({ guildId, roleId }: { guildId: string; roleId: string }) {
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState<string[]>([]);
    const members = useMembers(guildId, query, roles => !roles.includes(roleId));
    useEffect(() => {
        const timeout = setTimeout(() => requestMembers(guildId, query), 300);
        return () => clearTimeout(timeout);
    }, [query]);

    async function add() {
        closeOverlay();
        await RestAPI.patch({
            url: Constants.Endpoints.GUILD_ROLE_MEMBERS(guildId, roleId),
            body: { member_ids: selected },
        }).catch(showError);
    }

    return (
        <Sheet title={text("ZYOK46")}>
            <SearchInput placeholder={text("qVQ9ud")} value={query} onChange={setQuery} />
            <Group>
                {members.map(({ user, name }) => (
                    <Row
                        key={user.id}
                        icon={<UserAvatar user={user} hasStatus={false} />}
                        label={name}
                        subLabel={user.username}
                        isSelected={selected.includes(user.id)}
                        onClick={() => setSelected(lodash.xor(selected, [user.id]))}
                    />
                ))}
            </Group>
            <div className={cl("sheet-footer")}>
                <Button variant="primary" disabled={!selected.length} onClick={add}>
                    {text("ZYOK46")}
                </Button>
            </div>
        </Sheet>
    );
}
