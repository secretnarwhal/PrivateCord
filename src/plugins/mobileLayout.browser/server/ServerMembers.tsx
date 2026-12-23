/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, getName, text } from "@plugins/mobileLayout.browser/common";
import { Empty, Row, SearchInput, UserAvatar } from "@plugins/mobileLayout.browser/ui";
import { openUserProfile } from "@utils/discord";
import { GuildMember } from "@vencord/discord-types";
import {
    FluxDispatcher,
    GuildMemberStore,
    GuildRoleStore,
    useEffect,
    useMemo,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";

const MAX_SHOWN = 200;

export const requestMembers = (guildId: string, query: string, userIds?: string[]) =>
    FluxDispatcher.dispatch({
        type: "GUILD_MEMBERS_REQUEST",
        guildIds: [guildId],
        ...(userIds ? { userIds } : { query, limit: 100 }),
    });

export function ServerMembers({ guildId }: { guildId: string }) {
    const [query, setQuery] = useState("");
    const members = useStateFromStores([GuildMemberStore], () => GuildMemberStore.getMembers(guildId));
    useEffect(() => {
        const timeout = setTimeout(() => requestMembers(guildId, query), query ? 300 : 0);
        return () => clearTimeout(timeout);
    }, [query]);

    const shown = useMemo(() => {
        const lowerQuery = query.toLowerCase();
        return members
            .map(member => ({ member, user: UserStore.getUser(member.userId) }))
            .filter(({ user }) => user)
            .map(({ member, user }) => ({ member, user, name: member.nick ?? getName(user) }))
            .filter(({ user, name }) => [name, user.username].some(name => name.toLowerCase().includes(lowerQuery)))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, MAX_SHOWN);
    }, [members, query]);

    return (
        <div className={cl("server-members")}>
            <SearchInput placeholder={text("qVQ9ud")} value={query} onChange={setQuery} />
            {shown.length === 0 && <Empty title={text("qVQ9ud")} text={text("oB9grQ")} />}
            {shown.map(({ member, user, name }) => (
                <Row
                    key={user.id}
                    icon={<UserAvatar user={user} size="SIZE_40" hasStatus={false} />}
                    label={name}
                    subLabel={
                        <>
                            {user.username}
                            <Roles member={member} />
                        </>
                    }
                    hasArrow
                    onClick={() => openUserProfile(user.id)}
                />
            ))}
        </div>
    );
}

function Roles({ member }: { member: GuildMember }) {
    const roles = GuildRoleStore.getSortedRoles(member.guildId).filter(({ id }) => member.roles.includes(id));
    return (
        roles.length > 0 && (
            <div className={cl("roles")}>
                {roles.map(({ id, name, colorString }) => (
                    <span key={id} style={{ "--color": colorString ?? "var(--text-muted)" } as any}>
                        {name}
                    </span>
                ))}
            </div>
        )
    );
}
