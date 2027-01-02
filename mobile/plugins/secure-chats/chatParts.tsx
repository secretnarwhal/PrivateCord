/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DmState } from "../../../src/plugins/secureChats/protocol/dm";
import { getSafetyCode } from "../../../src/plugins/secureChats/protocol/handshake";
import { describeFailure } from "../../../src/plugins/secureChats/protocol/texts";
import { showToast } from "../../shared/discord";
import type { PhraseStorage } from "./Phrases";
import { getEngine, prepareSend, setups } from "./secureChats";

export interface Chat {
    channelId: string;
    storage: PhraseStorage;
    useIsOff(): boolean;
    setOff(value: boolean): void;
}

const CODE_COLUMNS = 4;

export const Body = ({ children }: { children: React.ReactNode; }) => {
    const { Text } = valenced.discord.design.Design;
    return <Text variant="text-md/medium" color="text-default">{children}</Text>;
};

export const Title = ({ children, color = "text-default" }: { children: React.ReactNode; color?: string; }) => {
    const { Text } = valenced.discord.design.Design;
    return <Text variant="heading-lg/bold" color={color}>{children}</Text>;
};

/** Can't be pressed again while it is still working */
export function Action({ text, variant, size, onPress }: { text: string; variant?: string; size?: string; onPress(): Promise<unknown>; }) {
    const { Button } = valenced.discord.design.Design;
    const [isBusy, setIsBusy] = valenced.react.React.useState(false);
    const press = () => {
        setIsBusy(true);
        onPress().catch(error => {
            console.error("SecureChats", error);
            showToast(describeFailure(error));
        }).then(() => setIsBusy(false));
    };
    return <Button text={text} variant={variant} size={size} loading={isBusy} disabled={isBusy} onPress={press} />;
}

export function OffWarning({ channelId, useIsOff, setOff }: Chat) {
    const { Button } = valenced.discord.design.Design;
    if (!useIsOff()) return null;
    const turnOn = () => {
        setOff(false);
        setups.setUp(channelId, () => prepareSend(channelId));
    };
    return (
        <>
            <Body>You turned encryption off in this chat. Discord can read what you send.</Body>
            <Button text="Turn encryption on" onPress={turnOn} />
        </>
    );
}

/** Also for chats without a key, because anybody can write something that looks encrypted */
export function TurnOff({ useIsOff, setOff }: Chat) {
    const { Button } = valenced.discord.design.Design;
    if (useIsOff()) return null;
    return (
        <>
            <Body>If you don't want to encrypt this chat, you can turn that off. Discord can read what you send then.</Body>
            <Button text="Turn encryption off here" variant="secondary" onPress={() => setOff(true)} />
        </>
    );
}

/** memberId is only for the keys of a group, and isGroup is for members whose code isn't the one of a whole chat */
export function Code({ channelId, memberId, state, name, isGroup }: { channelId: string; memberId?: string; state: DmState; name: string; isGroup?: boolean; }) {
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    const session = state.session!;
    const groups = getSafetyCode(session).split(" ");
    const lines = Array.from({ length: Math.ceil(groups.length / CODE_COLUMNS) }, (_, i) => groups.slice(i * CODE_COLUMNS, (i + 1) * CODE_COLUMNS).join("  "));
    return (
        <>
            <Title>{isGroup ? `Make sure that it's really ${name}` : `Code of key ${session.epoch}`}</Title>
            <Body>
                {state.isVerified
                    ? isGroup
                        ? `You compared this code with ${name}. It changes from time to time, and ${name} stays verified.`
                        : "You compared the code of this chat. It changes with every new key, and the chat stays verified."
                    : `Compare this code with ${name}, best in person or in a call, and not in this chat. If both of you see the same one, nobody is in between.`}
            </Body>
            <View style={{ alignItems: "center", gap: 4, paddingVertical: 8 }}>
                {lines.map((line, i) => <Text key={i} variant="text-md/medium" color="text-default" style={{ fontFamily: "monospace" }}>{line}</Text>)}
            </View>
            {!state.isVerified && <Action text="The codes are the same" onPress={() => getEngine()!.verify(channelId, session.keyId, memberId)} />}
        </>
    );
}
