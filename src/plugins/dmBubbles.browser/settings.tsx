/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { sendToAndroidApp } from "@utils/androidApp";
import { OptionType } from "@utils/types";

export const settings = definePluginSettings({
    bubbleByDefault: {
        type: OptionType.BOOLEAN,
        description: "Show a bubble when anyone messages you. Change it for one person by long pressing them in your DM list",
        default: true
    },
    systemSettings: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={() => sendToAndroidApp({ type: "settings" })}>Open Android bubble settings</Button>
    }
}).withPrivateSettings<{ perUser?: Record<string, boolean>; }>();

export const shouldBubble = (userId: string) => settings.store.perUser?.[userId] ?? settings.store.bubbleByDefault;
