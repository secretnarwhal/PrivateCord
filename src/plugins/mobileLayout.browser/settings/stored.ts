/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";
import { UserSettingsActionCreators, UserSettingsProtoStore, useStateFromStores } from "@webpack/common";

// Settings of this device. They are changed on the app's own settings pages
export const settings = definePluginSettings({
    zoom: { type: OptionType.CUSTOM, default: 100 },
    usesInAppBrowser: { type: OptionType.CUSTOM, default: true },
    animatesNameplate: { type: OptionType.CUSTOM, default: true },
    animatesDecoration: { type: OptionType.CUSTOM, default: true },
});

export interface AccountSetting<T> {
    getSetting(): T;
    useSetting(): T;
    updateSetting(value: T): void;
}

// Settings that Discord syncs between the phone apps, but that its website has no use for
function accountSetting<T>(group: string, name: string, fallback: T, isWrapped = true) {
    function getSetting(): T {
        const value = (UserSettingsProtoStore.settings as any)[group]?.[name];
        return isWrapped ? value?.value ?? fallback : value || fallback;
    }

    return {
        getSetting,
        useSetting: () => useStateFromStores([UserSettingsProtoStore], getSetting),
        updateSetting(value: T) {
            UserSettingsActionCreators.PreloadedUserSettingsActionCreators.updateAsync(
                group,
                (group: any) => {
                    group[name] = isWrapped ? { value } : value;
                },
                0,
            );
        },
    } satisfies AccountSetting<T>;
}

export const MessagePreviews = accountSetting("appearance", "messagePreviews", "all");
export const ActivityCardsDisabled = accountSetting("appearance", "happeningNowCardsDisabled", false);
export const DmSafetyAlerts = accountSetting("privacy", "inappropriateConversationWarnings", true);
export const FriendDiscovery = accountSetting("privacy", "friendDiscoveryFlags", 0);
export const EmojiSuggestions = accountSetting("textAndImages", "inlineEmojiSuggestionsEnabled", true);
export const VoiceActivityAlerts = accountSetting("notifications", "enableVoiceActivityNotifications", true);
export const StatusAlerts = accountSetting("notifications", "customStatusPushNotifications", 0, false);
export const StatusPush = { ENABLED: 1, DISABLED: 2 } as const;
export const GamingActivityAlerts = accountSetting("notifications", "enableFriendGamingActivityNotifications", true);
export const SummaryAlerts = accountSetting("notifications", "enableSummaryReminderNotifications", true);
export const InAppNotifications = accountSetting("notifications", "showInAppNotifications", true);

export const SwipeMode = { DETAILS: 1, REPLY: 2 } as const;
export const SwipeRightToLeft = accountSetting<number>("appearance", "swipeRightToLeftMode", SwipeMode.REPLY, false);

interface ReactionEmoji {
    emojiId?: string;
    emojiName?: string;
    animated?: boolean;
    disableDoubleTap?: { value: boolean };
}

export const DoubleTapEmoji = accountSetting<ReactionEmoji>(
    "textAndImages",
    "defaultReactionEmoji",
    {},
    false,
);
