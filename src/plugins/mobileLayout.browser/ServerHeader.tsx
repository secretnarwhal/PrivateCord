/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Guild } from "@vencord/discord-types";
import { GuildMemberCountStore, useStateFromStores } from "@webpack/common";

import { openSearch } from "./ChannelDetails";
import { CalendarIcon, cl, MagnifyingGlassIcon, UserPlusIcon } from "./common";
import { Button, Icon } from "./ui";

// Discord's own button, which only exists for those who can invite people
const invite = () =>
    document
        .querySelector<HTMLElement>('header [class*="inviteButton_"]')
        ?.click();

export function ServerHeader({ guild, openEvents }: { guild: Guild; openEvents(): void }) {
    const count = useStateFromStores([GuildMemberCountStore], () =>
        GuildMemberCountStore.getMemberCount(guild.id),
    );
    return (
        <div className={cl("server-header")}>
            {count && (
                <div className={cl("members")}>
                    {count.toLocaleString()} {count === 1 ? "Member" : "Members"}
                    {guild.features.has("COMMUNITY") && "  •  Community"}
                </div>
            )}
            <div className={cl("actions")}>
                <Button size="sm" icon={MagnifyingGlassIcon} onClick={() => openSearch(guild.id)}>
                    Search
                </Button>
                <Button size="sm" aria-label="Invite" onClick={invite}>
                    <Icon as={UserPlusIcon} size={16} />
                </Button>
                <Button size="sm" aria-label="Events" onClick={openEvents}>
                    <Icon as={CalendarIcon} size={16} />
                </Button>
            </div>
        </div>
    );
}
