/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Setup } from "../../../src/plugins/secureChats/protocol/setup";
import { SETUP } from "../../../src/plugins/secureChats/protocol/texts";
import { Body, Title } from "./chatParts";

const MOVE_MS = 400;

let useStyles: (() => Record<"card" | "track" | "bar" | Setup["state"], object>) | undefined;

function getStyles() {
    const { colors } = valenced.discord.common.tokens.Tokens.default;
    useStyles ??= valenced.discord.design.Design.createStyles({
        card: { gap: 12, padding: 16, borderRadius: 16, backgroundColor: colors.BACKGROUND_MOD_SUBTLE },
        track: { height: 8, borderRadius: 4, overflow: "hidden", backgroundColor: colors.BACKGROUND_MOD_STRONG },
        bar: { height: 8, borderRadius: 4 },
        running: { backgroundColor: colors.TEXT_BRAND },
        done: { backgroundColor: colors.TEXT_FEEDBACK_POSITIVE },
        failed: { backgroundColor: colors.TEXT_FEEDBACK_CRITICAL }
    });
    return useStyles!();
}

/** Moves softly to where the setup is */
function Bar({ part, state }: Pick<Setup, "part" | "state">) {
    const { React, ReactNative: { Animated, View } } = valenced.react;
    const styles = getStyles();
    const position = React.useRef(Animated?.Value ? new Animated.Value(part) : undefined).current;
    React.useEffect(() => {
        // A width can't be animated by the native driver
        if (position) Animated.timing(position, { toValue: part, duration: MOVE_MS, useNativeDriver: false }).start();
    }, [part]);
    if (!position) return <View style={[styles.bar, styles[state], { width: `${part * 100}%` }]} />;
    return <Animated.View style={[styles.bar, styles[state], { width: position.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }]} />;
}

export function SetupProgress({ title, text, part, state, retry }: Setup) {
    const { Button } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    const styles = getStyles();
    return (
        <View style={styles.card}>
            <Title>{title}</Title>
            <View
                style={styles.track}
                accessible
                accessibilityRole="progressbar"
                accessibilityLabel={title}
                accessibilityValue={{ min: 0, max: 100, now: Math.round(part * 100) }}
            >
                <Bar part={part} state={state} />
            </View>
            <View accessibilityLiveRegion="polite"><Body>{text}</Body></View>
            {retry && <Button text={SETUP.retry} onPress={retry} />}
        </View>
    );
}
