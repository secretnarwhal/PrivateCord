/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl, getAvatar } from "@plugins/mobileLayout.browser/common";
import { closeOverlay, openSheet } from "@plugins/mobileLayout.browser/overlays";
import { Group, Row, SearchInput, Sheet } from "@plugins/mobileLayout.browser/ui";
import { findByPropsLazy, findModuleId, wreq } from "@webpack";
import {
    AccessibilityStore,
    ClientThemesBackgroundStore,
    EmojiStore,
    FluxDispatcher,
    i18n,
    LocaleStore,
    lodash,
    MediaEngineStore,
    ThemeStore,
    useMemo,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";

import { define, getOriginal, NodeType, radio } from "./nodes";
import { openPage, Settings } from "./SettingsPage";
import { DoubleTapEmoji, SwipeMode, SwipeRightToLeft } from "./stored";

// ---- Theme ----

const THEME_NAMES: Record<string, string> = {
    light: "Light",
    dark: "Ash",
    darker: "Dark",
    midnight: "Onyx",
};

export const useThemeName = (): string =>
    useStateFromStores(
        [ThemeStore, ClientThemesBackgroundStore],
        () =>
            (ClientThemesBackgroundStore.gradientPreset as any)?.getName() ??
            THEME_NAMES[ThemeStore.theme],
    );

function ThemePage() {
    const name = useThemeName();
    const user = UserStore.getCurrentUser();
    const Defaults = getOriginal("appearance_default_themes")?.Component;
    const Gradients = getOriginal("appearance_client_themes")?.Component;

    return (
        <div className={cl("theme")}>
            <div className={cl("theme-preview")} aria-hidden>
                {["This is how messages look with your theme", "Pretty neat, right?"].map(text => (
                    <div key={text}>
                        <img src={getAvatar(user)} alt="" />
                        <div>
                            <b>{user.globalName ?? user.username}</b>
                            {text}
                        </div>
                    </div>
                ))}
                <span>Message</span>
            </div>
            <h2>{name}</h2>
            {Defaults && <Defaults />}
            {Gradients && <Gradients />}
        </div>
    );
}

export const openThemes = () => openPage("App Theme", <ThemePage />);

// ---- Language ----

const { getAvailableLocales } = findByPropsLazy("getAvailableLocales", "intl") as {
    getAvailableLocales(): { value: string; name: string; localizedName: any }[];
};
const LocaleActions = findByPropsLazy("updateLocale", "updateTheme");

const useLocale = () => useStateFromStores([LocaleStore], () => LocaleStore.locale);

export function useLanguageName() {
    const locale = useLocale();
    return getAvailableLocales().find(({ value }) => value === locale)?.name;
}

export function Languages() {
    const locale = useLocale();
    const flags = useMemo(() => wreq(findModuleId('"./en-US.png"') as any), []);

    return (
        <Group>
            {getAvailableLocales().map(({ value, name, localizedName }) => (
                <Row
                    key={value}
                    icon={<img className={cl("flag")} src={flags(`./${value}.png`)} alt="" />}
                    label={name}
                    subLabel={i18n.intl.string(localizedName)}
                    isSelected={value === locale}
                    onClick={() => LocaleActions.updateLocale(value)}
                />
            ))}
        </Group>
    );
}

// ---- Accessibility ----

export const contrastSlider = () =>
    define("contrast", NodeType.SLIDER, {
        title: "Contrast",
        note: "Adjust the contrast between foreground and background colors",
        isBeta: true,
        minValue: 0,
        maxValue: 2,
        step: 0.1,
        useExternalValue: () =>
            useStateFromStores([AccessibilityStore], () => (AccessibilityStore as any).contrast),
        useDefaultValue: () => 1,
        asValueChanges: contrast =>
            FluxDispatcher.dispatch({ type: "ACCESSIBILITY_SET_CONTRAST", contrast }),
        onValueRender: value => `${Math.round(value * 100)}%`,
    });

// ---- Voice ----

const MediaEngineActions = findByPropsLazy("setNoiseCancellation", "setMode");
const MODES = {
    VOICE_ACTIVITY: "Voice Activity",
    PUSH_TO_TALK: "Push to Talk",
};
type Mode = keyof typeof MODES;

const useVoice = <T,>(getValue: (store: any) => T) =>
    useStateFromStores([MediaEngineStore], () => getValue(MediaEngineStore), [], lodash.isEqual);

export const useInputMode = () => MODES[useVoice(store => store.getMode()) as Mode];

function InputModeSheet() {
    const mode = useVoice(store => store.getMode());
    return (
        <Sheet title="Input Mode">
            <Group>
                {Object.entries(MODES).map(([value, name]) => (
                    <Row
                        key={value}
                        label={name}
                        isSelected={mode === value}
                        onClick={() => {
                            MediaEngineActions.setMode(value);
                            closeOverlay();
                        }}
                    />
                ))}
            </Group>
        </Sheet>
    );
}

export const openInputModes = () => openSheet(<InputModeSheet />);

const updateSensitivity = (options: object) =>
    MediaEngineActions.setMode((MediaEngineStore as any).getMode(), options);

export const useIsVoiceActivity = () => useVoice(store => store.getMode()) === "VOICE_ACTIVITY";
export const useIsAutoSensitivity = () => useVoice(store => store.getModeOptions().autoThreshold);
export const setAutoSensitivity = (autoThreshold: boolean) => updateSensitivity({ autoThreshold });

export const sensitivitySlider = () =>
    define("sensitivity", NodeType.SLIDER, {
        title: "Input Sensitivity",
        usePredicate() {
            const isVoiceActivity = useIsVoiceActivity();
            return !useIsAutoSensitivity() && isVoiceActivity;
        },
        minValue: -100,
        maxValue: 0,
        useExternalValue: () => useVoice(store => store.getModeOptions().threshold),
        asValueChanges: threshold => updateSensitivity({ threshold }),
        onValueRender: value => `${Math.round(value)}dB`,
    });

const ANALYTICS_CONTEXT = { section: "Settings Voice & Video" };

export const noiseSuppression = () =>
    radio(
        "noise_suppression",
        "Noise Suppression",
        [
            { value: "krisp", name: "Krisp" },
            { value: "standard", name: "Standard" },
            { value: "none", name: "None" },
        ].filter(
            ({ value }) =>
                value !== "krisp" || (MediaEngineStore as any).isNoiseCancellationSupported(),
        ),
        () =>
            useVoice(store =>
                store.getNoiseCancellation()
                    ? "krisp"
                    : store.getNoiseSuppression()
                      ? "standard"
                      : "none",
            ),
        value => {
            MediaEngineActions.setNoiseCancellation(value === "krisp", ANALYTICS_CONTEXT);
            MediaEngineActions.setNoiseSuppression(value === "standard", ANALYTICS_CONTEXT);
        },
    );

// ---- Gestures ----

const SWIPE_OPTIONS = [
    { value: SwipeMode.REPLY, name: "Reply to Message" },
    {
        value: SwipeMode.DETAILS,
        name: "Show Channel Details",
        desc: "Search, members, media, pins, threads, and more",
    },
];

export const useSwipeName = () => {
    const mode = SwipeRightToLeft.useSetting();
    return SWIPE_OPTIONS.find(({ value }) => value === mode)!.name;
};

export const openSwipeOptions = () =>
    openPage(
        "Swiping Right to Left",
        <Settings
            categories={[
                {
                    key: "swipe",
                    type: NodeType.CATEGORY,
                    layout: [
                        radio(
                            "swipe_mode",
                            "",
                            SWIPE_OPTIONS,
                            SwipeRightToLeft.useSetting,
                            SwipeRightToLeft.updateSetting,
                        ),
                    ],
                },
            ]}
        />,
    );

const UnicodeEmojis = findByPropsLazy("getByCategory", "getCategories");
const DEFAULT_REACTION = "❤️";
const MAX_EMOJI = 160;

export function getReaction() {
    const { emojiId, emojiName, animated } = DoubleTapEmoji.getSetting();
    const id = emojiId && emojiId !== "0" ? emojiId : null;
    return { id, name: emojiName || DEFAULT_REACTION, animated: !!animated };
}

const EmojiImage = ({ id, name }: { id?: string | null; name: string }) =>
    id ? (
        <img src={`https://cdn.discordapp.com/emojis/${id}.webp?size=48`} alt={name} />
    ) : (
        <span>{name}</span>
    );

function EmojiPicker() {
    const [query, setQuery] = useState("");
    const emojis: any[] = useMemo(() => {
        const context = EmojiStore.getDisambiguatedEmojiContext();
        if (!query)
            return lodash.uniqBy(
                [
                    ...context.getFrequentlyUsedEmojisWithoutFetchingLatest(),
                    ...UnicodeEmojis.getByCategory("people"),
                ],
                (emoji: any) => emoji.id ?? emoji.surrogates,
            );
        const { unlocked } = (EmojiStore as any).searchWithoutFetchingLatest({
            query,
            intention: 0,
            count: MAX_EMOJI,
        });
        return unlocked;
    }, [query]);

    function select(emoji: any) {
        DoubleTapEmoji.updateSetting({
            ...DoubleTapEmoji.getSetting(),
            emojiId: emoji.id ?? "0",
            emojiName: emoji.id ? emoji.name : emoji.surrogates,
            animated: !!emoji.animated,
        });
        closeOverlay();
    }

    return (
        <>
            <SearchInput value={query} onChange={setQuery} placeholder="Find the perfect emoji" />
            <div className={cl("emojis")}>
                {emojis.slice(0, MAX_EMOJI).map(emoji => (
                    <button
                        key={emoji.id ?? emoji.surrogates}
                        aria-label={emoji.name}
                        onClick={() => select(emoji)}
                    >
                        <EmojiImage id={emoji.id} name={emoji.surrogates ?? emoji.name} />
                    </button>
                ))}
            </div>
        </>
    );
}

export function ReactionEmojiRow() {
    const { disableDoubleTap } = DoubleTapEmoji.useSetting();
    return (
        <Row
            label="Double tap to react emoji"
            trailing={
                <span className={cl("emoji")}>
                    <EmojiImage {...getReaction()} />
                </span>
            }
            hasArrow
            isDisabled={disableDoubleTap?.value}
            onClick={() => openPage("Double tap to react emoji", <EmojiPicker />)}
        />
    );
}
