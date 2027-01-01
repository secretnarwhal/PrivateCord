/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
    cl,
    icon,
    IconType,
    PlusLargeIcon,
    text,
    TextIcon,
} from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openSheet } from "@plugins/mobileLayout.browser/overlays";
import { BackButton, Button, Group, Icon, Row, Sheet } from "@plugins/mobileLayout.browser/ui";
import { Channel } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import { ChannelStore, Constants, RestAPI, showToast, useRef, useState, useStateFromStores } from "@webpack/common";
import { ReactNode } from "react";

import { openCreateChannel } from "./CreateChannel";
import { DragHandle } from "./DragHandle";

const GuildCategoryStore = findStoreLazy("GuildCategoryStore");
const ChannelSettingsActions = findByPropsLazy("selectPermissionOverwrite", "saveChannel") as {
    open(channelId: string): void;
};

const ICONS: Partial<Record<ChannelType, IconType>> = {
    [ChannelType.GUILD_VOICE]: icon("VoiceNormalIcon"),
    [ChannelType.GUILD_STAGE_VOICE]: icon("StageIcon"),
    [ChannelType.GUILD_FORUM]: icon("ForumIcon"),
    [ChannelType.GUILD_ANNOUNCEMENT]: icon("AnnouncementsIcon"),
};
export const getChannelIcon = (type: ChannelType) => ICONS[type] ?? TextIcon;

// Every category followed by its channels, starting with those that have none
function getChannelIds(guildId: string): string[] {
    const categories = GuildCategoryStore.getCategories(guildId);
    return categories._categories.flatMap(({ channel }: { channel: Channel }) => [
        ...(channel.id === "null" ? [] : [channel.id]),
        ...categories[channel.id].map(({ channel }) => channel.id),
    ]);
}

const isCategory = (id: string) => ChannelStore.getChannel(id)?.type === ChannelType.GUILD_CATEGORY;

async function saveOrder(guildId: string, ids: string[]) {
    let parentId: string | null = null;
    const changes = ids.map((id, position) => {
        if (isCategory(id)) {
            parentId = id;
            return { id, position };
        }
        return { id, position, parent_id: parentId };
    });
    try {
        await RestAPI.patch({ url: Constants.Endpoints.GUILD_CHANNELS(guildId), body: changes });
    } catch {
        showToast({ text: text("QL1y93") });
    }
}

export function ServerChannels({ guildId }: { guildId: string }) {
    const ids = useStateFromStores([GuildCategoryStore, ChannelStore], () => getChannelIds(guildId), [guildId], (a, b) => a.join() === b.join());
    const [order, setOrder] = useState<string[]>();
    const listRef = useRef<HTMLDivElement>(null);
    const shown = order ?? ids;

    async function onHeaderClick() {
        if (order) await saveOrder(guildId, order);
        setOrder(order ? undefined : ids);
    }

    return (
        <div className={cl("screen")}>
            <header className={cl("screen-header")}>
                <BackButton />
                <h1>{text("OGiMXJ")}</h1>
                <button className={cl("text-button")} onClick={onHeaderClick}>
                    {text(order ? "i4jeWR" : "0dOFq+")}
                </button>
            </header>
            <div className={cl("screen-body", "server-channels")} ref={listRef}>
                {shown.map(id => (
                    <ChannelItem
                        key={id}
                        id={id}
                        handle={order && <DragHandle id={id} order={order} setOrder={setOrder} />}
                    />
                ))}
            </div>
            {!order && (
                <div className={cl("floating-button")}>
                    <Button icon={PlusLargeIcon} variant="primary" onClick={() => openCreateSheet(guildId, listRef.current)}>
                        {text("CumH4u")}
                    </Button>
                </div>
            )}
        </div>
    );
}

function ChannelItem({ id, handle }: { id: string; handle?: ReactNode }) {
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(id));
    if (!channel) return null;
    const isHeader = channel.type === ChannelType.GUILD_CATEGORY;

    return (
        <div
            className={cl(isHeader ? "server-category" : "server-channel")}
            role="button"
            data-id={id}
            onClick={() => !handle && ChannelSettingsActions.open(id)}
        >
            {!isHeader && <Icon as={getChannelIcon(channel.type)} size={20} />}
            <span>{channel.name}</span>
            {handle}
        </div>
    );
}

function openCreateSheet(guildId: string, list: HTMLElement | null) {
    const host = list?.closest('[class*="standardSidebarView_"]');
    const open = (channelType: ChannelType) => {
        closeOverlay();
        openCreateChannel({ guildId, channelType }, host);
    };
    openSheet(
        <Sheet title={text("CumH4u")}>
            <Group>
                <Row label={text("vHCZwr")} onClick={() => open(ChannelType.GUILD_CATEGORY)} />
                <Row label={text("GK18KJ")} onClick={() => open(ChannelType.GUILD_TEXT)} />
            </Group>
        </Sheet>,
    );
}
