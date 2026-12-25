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
/** The channel that each listener shows previews for */
const listeners = new Map<() => void, string>();
let useStyles: (() => Record<"row" | "waveform" | "bars" | "bar", object>) | undefined;

const callNative = (name: string, ...args: unknown[]) =>
    valenced.modules.native.callNativeMethodSync(`privatecord.voice-preview.${name}`, args);

function setPreviews(newPreviews: Preview[]) {
    previews = newPreviews;
    listeners.forEach((_, listener) => listener());
}

const removePreview = (preview: Preview) => setPreviews(previews.filter(other => other !== preview));

function getStyles() {
    const { colors } = valenced.discord.common.tokens.Tokens.default;
    useStyles ??= valenced.discord.design.Design.createStyles({
        row: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingTop: 8 },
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
        <View style={styles.row}>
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

function PreviewBars({ channelId }: { channelId: string; }) {
    const { React } = valenced.react;
    const subscribe = React.useCallback((listener: () => void) => {
        listeners.set(listener, channelId);
        return () => { listeners.delete(listener); };
    }, [channelId]);
    const all = React.useSyncExternalStore(subscribe, () => previews);

    return <>{all.filter(preview => preview.channelId === channelId).map(preview => <PreviewBar key={preview.upload.item.uri} preview={preview} />)}</>;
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

                        // A chat that was open before the plugin started keeps Discord's own text box
                        if (![...listeners.values()].includes(channelId)) showToast("Reopen this chat to listen to your voice message");
                    });
                }));
            }),
            // The top of the text box, where Discord shows what you reply to
            onModule("modules/chat_input/native/ChatInputContextBar.tsx", ({ default: ContextBar }) => {
                cleanup(instead(ContextBar, "type", (args, original) => (
                    <>
                        <PreviewBars channelId={args[0].channel.id} />
                        {original(...args)}
                    </>
                )));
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
