/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { describeDetails } from "../../../src/plugins/secureChats/protocol/details";
import { DETAILS } from "../../../src/plugins/secureChats/protocol/texts";
import { showToast } from "../../shared/discord";
import { openLongSheet } from "../../shared/sheets";
import { Body, Title } from "./chatParts";
import { getStyles, ToneIcon } from "./GroupMenu";

const RAW_LINES = 6;

function Fact({ label, value }: { label: string; value: string; }) {
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    return (
        <View accessible accessibilityLabel={`${label}: ${value}`} style={{ gap: 2 }}>
            <Text variant="text-sm/medium" color="text-muted">{label}</Text>
            <Text variant="text-md/medium" color="text-default">{value}</Text>
        </View>
    );
}

function Details({ title, text, tone, notes, rows, phrase, raw, files }: ReturnType<typeof describeDetails>) {
    const { Button, Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    const styles = getStyles();
    const copy = () => {
        valenced.externals.ReactNativeClipboard.Clipboard.setString(raw!);
        showToast("Copied");
    };
    return (
        <View style={{ padding: 16, gap: 12 }}>
            <View style={styles.summary}>
                <ToneIcon tone={tone} size={28} />
                <View style={{ flex: 1, gap: 2 }}>
                    <Title>{title}</Title>
                    <Body>{text}</Body>
                </View>
            </View>
            {notes.map(note => (
                <View key={note} style={styles.summary}>
                    <ToneIcon tone="warning" size={20} />
                    <View style={{ flex: 1 }}><Body>{note}</Body></View>
                </View>
            ))}
            {rows.map(row => <Fact key={row.label} {...row} />)}
            {(raw || files.length > 0) && <Title>What Discord sees</Title>}
            {phrase && <Body>“{phrase}”, with this hidden in it:</Body>}
            {raw && (
                <>
                    <View style={styles.summary}>
                        <Text variant="text-sm/medium" color="text-default" numberOfLines={RAW_LINES} style={{ flex: 1, fontFamily: "monospace" }}>{raw}</Text>
                    </View>
                    <Button text="Copy" variant="secondary" onPress={copy} />
                </>
            )}
            {files.map(({ name, size }, i) => <Fact key={i} label={`File, ${size}`} value={name} />)}
        </View>
    );
}

export const openDetails = (details: ReturnType<typeof describeDetails>) => openLongSheet(DETAILS, <Details {...details} />);
