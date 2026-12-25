/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule, showToast } from "../../shared/discord";

/** Discord's CloudUpload */
interface VoiceUpload {
    item: { uri: string; originalUri: string; durationSecs: number; waveform: string; };
}

interface Preview {
    channelId: string;
    upload: VoiceUpload;
    send(): void;
}

const VOICE_MESSAGE = "voice_message";
const POSITION_INTERVAL = 50;
const BAR_COUNT = 40;
const BAR_HEIGHT = 24;

let previews: Preview[] = [];
const listeners = new Set<() => void>();
let useStyles: (() => Record<"overlay" | "row" | "pill" | "waveform" | "bars" | "bar", object>) | undefined;

const callNative = (name: string, ...args: unknown[]) =>
    valenced.modules.native.callNativeMethodSync(`privatecord.voice-preview.${name}`, args);

function setPreviews(newPreviews: Preview[]) {
    previews = newPreviews;
    listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const removePreview = (preview: Preview) => setPreviews(previews.filter(other => other !== preview));

function getStyles() {
    const { colors, modules: { mobile } } = valenced.discord.common.tokens.Tokens.default;
    // Has the same place and look as Discord's bar while you record
    useStyles ??= valenced.discord.design.Design.createStyles({
        overlay: { position: "absolute", bottom: 0, width: "100%", justifyContent: "flex-end" },
        row: {
            flexDirection: "row",
            paddingTop: 8,
            paddingHorizontal: mobile.VOICE_MESSAGE_RECORDING_CONTAINER_PADDING_HORIZONTAL,
            paddingBottom: mobile.VOICE_MESSAGE_RECORDING_CONTAINER_PADDING_BOTTOM
        },
        pill: {
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            height: mobile.VOICE_MESSAGE_RECORDING_CHAT_CONTAINER_HEIGHT,
            gap: mobile.VOICE_MESSAGE_CHAT_GAP,
            paddingHorizontal: 4,
            borderRadius: mobile.VOICE_MESSAGE_RECORDING_PILL_BORDER_RADIUS,
            borderWidth: mobile.CHAT_INPUT_FLOATING_ACCESSORY_BORDER_WIDTH,
            borderColor: colors.MOBILE_CHATINPUT_BORDER_ACTIVE,
            backgroundColor: colors.MOBILE_CHATINPUT_BACKGROUND_DEFAULT
        },
        waveform: { flex: 1 },
        bars: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: BAR_HEIGHT },
        bar: { width: 2, borderRadius: 1, backgroundColor: colors.MOBILE_VOICE_MESSAGE_RECORDING_WAVEFORM_BAR_BACKGROUND }
    });
    return useStyles!();
}

/** The height of every bar, from 0 to 1 */
function getBars(waveform: string) {
    const samples = Array.from(atob(waveform), char => char.charCodeAt(0) / 255);
    return Array.from({ length: BAR_COUNT }, (_, i) => {
        const start = Math.floor(i * samples.length / BAR_COUNT);
        const end = Math.floor((i + 1) * samples.length / BAR_COUNT);
        return Math.max(0, ...samples.slice(start, Math.max(end, start + 1)));
    });
}

const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function PreviewBar({ preview }: { preview: Preview; }) {
    const { React, ReactNative: { TouchableOpacity, View } } = valenced.react;
    const { IconButton, Text } = valenced.discord.design.Design;
    const { getAssetIdByName } = valenced.assets;
    const { uri, durationSecs, waveform } = preview.upload.item;

    const styles = getStyles();
    const bars = React.useMemo(() => getBars(waveform), [waveform]);
    const [isPlaying, setIsPlaying] = React.useState(false);
    const [position, setPosition] = React.useState(0);
    const [width, setWidth] = React.useState(1);

    React.useEffect(() => {
        if (!isPlaying) return;
        const interval = setInterval(() => {
            const milliseconds: number | null = callNative("get-position", uri);
            if (milliseconds != null) return setPosition(milliseconds / 1000);
            setIsPlaying(false);
            // It was either played to its end or interrupted
            setPosition(last => last > durationSecs - 0.5 ? 0 : last);
        }, POSITION_INTERVAL);
        return () => {
            clearInterval(interval);
            callNative("stop");
        };
    }, [isPlaying]);

    const play = (from: number) => {
        try {
            callNative("play", uri, Math.round(from * 1000));
        } catch {
            return showToast("Couldn't play the voice message");
        }
        setPosition(from);
        setIsPlaying(true);
    };

    return (
        <View style={styles.pill}>
            <IconButton
                variant="tertiary"
                size="sm"
                icon={getAssetIdByName("TrashIcon")}
                accessibilityLabel="Delete voice message"
                onPress={() => {
                    removePreview(preview);
                    callNative("delete", uri);
                }}
            />
            <IconButton
                variant="tertiary"
                size="sm"
                icon={getAssetIdByName(isPlaying ? "PauseIcon" : "PlayIcon")}
                accessibilityLabel={isPlaying ? "Pause" : "Play"}
                onPress={() => isPlaying ? setIsPlaying(false) : play(position)}
            />
            <TouchableOpacity
                style={styles.waveform}
                activeOpacity={1}
                onLayout={(event: any) => setWidth(event.nativeEvent.layout.width)}
                onPress={(event: any) => play(event.nativeEvent.locationX / width * durationSecs)}
            >
                <View style={styles.bars} pointerEvents="none">
                    {bars.map((height, i) => (
                        <View
                            key={i}
                            style={[styles.bar, {
                                height: Math.max(3, height * BAR_HEIGHT),
                                opacity: i / BAR_COUNT < position / durationSecs ? 1 : 0.4
                            }]}
                        />
                    ))}
                </View>
            </TouchableOpacity>
            <Text variant="text-xs/medium" color="text-muted">{formatTime(position || durationSecs)}</Text>
            <IconButton
                variant="primary"
                size="sm"
                icon={getAssetIdByName("SendMessageIcon")}
                accessibilityLabel="Send voice message"
                onPress={preview.send}
            />
        </View>
    );
}

function PreviewOverlay({ preview }: { preview: Preview; }) {
    const { ReactNative: { View } } = valenced.react;
    const { finders } = valenced.modules;
    const { lookupModuleWithImportedPath } = valenced.discord.utils.modules.finders;

    // Discord loads all of these to show that you're recording
    const [Reanimated] = finders.lookupModule(finders.filters.withProps("makeMutable", "useSharedValue"));
    const [{ default: useBottomInset }] = lookupModuleWithImportedPath("modules/voice_messages/native/useVoiceMessageBottomInset.tsx");
    const [{ useKeyboardOpenPaddingStyle }] = lookupModuleWithImportedPath("modules/chat_input/native/FloatingChatInputContainer.tsx");
    const [{ ChatInputScrimGradient }] = lookupModuleWithImportedPath("modules/chat_input/native/ChatInputScrimGradient.tsx");
    const { mobile } = valenced.discord.common.tokens.Tokens.default.modules;
    const AnimatedView = Reanimated.default.View;

    const styles = getStyles();
    const { bottomInset } = useBottomInset();
    const keyboardStyle = useKeyboardOpenPaddingStyle();
    const gradientHeight = valenced.discord.design.Design.useToken(mobile.CHAT_INPUT_FLOATING_INLINE_FULL_GRADIENT_HEIGHT);

    return (
        <AnimatedView style={[styles.overlay, { bottom: bottomInset }, keyboardStyle]}>
            <ChatInputScrimGradient gradientHeight={gradientHeight} inline />
            <View style={styles.row}>
                <PreviewBar preview={preview} />
            </View>
        </AnimatedView>
    );
}

function PreviewSlot({ channelId }: { channelId: string; }) {
    const { React } = valenced.react;
    const all = React.useSyncExternalStore(subscribe, () => previews);
    const preview = all.find(other => other.channelId === channelId);

    return preview ? <PreviewOverlay key={preview.upload.item.uri} preview={preview} /> : null;
}

/** Open chats keep rendering what a memo component was when they opened. This finds the one around it and updates it */
function createUpdater(memo: any) {
    return class Updater extends valenced.react.React.Component {
        componentDidMount() {
            let fiber = (this as any)._reactInternals;
            while (fiber && fiber.elementType !== memo) fiber = fiber.return;
            if (!fiber) return;

            fiber.type = memo.type;
            if (fiber.alternate) fiber.alternate.type = memo.type;
        }

        render() { return null; }
    };
}

export default plugin({
    start({ cleanup }) {
        const { instead } = valenced.patcher;

        cleanup(
            onModule("actions/MessageActionCreators.tsx", ({ default: actions }) => {
                cleanup(instead(actions, "sendMessage", (args, original) => {
                    const [channelId, , , options] = args;
                    if (options?.location !== VOICE_MESSAGE) return original(...args);

                    const upload: VoiceUpload = options.attachmentsToUpload[0];
                    upload.item.uri = upload.item.originalUri = callNative("keep", upload.item.uri);

                    return new Promise(resolve => {
                        const preview: Preview = {
                            channelId,
                            upload,
                            send() {
                                removePreview(preview);
                                resolve(original(...args));
                            }
                        };
                        setPreviews([...previews, preview]);
                    });
                }));
            }),
            // Every chat has this, it shows Discord's bar while you record
            onModule("modules/voice_messages/native/components/VoiceMessageOverlay.tsx", ({ default: Overlay }) => {
                cleanup(instead(Overlay, "type", (args, original) => (
                    <>
                        {original(...args)}
                        <PreviewSlot channelId={args[0].channelId} />
                    </>
                )));

                const Updater = createUpdater(Overlay);
                cleanup(onModule("modules/voice_messages/native/components/VoiceMessageChat.tsx", ({ default: RecordingPill }) => {
                    cleanup(instead(RecordingPill, "type", (args, original) => (
                        <>
                            {original(...args)}
                            <Updater />
                        </>
                    )));
                }));
            }),
            onModule("modules/voice_messages/native/VoiceMessageUtils.tsx", exports => {
                cleanup(instead(exports, "startAudioRecording", (args, original) => {
                    callNative("stop");
                    return original(...args);
                }));
            }),
            () => {
                callNative("stop");
                setPreviews([]);
            }
        );
    }
});
