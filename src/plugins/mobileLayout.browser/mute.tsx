/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { MuteConfig } from "@vencord/discord-types";
import { findByPropsLazy } from "@webpack";
import { i18n } from "@webpack/common";
import { ReactNode } from "react";

import { text } from "./common";
import { closeOverlay, openSheet } from "./overlays";
import { Group, Row, Sheet } from "./ui";

const LABEL = { object: "Mobile Layout" };
const MINUTE = 60;
const DURATIONS = [
    { label: "8ot6gv", seconds: 15 * MINUTE },
    { label: "UMWBZr", seconds: 60 * MINUTE },
    { label: "QmYWtu", seconds: 3 * 60 * MINUTE },
    { label: "EpAXPC", seconds: 8 * 60 * MINUTE },
    { label: "755t4q", seconds: 24 * 60 * MINUTE },
    { label: "r3LawO", seconds: -1 },
];

const NotificationSettings = findByPropsLazy("updateChannelOverrideSettings") as {
    updateGuildNotificationSettings(guildId: string, settings: object, label: object): void;
    updateChannelOverrideSettings(options: {
        guildId: string | null;
        channelId: string;
        settings: object;
        label: object;
    }): void;
};

export const updateGuildSettings = (guildId: string, settings: object) =>
    NotificationSettings.updateGuildNotificationSettings(guildId, settings, LABEL);

export const updateChannelSettings = (
    { id, guild_id }: { id: string; guild_id?: string },
    settings: object,
) =>
    NotificationSettings.updateChannelOverrideSettings({
        guildId: guild_id ?? null,
        channelId: id,
        settings,
        label: LABEL,
    });

function openDurations(name: string, update: (settings: object) => void) {
    openSheet(
        <Sheet title={text("J+7D9E", { name })}>
            <Group>
                {DURATIONS.map(({ label, seconds }) => (
                    <Row
                        key={seconds}
                        label={text(label)}
                        onClick={() => {
                            const end = new Date(Date.now() + seconds * 1000);
                            update({
                                muted: true,
                                mute_config: {
                                    selected_time_window: seconds,
                                    end_time: seconds > 0 ? end.toISOString() : null,
                                },
                            });
                            closeOverlay();
                        }}
                    />
                ))}
            </Group>
        </Sheet>,
    );
}

export const openMute = (channel: { id: string; guild_id?: string }, name: string) =>
    openDurations(name, settings => updateChannelSettings(channel, settings));

export const openGuildMute = (guildId: string, name: string) =>
    openDurations(name, settings => updateGuildSettings(guildId, settings));

export const unmute = (channel: { id: string; guild_id?: string }) =>
    updateChannelSettings(channel, { muted: false });

export const unmuteGuild = (guildId: string) => updateGuildSettings(guildId, { muted: false });

// The messages are the ones without and with a time
export function getMutedText([always, until]: [string, string], config: MuteConfig | null): ReactNode {
    if (!config?.end_time) return text(always);
    return text(until, {
        endTime: new Date(config.end_time).toLocaleString(i18n.intl.currentLocale, {
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
        }),
        endTimeHook: (children: ReactNode) => children,
    });
}
