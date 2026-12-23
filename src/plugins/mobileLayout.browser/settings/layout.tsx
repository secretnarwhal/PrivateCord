/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getUserSettingLazy } from "@api/UserSettings";
import {
    BellIcon,
    BoostGemIcon,
    cl,
    FriendsIcon,
    GiftIcon,
    goTo,
    icon,
    IconType,
    ImageTextIcon,
    LinkIcon,
    NitroWheelIcon,
    QuestsIcon,
    SettingsIcon,
    ShopIcon,
} from "@plugins/mobileLayout.browser/common";
import { Icon, Row } from "@plugins/mobileLayout.browser/ui";
import { sendToAndroidApp } from "@utils/androidApp";
import { AccessibilityStore, lodash, SettingsRouter, UserStore, useStateFromStores } from "@webpack/common";

import {
    AuthenticatorRow,
    Devices,
    RestrictedNotice,
    SmsBackupRow,
    useDisplayName,
    useEmail,
    usePhone,
    useUsername,
} from "./account";
import {
    contrastSlider,
    Languages,
    noiseSuppression,
    openInputModes,
    openSwipeOptions,
    openThemes,
    ReactionEmojiRow,
    sensitivitySlider,
    setAutoSensitivity,
    useInputMode,
    useIsAutoSensitivity,
    useIsVoiceActivity,
    useLanguageName,
    useSwipeName,
    useThemeName,
} from "./app";
import { ConnectedApps } from "./connections";
import {
    category,
    custom,
    customRow,
    link,
    NodeType,
    original,
    originalWithNote,
    radio,
    setOriginals,
    SettingNode,
    toggle,
} from "./nodes";
import { openNodes } from "./SettingsPage";
import {
    activityJoining,
    activityStatus,
    ContentTabs,
    NoGames,
    openSensitiveFilters,
    RestrictedRow,
    ServerRow,
    useHasSelectedServer,
} from "./social";
import {
    ActivityCardsDisabled,
    DmSafetyAlerts,
    DoubleTapEmoji,
    EmojiSuggestions,
    FriendDiscovery,
    GamingActivityAlerts,
    InAppNotifications,
    MessagePreviews,
    settings,
    StatusAlerts,
    StatusPush,
    SummaryAlerts,
    VoiceActivityAlerts,
} from "./stored";

const UiDensity = getUserSettingLazy<number>("appearance", "uiDensity")!;
const Density = { COMPACT: 1, DEFAULT: 4 } as const;
const DiscoveryFlag = { PHONE: 1 << 1, EMAIL: 1 << 2 } as const;

const Link = ({ href, children }: { href: string; children: string }) => (
    <a href={href} target="_blank" rel="noreferrer">
        {children}
    </a>
);
const article = (id: string) => `https://support.discord.com/hc/en-us/articles/${id}`;

const discovery = (name: string, flag: number) =>
    toggle(
        `discovery_${name}`,
        name === "phone" ? "Phone" : "Email",
        () => (FriendDiscovery.useSetting() & flag) !== 0,
        isOn => {
            const flags = FriendDiscovery.getSetting();
            FriendDiscovery.updateSetting(isOn ? flags | flag : flags & ~flag);
        },
        {
            subtitle:
                name === "phone"
                    ? "People can add you by your phone number"
                    : "People can add you by your email",
        },
    );

const localToggle = (key: "animatesNameplate" | "animatesDecoration", title: string) =>
    toggle(
        key,
        title,
        () => settings.use([key])[key],
        value => (settings.store[key] = value),
    );

// ---- Pages, in the order of the real app ----

const account = () => [
    category("vc_mobile_account_notice", undefined, [
        custom("restricted_notice", "Blocked accounts", RestrictedNotice),
    ]),
    category("account_info_category", "Account Information", [
        ...original("account_info_username_setting", {
            title: "Username",
            useTrailingDecoration: useUsername,
        }),
        link("display_name", "Display Name", () => SettingsRouter.openUserSettings("profile_panel"), {
            useTrailingDecoration: useDisplayName,
        }),
        ...original("account_info_claim_account_setting"),
        ...original("account_info_email_setting", { title: "Email", useTrailingDecoration: useEmail }),
        ...original("account_info_phone_setting", { title: "Phone", useTrailingDecoration: usePhone }),
        ...original("account_info_age_group_verify_setting"),
        ...original("account_info_age_group_edit_setting"),
    ]),
    category("account_password_security_category", "How you sign into your account", [
        ...original("account_change_password_setting", { title: "Password" }),
        link(
            "security_keys",
            "Security Keys and Passkeys",
            () =>
                openNodes("Security Keys and Passkeys", [
                    category(
                        "security_keys_category",
                        undefined,
                        original("security_keys_list"),
                    ),
                ]),
        ),
        customRow("authenticator_enable", "Authenticator App", AuthenticatorRow),
        link(
            "backup_codes",
            "View Backup Codes",
            () =>
                openNodes("View Backup Codes", [
                    category("backup_codes_category", undefined, original("backup_codes_setting")),
                ]),
            { usePredicate: lodash.first(original("backup_codes_category"))?.usePredicate },
        ),
        ...original("authenticator_app_disable_button", {
            title: "Remove Authenticator App",
            subtitle: undefined,
        }),
        customRow("sms_backup", "SMS Backup Authentication", SmsBackupRow),
    ]),
    category("account_standing_category", "Account Standing", [
        ...original("account_status_age_group_verify_setting"),
        ...original("account_status_age_group_edit_setting"),
        ...original("account_standing_nested_panel", {
            title: "Account Standing",
            subtitle: undefined,
        }),
    ], { initialize: lodash.first(original("account_standing_nested_panel"))?.initialize }),
    category("account_removal_category", "Account Management", [
        ...original("account_disable_setting", {
            title: "Disable Account",
            subtitle: undefined,
        }),
        ...original("account_delete_setting", {
            title: "Delete Account",
            subtitle: undefined,
            isDanger: true,
        }),
    ]),
];

const discordContent = () => [
    category("content_category", undefined, [
        link("sensitive_filters", "Sensitive content filters", openSensitiveFilters, {
            note: "Choose how you want to see image-based media detected by Discord's sensitive content filters.",
        }),
    ]),
    category("spam_filters_category", undefined, [
        ...original("dm_spam_setting", {
            title: "Direct Message spam",
            note: "Automatically send DMs that may contain spam into a separate spam inbox.",
        }),
    ]),
    category("vc_mobile_safety_alerts", "Safety alerts", [
        toggle(
            "safety_alerts",
            "Show alerts in direct messages",
            DmSafetyAlerts.useSetting,
            DmSafetyAlerts.updateSetting,
            { note: "Display an alert when a possible risk to your safety is detected." },
        ),
    ]),
    category("vc_mobile_age_restricted", "Age-restricted commands", [
        ...original("age_restricted_dm_setting", {
            title: "Enable age-restricted commands",
            subtitle: "From apps in direct messages",
            note: "This setting applies to all apps. Allows people 18+ to access commands marked as age-restricted in DMs",
        }),
    ]),
    category("permissions_category", undefined, [
        customRow("server_selector", "Direct Messages", ServerRow),
        ...original("permissions_dms_setting"),
        ...original("permissions_message_requests_setting", {
            subtitle: "Filter messages from server members you may not know.",
        }),
    ]),
    category("activity_privacy_panel", "Activity Sharing", [
        ...original("activity_privacy_setting"),
        ...original("activity_sharing_per_guild_default_setting", {
            title: "Automatically share my activity with",
            useOptions: () => [
                {
                    value: 1,
                    name: "Friends & All Servers",
                    desc: "Your activity is shared with friends and any server you join.",
                },
                {
                    value: 2,
                    name: "Friends & Small Servers Only",
                    desc: "Your activity is shared with friends and any server you join with 200 or fewer members.",
                },
                { value: 3, name: "Friends Only" },
            ],
        }),
        ...original("activity_privacy_notify_friends_online_setting"),
        ...original("activity_privacy_notify_friends_on_custom_status_update_setting"),
        ...original("activity_privacy_notify_server_members_on_go_live_setting"),
    ]),
    category(
        "vc_mobile_server_settings",
        "Server settings",
        [
            toggle(
                "server_activity_status",
                "Activity status",
                activityStatus.useValue,
                activityStatus.setValue,
                { subtitle: "Share your activity status in this server" },
            ),
            toggle(
                "server_activity_joining",
                "Activity joining",
                activityJoining.useValue,
                activityJoining.setValue,
                { subtitle: "Allow users to join your activity in this server" },
            ),
        ],
        { usePredicate: useHasSelectedServer },
    ),
    category("friend_requests_category", "Friend requests", [
        ...original("friend_requests_everyone_setting", { title: "Everyone" }),
        ...original("friend_requests_mutual_friends_setting", { title: "Friends of Friends" }),
        ...original("friend_requests_mutual_guilds_setting", {
            title: "Server Members",
            subtitle: undefined,
            // Starts a new card
            useNote: () => null,
        }),
        ...original("friend_requests_notes_setting", {
            title: "Preview personalized messages on incoming friend requests",
            subtitle: undefined,
        }),
    ]),
    category(
        "restricted_users_category",
        "Accounts you've blocked or ignored",
        [
            customRow("blocked", "Blocked accounts", () => <RestrictedRow kind="blocked" />),
            customRow("ignored", "Ignored accounts", () => <RestrictedRow kind="ignored" />),
        ],
        { usePredicate: undefined },
    ),
    category("vc_mobile_discovery", "Discovery", [
        discovery("phone", DiscoveryFlag.PHONE),
        discovery("email", DiscoveryFlag.EMAIL),
    ]),
];

const gameContent = () => [
    category(
        "connected_games_category",
        undefined,
        [
            ...original("allow_game_friend_dms_setting", {
                title: "Stay connected with in-game friends on Discord",
                subtitle: undefined,
                note: "Receive in-game messages from your game friends right in Discord--even when you're not playing the game",
            }),
            ...original("in_game_dms_setting", {
                title: "Show Direct Messages in games",
                note: "Read and respond to DMs directly from game chats. Customize which DMs to show in your connected games.",
            }),
            custom("no_games", "Connected Games", NoGames),
        ],
        { usePredicate: undefined },
    ),
];

const dataAndPrivacy = () => [
    category("data_usage_category", undefined, [
        ...originalWithNote("data_usage_statistics_setting"),
        ...originalWithNote("data_usage_personalization_setting"),
        ...originalWithNote("data_usage_quests_setting"),
        ...originalWithNote("sponsored_content_quests_setting"),
        ...originalWithNote("data_usage_quests_3p_setting"),
        ...originalWithNote("sponsored_content_quests_3p_setting"),
    ]),
    category("vc_mobile_request_data", "Request your data", [
        ...originalWithNote("data_harvest_request_setting", "Request all of my data"),
    ]),
    category("profile_privacy_category", undefined, [
        ...original("profile_privacy_setting", {
            title: "Share my full profile with",
            note: (
                <>
                    Control who can see your profile info — like your bio and connected accounts.
                    Activity is shared with friends and the servers you've selected in your{" "}
                    <button
                        onClick={() => SettingsRouter.openUserSettings("messaging_permissions_panel")}
                    >
                        Content & Social
                    </button>
                    .
                </>
            ),
        }),
        ...original("notify_friends_on_profile_update_setting"),
    ]),
    category("voice_security_category", "Voice privacy", [
        ...original("persistent_verification_codes_setting", {
            title: "Enable persistent verification codes",
            subtitle: "Allow users to save your devices and mark them as verified.",
            note: "All of your calls on Discord are end-to-end encrypted no matter what you choose here.",
        }),
        ...original("users_verified_keys_list_setting"),
    ]),
    category(
        "vc_mobile_policies",
        "Policies & disclosures",
        [
            link("terms", "Terms of service", () => window.open("https://discord.com/terms")),
            link("privacy", "Privacy policy", () => window.open("https://discord.com/privacy")),
        ],
        {
            note: "We need to store and process some data in order to provide you the basic Discord service, such as your messages, what servers you're in and your Direct Messages. By using Discord, you allow us to provide this basic service. You can stop this by disabling or deleting your account.",
        },
    ),
];

const clips = () => [
    category("vc_mobile_clips", undefined, [
        ...original("clips_allow_voice_recording_setting", {
            title: "Allow my voice to be recorded in Clips",
            subtitle:
                "By turning on this setting, your voice may be included when someone in the same voice channel uses Clips.",
        }),
    ]),
];

const voice = () => [
    category("voice_category", "Input", [
        link("input_mode", "Input Mode", openInputModes, {
            useTrailingDecoration: () => ({ text: useInputMode() }),
        }),
        toggle(
            "auto_sensitivity",
            "Auto Sensitivity",
            useIsAutoSensitivity,
            setAutoSensitivity,
            { usePredicate: useIsVoiceActivity },
        ),
        sensitivitySlider(),
    ]),
    category(
        "vc_mobile_output",
        "Output",
        original("voice_output_volume_setting", { title: "Volume" }),
        {
            note: (
                <>
                    Need help? Check out our{" "}
                    <Link href={article("360045138471")}>troubleshooting guide</Link>.
                </>
            ),
        },
    ),
    category("soundboard_category", "Soundboard", [
        ...original("soundboard_volume_setting", {
            title: "Incoming Soundboard Volume",
            subtitle: undefined,
            note: "Control how loud sounds are for you personally.",
        }),
    ]),
    category("vc_mobile_noise_suppression", undefined, [noiseSuppression()]),
    category("voice_input_profile_category", "Voice Processing", [
        ...original("voice_echo_cancellation_setting", {
            title: "Echo Cancellation",
            subtitle: undefined,
        }),
        ...original("streaming_stream_attenuation", {
            title: "Stream Attenuation",
            subtitle: "Automatically reduce stream volume when people are talking.",
        }),
        ...original("voice_automatic_gain_control_setting", {
            title: "Automatic Gain Control",
            subtitle: "Automatically adjust microphone volume to keep it clear and consistent.",
        }),
        ...original("advanced_voice_activity_processing_setting", {
            title: "Advanced Voice Activity",
            subtitle:
                "Turning this off may help if your voice is not being detected by the automatic input sensitivity.",
        }),
    ]),
    category("streaming_category", "Stream Previews", hideStreamPreviews()),
    category("camera_category", "Video Background", original("camera_background_setting")),
];

// The website asks the opposite question
const hideStreamPreviews = () =>
    original("streaming_show_stream_previews").map(node =>
        toggle(
            "hide_stream_previews",
            "Hide Stream Previews",
            () => !node.useValue!(),
            isHidden => node.setValue!(!isHidden),
            {
                usePredicate: node.usePredicate,
                subtitle: "Users will not be able to see a preview of your stream before joining.",
            },
        ),
    );

const ChatFontSize = { DEFAULT: 16, CLASSIC: 14 } as const;

// A slider on the website
const classicText = () =>
    original("appearance_font_scaling").map(node =>
        toggle(
            "classic_text",
            "Classic chat text size",
            () =>
                useStateFromStores([AccessibilityStore], () => node.getInitialValue!()) <
                ChatFontSize.DEFAULT,
            isOn => node.asValueChanges!(isOn ? ChatFontSize.CLASSIC : ChatFontSize.DEFAULT),
            { subtitle: "When enabled uses a slightly smaller font size for the chat text." },
        ),
    );

// Only a finished switch on the website
const favorites = () =>
    original("chat_favorites_toggle").map(({ Component }) =>
        customRow("favorites", "Show Favorites server", () => {
            const { checked, description, onChange, label } = (Component as () => any)().props;
            return (
                <Row
                    label={label}
                    subLabel={description}
                    isOn={checked}
                    onClick={() => onChange(!checked)}
                />
            );
        }),
    );

const ZOOM_LEVELS = [75, 87.5, 93.75, 100, 112.5, 125, 150, 175, 200];

const appearance = () => [
    category("appearance_theme_category", "Theme", [
        ...original("appearance_same_as_device_theme", {
            title: "Same as Device Theme",
            subtitle: undefined,
        }),
        link("theme", "Theme", openThemes, {
            useTrailingDecoration: () => ({ text: useThemeName() }),
        }),
        ...original("appearance_sync_theme", {
            title: "Sync across clients.",
            subtitle:
                "Turning this on will override your selected theme on all clients including desktop and browser.",
        }),
    ]),
    category("vc_mobile_zoom", "Zoom level", [
        {
            key: "vc_mobile_zoom_slider",
            type: NodeType.SLIDER,
            markers: ZOOM_LEVELS,
            stickToMarkers: true,
            useExternalValue: () => settings.use(["zoom"]).zoom,
            useDefaultValue: () => 100,
            asValueChanges(zoom) {
                settings.store.zoom = zoom;
            },
            onValueRender: value => `${Math.round(value)}%`,
        },
        ...classicText(),
    ]),
    category("vc_mobile_previews", undefined, [
        radio(
            "previews",
            "DM List Message Previews",
            [
                { value: "all", name: "All Messages" },
                { value: "unreads", name: "Unread DMs only" },
                { value: "none", name: "None" },
            ],
            MessagePreviews.useSetting,
            MessagePreviews.updateSetting,
        ),
    ]),
    category("vc_mobile_games_autocomplete", undefined, original("chat_game_mentions_autocomplete")),
    category("vc_mobile_favorites", undefined, favorites()),
    category("vc_mobile_activity_cards", "DM List Activity Cards", [
        toggle(
            "activity_cards",
            "Disable Activity Cards",
            ActivityCardsDisabled.useSetting,
            ActivityCardsDisabled.updateSetting,
        ),
    ]),
    category("vc_mobile_time_format", undefined, original("time_format_setting")),
];

const accessibility = () => [
    category("color_and_contrast_category", undefined, [
        ...original("role_style", {
            title: "Role Colors",
            note: (
                <>
                    Learn more about <Link href={article("4409571023383")}>role styles</Link>.
                </>
            ),
        }),
        ...original("official_message_style", {
            note: "Choose how official developer messages look on verified servers that support it.",
        }),
        ...originalWithNote("display_name_styles"),
        contrastSlider(),
        ...original("saturation", {
            title: "Saturation",
            note: "Reduce the saturation of colors within the application, for those with color sensitivities. This does not affect the saturation of images, videos, role colors or other user-provided content by default.",
            isBeta: true,
            onValueRender: value => `${Math.round(value * 100)}%`,
        }),
        ...original("toast_duration", {
            note: "Keep pop-up notifications on screen for at least this long. Notifications that already stay longer are unaffected.",
        }),
        ...original("underline_links", {
            subtitle: undefined,
            note: "Make links to websites, help articles, and other pages stand out more by underlining them.",
        }),
        ...originalWithNote("enable_switch_icons"),
    ]),
    category("vc_mobile_profile_colors", "Profile Colors", [
        ...original("sync_profile_themes", {
            title: "Sync profile themes",
            note: (
                <>
                    Make profiles sync with your Discord <button onClick={openThemes}>theme</button>.
                </>
            ),
        }),
    ]),
    category("motion", "Reduced Motion", [
        ...original("reduced_motion", { title: "Reduced Motion", subtitle: undefined }),
        ...original("sync_reduced_motion", {
            title: "Sync with Device Settings",
            note: (
                <>
                    Reduce the amount and intensity of animations, hover effects, and other moving
                    effects across Discord. Need help? Check our{" "}
                    <Link href={article("360040613412")}>help center</Link> for more info!
                </>
            ),
        }),
        // Each has its own card
        ...original("animate_gifs", {
            title: "Automatically play GIFs when possible.",
            useNote: () => null,
        }),
        ...original("animate_emojis", { useNote: () => null }),
        ...original("animate_stickers", { title: "Stickers" }),
    ]),
    category(
        "vc_mobile_you_bar",
        "You Bar",
        [
            localToggle("animatesNameplate", "Animate my Nameplate"),
            localToggle("animatesDecoration", "Animate my Avatar Decoration"),
        ],
        {
            note: "Control whether your Nameplate and Avatar Decoration animate in the You Bar.",
        },
    ),
];

const chat = () => [
    category("appearance_messages_category", "Show images, videos, and lolcats...", [
        ...original("chat_inline_media_links"),
        ...original("chat_inline_media_uploads"),
        ...original("chat_inline_media_image_descriptions", {
            title: "With image descriptions",
            subtitle: undefined,
            note: "Image descriptions are used to describe images for screen readers.",
        }),
    ]),
    category(
        "vc_mobile_embeds",
        "Embeds and Link Previews",
        original("chat_embeds_render_embeds"),
    ),
    category("vc_mobile_emoji", "Emoji", [
        ...original("chat_emoji_render_reactions"),
        ...original("chat_emoji_convert_emoticons"),
        toggle(
            "emoji_suggestions",
            "Show emoji suggestions as you type",
            EmojiSuggestions.useSetting,
            EmojiSuggestions.updateSetting,
        ),
    ]),
    category("vc_mobile_spoilers", undefined, original("chat_spoilers_show_spoilers")),
    category("vc_mobile_stickers", undefined, [
        ...original("chat_stickers_autocomplete", {
            title: "Stickers in Autocomplete",
            note: "Allows stickers to appear in your autocomplete results.",
        }),
    ]),
    category("vc_mobile_gestures", "Gestures", [
        link("swipe", "Swipe right to left", openSwipeOptions, {
            useTrailingDecoration: () => ({ text: useSwipeName() }),
        }),
        toggle(
            "double_tap",
            "Double tap to react to messages",
            () => !DoubleTapEmoji.useSetting().disableDoubleTap?.value,
            isOn =>
                DoubleTapEmoji.updateSetting({
                    ...DoubleTapEmoji.getSetting(),
                    disableDoubleTap: { value: !isOn },
                }),
        ),
        customRow("double_tap_emoji", "Double tap to react emoji", ReactionEmojiRow),
    ]),
];

const webBrowser = () => [
    category("vc_mobile_browser", undefined, [
        radio(
            "browser",
            "",
            [
                { value: true, name: "In-App Browser" },
                { value: false, name: "External Browser" },
            ],
            () => settings.use(["usesInAppBrowser"]).usesInAppBrowser,
            value => (settings.store.usesInAppBrowser = value),
        ),
    ]),
];

const openEmails = () =>
    openNodes("Email", [
        category("notifications_email_category", undefined, [
            ...original("email_list_item_communication"),
            ...original("email_list_item_social"),
            ...original("email_list_item_updates_and_announcements"),
            ...original("email_list_item_tips"),
            ...original("email_list_item_recommendations_and_events", { useNote: () => null }),
            ...original("unsubscribe_from_all_marketing_emails", { isPlain: true }),
        ]),
    ]);

// The real app has a card for each
const alert = (key: string, title: string, subtitle?: string) =>
    original(key, { title, subtitle, useNote: () => null });

const ownAlert = (
    title: string,
    subtitle: string,
    setting: { useSetting(): boolean; updateSetting(value: boolean): void },
) =>
    toggle(lodash.snakeCase(title), title, setting.useSetting, setting.updateSetting, {
        subtitle,
        useNote: () => null,
    });

const notifications = () => [
    category(
        "notifications_sounds_category",
        "In-app notifications",
        [
            toggle(
                "in_app_notifications",
                "Get notifications within Discord.",
                InAppNotifications.useSetting,
                InAppNotifications.updateSetting,
            ),
            ...original("sounds_list_item_message1", {
                title: "In-app message sounds",
                subtitle: undefined,
            }),
        ],
        { initialize: lodash.first(original("notification_sounds_list"))?.initialize },
    ),
    category("vc_mobile_system_notifications", "System notifications", [
        link(
            "system_notifications",
            "Get notifications outside of Discord.",
            () => sendToAndroidApp({ type: "notificationSettings" }),
            {
                note: "If you're looking for per-channel or per-server notifications, tap the desired server title and select Notification Settings.",
            },
        ),
    ]),
    category("vc_mobile_reactions", undefined, [
        ...original("reaction_notifications", {
            title: "Reaction Notifications",
            note: "Receive notifications when your messages are reacted to.",
        }),
    ]),
    category("vc_mobile_other_notifications", "Other notifications", [
        link("email", "Email", openEmails, { useNote: () => null }),
        ...alert("go_live_notifications", "Get notifications when your friends stream"),
        ...alert(
            "friend_anniversary_notifications",
            "Friendship Anniversary",
            "Receive a notification when you and a friend reach a friendship anniversary, so you can celebrate together.",
        ),
        ownAlert(
            "Voice Activity Notifications",
            "Receive a notification when your closest friends join voice channels in servers with 200 members or fewer.",
            VoiceActivityAlerts,
        ),
        ...alert(
            "friend_online_notifications",
            "Friends Online",
            "Receive a notification when your friend comes online for more than a few minutes.",
        ),
        toggle(
            "status_notifications",
            "Status Notifications",
            () => StatusAlerts.useSetting() !== StatusPush.DISABLED,
            isOn => StatusAlerts.updateSetting(isOn ? StatusPush.ENABLED : StatusPush.DISABLED),
            { subtitle: "Status updates from people you talk to.", useNote: () => null },
        ),
        ownAlert(
            "Friend Gaming Activity",
            "Receive notifications about your friends' gaming activity.",
            GamingActivityAlerts,
        ),
        ...alert(
            "profile_updates_notifications",
            "Profile Updates",
            "Receive a notification when a friend updates their profile.",
        ),
        ...alert(
            "server_trending_notifications",
            "Server Trending",
            "Receive a notification when a server you are in is heating up with activity!",
        ),
        ...alert(
            "upcoming_server_event_notifications",
            "Upcoming Server Events",
            "Receive a notification when a server you are in has an upcoming event.",
        ),
        ownAlert(
            "Summary Notifications",
            "Receive a notification with a summary of recent conversations.",
            SummaryAlerts,
        ),
    ]),
    category("vc_mobile_family_notifications", "Family Center Notifications", [
        ...original("screen_downtime_schedule", {
            title: "Downtime Schedule Updated",
            subtitle: "Get notified when a guardian sets, removes, or updates a downtime schedule.",
        }),
        ...original("screen_downtime_reminder", {
            title: "Downtime Starting Soon",
            subtitle:
                "Get a reminder 15 minutes before Discord becomes unavailable due to downtime set by a guardian.",
        }),
    ]),
];

const advanced = () => [
    category("developer_category", "General", [
        ...original("developer_mode", {
            title: "Developer Mode",
            subtitle: undefined,
            note: (
                <>
                    Developer Mode exposes context menu items helpful for people writing apps using
                    the <Link href="https://discord.com/developers/docs/intro">Discord API</Link>.
                </>
            ),
        }),
    ]),
    category("vc_mobile_channel_list", undefined, [
        radio(
            "channel_list",
            "Channel List Layout",
            [
                { value: false, name: "Cozy" },
                { value: true, name: "Compact" },
            ],
            () => UiDensity.useSetting() === Density.COMPACT,
            isCompact => UiDensity.updateSetting(isCompact ? Density.COMPACT : Density.DEFAULT),
        ),
    ]),
];

const component = (key: string, searchTerm: string, Component: () => any) => [
    category(`vc_mobile_${key}`, undefined, [custom(`${key}_page`, searchTerm, Component)]),
];

// ---- The list ----

interface Item {
    title: string;
    icon: IconType;
    useTrailing?(): string | undefined;
    // Leads to a page of ours, to one of Discord's own, or somewhere else
    panelKey?: string;
    build?(): SettingNode[];
    onClick?(): void;
}

const open = (url: string) => () => void window.open(url);

const SECTIONS: { title: string; items: Record<string, Item> }[] = [
    {
        title: "Account Settings",
        items: {
            get_nitro: { title: "Get Nitro", icon: NitroWheelIcon, onClick: () => goTo("/store") },
            account: {
                title: "Account",
                icon: icon("UserCircleIcon"),
                panelKey: "account_panel",
                build: account,
            },
            content: {
                title: "Content & Social",
                icon: FriendsIcon,
                panelKey: "messaging_permissions_panel",
                build: () => [
                    category("vc_mobile_content", undefined, [
                        custom("content_page", "Direct Messages", () => (
                            <ContentTabs discord={discordContent()} games={gameContent()} />
                        )),
                    ]),
                ],
            },
            privacy: {
                title: "Data & Privacy",
                icon: icon("ShieldLockIcon"),
                panelKey: "data_and_privacy_panel",
                build: dataAndPrivacy,
            },
            family: {
                title: "Family Center",
                icon: icon("GroupIcon"),
                panelKey: "family_center_panel",
                build: () => component("family", "Family Center", getFamilyCenter()),
            },
            devices: {
                title: "Devices",
                icon: icon("LaptopPhoneIcon"),
                panelKey: "sessions_panel",
                build: () => component("devices", "Devices", Devices),
            },
            connections: {
                title: "Connected Apps",
                icon: LinkIcon,
                panelKey: "connected_apps_panel",
                build: () => component("connections", "Connections", ConnectedApps),
            },
            clips: {
                title: "Clips",
                icon: icon("ClipsIcon"),
                panelKey: "clips_panel",
                build: clips,
            },
        },
    },
    {
        title: "Billing Settings",
        items: {
            shop: { title: "Shop", icon: ShopIcon, onClick: () => goTo("/shop") },
            quests: { title: "Quests", icon: QuestsIcon, onClick: () => goTo("/quest-home") },
            nitro: { title: "Nitro", icon: NitroWheelIcon, panelKey: "nitro_panel" },
            boost: {
                title: "Server Boost",
                icon: BoostGemIcon,
                panelKey: "premium_guild_subscriptions_panel",
            },
            gifts: { title: "Gift Inventory", icon: GiftIcon, panelKey: "gift_panel" },
            subscriptions: {
                title: "Subscriptions",
                icon: icon("TicketIcon"),
                panelKey: "subscriptions_panel",
            },
            billing: {
                title: "Billing",
                icon: icon("CreditCardIcon"),
                panelKey: "billing_panel",
            },
        },
    },
    {
        title: "App Settings",
        items: {
            voice: {
                title: "Voice & Video",
                icon: icon("MicrophoneIcon"),
                useTrailing: useInputMode,
                panelKey: "voice_and_video_panel",
                build: voice,
            },
            appearance: {
                title: "Appearance",
                icon: icon("PaintPaletteIcon"),
                useTrailing: useThemeName,
                panelKey: "appearance_panel",
                build: appearance,
            },
            accessibility: {
                title: "Accessibility",
                icon: icon("AccessibilityIcon"),
                panelKey: "accessibility_panel",
                build: accessibility,
            },
            language: {
                title: "Language",
                icon: icon("LanguageIcon"),
                useTrailing: useLanguageName,
                panelKey: "language_and_time_panel",
                build: () => component("language", "Language", Languages),
            },
            chat: {
                title: "Chat",
                icon: ImageTextIcon,
                panelKey: "vc_mobile_chat_panel",
                build: chat,
            },
            browser: {
                title: "Web Browser",
                icon: icon("GlobeEarthIcon"),
                panelKey: "vc_mobile_browser_panel",
                build: webBrowser,
            },
            notifications: {
                title: "Notifications",
                icon: BellIcon,
                panelKey: "notifications_panel",
                build: notifications,
            },
            app_icon: {
                title: "App Icon",
                icon: icon("ClydeIcon"),
                panelKey: "vc_mobile_app_icon_panel",
                build: () => [
                    category(
                        "appearance_in_app_icon_category",
                        undefined,
                        original("appearance_in_app_icon"),
                    ),
                ],
            },
            advanced: {
                title: "Advanced",
                icon: SettingsIcon,
                panelKey: "developer_panel",
                build: advanced,
            },
        },
    },
    {
        title: "Support",
        items: {
            support: {
                title: "Support",
                icon: icon("CircleQuestionIcon"),
                onClick: open("https://support.discord.com"),
            },
            acknowledgements: {
                title: "Acknowledgements",
                icon: icon("CircleInformationIcon"),
                onClick: open("https://discord.com/acknowledgements"),
            },
        },
    },
    {
        title: "What's New",
        items: {
            whats_new: {
                title: "What's New",
                icon: icon("CircleInformationIcon"),
                onClick: open("https://discord.com/blog"),
            },
        },
    },
];

const getFamilyCenter = () => original("family_center_setting")[0]?.Component as () => any;

function buildItem(key: string, item: Item): SettingNode[] {
    const { title, icon: ItemIcon, panelKey, build, useTrailing, onClick } = item;
    const [panel] = panelKey ? original(panelKey) : [];
    // Discord doesn't have every page for everyone
    if (panelKey && !build && !panel) return [];

    const Content = () => {
        const trailing = useTrailing?.();
        return (
            <div className={cl("settings-item")}>
                <Icon as={ItemIcon} />
                <span>{title}</span>
                {trailing && <small>{trailing}</small>}
            </div>
        );
    };
    return [
        {
            key: `vc_mobile_${key}_item`,
            type: NodeType.SIDEBAR_ITEM,
            useTitle: () => title,
            StronglyDiscouragedCustomComponent: Content,
            onClick,
            buildLayout: () =>
                panelKey
                    ? [
                          {
                              ...(build ? { isMobilePage: true, buildLayout: build } : panel),
                              key: panelKey,
                              type: NodeType.PANEL,
                              useTitle: () => title,
                          },
                      ]
                    : [],
        },
    ];
}

export function sortSettings({ key }: { key?: string }, layout: SettingNode[]) {
    if (key !== "$Root") return layout;

    setOriginals(layout);
    const [logOut] = original("logout_sidebar_item");
    if (!logOut) return layout;

    const getKept = (key: string) =>
        layout.filter(section => section.key === key);
    const hasNitro = !!UserStore.getCurrentUser().premiumType;
    const sections = SECTIONS.map(({ title, items }) => ({
        key: `vc_mobile_${title}`,
        type: NodeType.SECTION,
        useTitle: () => title,
        buildLayout: () =>
            Object.entries(items)
                .filter(([key]) => key !== "get_nitro" || !hasNitro)
                .flatMap(([key, item]) => buildItem(key, item)),
    }));

    return [
        ...getKept("profile_section"),
        ...sections.slice(0, 2),
        ...getKept("vencord_section"),
        ...sections.slice(2),
        ...getKept("developer_section"),
        { key: "vc_mobile_log_out", type: NodeType.SECTION, buildLayout: () => [logOut] },
    ];
}
