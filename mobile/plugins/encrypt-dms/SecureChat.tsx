/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DmState } from "../../../src/plugins/encryptDMs/protocol/dm";
import { getSafetyCode, NO_KEY_ID } from "../../../src/plugins/encryptDMs/protocol/handshake";
import { PASSWORD_TEXTS, WARNINGS } from "../../../src/plugins/encryptDMs/protocol/texts";
import { showToast } from "../../shared/discord";
import { openSheet } from "../../shared/sheets";
import { getChatName, getEngine, getNames, hasLoadFailed, useEngine } from "./secureChats";

interface Chat {
    channelId: string;
    useIsOff(): boolean;
    onTurnOn(): void;
    onTurnOff(): void;
}

const CODE_COLUMNS = 4;

const Body = ({ children }: { children: React.ReactNode; }) => {
    const { Text } = valenced.discord.design.Design;
    return <Text variant="text-md/medium" color="text-default">{children}</Text>;
};

const Title = ({ children, color = "text-default" }: { children: React.ReactNode; color?: string; }) => {
    const { Text } = valenced.discord.design.Design;
    return <Text variant="heading-lg/bold" color={color}>{children}</Text>;
};

/** Can't be pressed again while it is still working */
function Action({ text, variant, onPress }: { text: string; variant?: string; onPress(): Promise<unknown>; }) {
    const { Button } = valenced.discord.design.Design;
    const [isBusy, setIsBusy] = valenced.react.React.useState(false);
    const press = () => {
        setIsBusy(true);
        onPress().catch(error => {
            console.error("EncryptDMs", error);
            showToast("That didn't work. Check your connection and try again");
        }).then(() => setIsBusy(false));
    };
    return <Button text={text} variant={variant} loading={isBusy} disabled={isBusy} onPress={press} />;
}

function OffWarning({ useIsOff, onTurnOn }: Chat) {
    const { Button } = valenced.discord.design.Design;
    if (!useIsOff()) return null;
    return (
        <>
            <Body>You turned encryption off in this chat. Discord can read what you send.</Body>
            <Button text="Turn encryption on" onPress={onTurnOn} />
        </>
    );
}

/** For chats without a key, because anybody can write something that looks encrypted */
function TurnOff(chat: Chat) {
    const { Button } = valenced.discord.design.Design;
    if (chat.useIsOff()) return <OffWarning {...chat} />;
    return (
        <>
            <Body>Nothing is sent here without a key. If you don't want to encrypt this chat, you can turn that off.</Body>
            <Button text="Turn encryption off here" variant="destructive" onPress={chat.onTurnOff} />
        </>
    );
}

function Code({ channelId, state, name }: { channelId: string; state: DmState; name: string; }) {
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    const session = state.session!;
    const groups = getSafetyCode(session).split(" ");
    const lines = Array.from({ length: Math.ceil(groups.length / CODE_COLUMNS) }, (_, i) => groups.slice(i * CODE_COLUMNS, (i + 1) * CODE_COLUMNS).join("  "));
    return (
        <>
            <Title>Code of key {session.epoch}</Title>
            <Body>
                {state.isVerified
                    ? "You compared the code of this chat. It changes with every new key, and the chat stays verified."
                    : `Compare this code with ${name}, best in person or in a call, and not in this chat. If both of you see the same one, nobody is in between.`}
            </Body>
            <View style={{ alignItems: "center", gap: 4, paddingVertical: 8 }}>
                {lines.map(line => <Text key={line} variant="text-lg/medium" color="text-default" style={{ fontFamily: "monospace" }}>{line}</Text>)}
            </View>
            {!state.isVerified && <Action text="The codes are the same" onPress={() => getEngine()!.verify(channelId, session.keyId)} />}
        </>
    );
}

function Dm(chat: Chat) {
    const { channelId } = chat;
    const engine = getEngine()!;
    const record = engine.getRecord(channelId);
    const state = record?.dm;
    const name = getChatName(channelId);
    const start = () => engine.start(channelId);

    if (state?.offer) {
        const { offer } = state;
        const { text, accept } = WARNINGS[offer.kind](name, !state.isSecure);
        return (
            <>
                <Body>{text}{state.isSecure && " Nothing is sent in this chat until you decide."}</Body>
                <Action text={accept} variant={state.isSecure ? "destructive" : "primary"} onPress={() => engine.accept(channelId, offer)} />
                <Action text={state.session ? "Keep the old key" : "Not now"} variant="secondary" onPress={() => engine.decline(channelId, offer)} />
            </>
        );
    }

    if (state?.pending?.base === NO_KEY_ID || state?.ready?.session.base === NO_KEY_ID || state?.approval) return (
        <>
            <Body>
                Waiting for {name}. Both of you need EncryptDMs, and this continues by itself once they are online.
                {state.isSecure ? " Nothing is sent in this chat until then." : " Until then this chat works like before."}
            </Body>
            {!state.ready && <Action text={state.session ? "Keep the old key" : "Cancel"} variant="secondary" onPress={() => engine.decline(channelId, undefined)} />}
        </>
    );

    if (!state?.session) return (
        <>
            <Body>
                {state?.isSecure
                    ? "Somebody writes encrypted here, but this phone doesn't have the key. If your computer does, link them or restore a backup in the plugin's settings. You can also start with a new key."
                    : `Agree on a key with ${name}, without sending a password. It's safe against quantum computers, and Discord can't read what you write.`}
            </Body>
            <Action text="Start secure chat" onPress={start} />
            {state?.isSecure && <TurnOff {...chat} />}
        </>
    );

    const { password } = state.session;
    return (
        <>
            <Title color={state.isVerified ? "text-feedback-positive" : undefined}>{state.isVerified ? "Verified" : "Encrypted"}</Title>
            <OffWarning {...chat} />
            {!chat.useIsOff() && <Body>{state.isRestored ? "This key is from a backup. Messages can be sent once there is a new one." : "New messages and files are encrypted. Keys are replaced by themselves every week."}</Body>}
            {password && !state.isVerified && <Body>{PASSWORD_TEXTS[password]}</Body>}
            {record?.unsafe && <Body>A device that you unlinked can still read this chat until {name} is online and the key was replaced.</Body>}
            <Code channelId={channelId} state={state} name={name} />
            <Body>Something doesn't work? You can start again with a new key. {name} is asked whether that's right.</Body>
            <Action text="Start again" variant="destructive" onPress={start} />
        </>
    );
}

function Group(chat: Chat) {
    const { channelId } = chat;
    const engine = getEngine()!;
    const group = engine.getRecord(channelId)?.group;
    const start = () => engine.start(channelId).then(result => {
        if (result === "no-members") showToast("Start a secure chat with at least one person in this group first");
    });

    if (!group?.isSecure) return (
        <>
            <Body>Everybody who has a secure chat with you gets a key for this group. People who join or leave get no access to what was written before or after.</Body>
            <Action text="Encrypt this group" onPress={start} />
        </>
    );

    const session = group.state?.session;
    const recipients: string[] = valenced.discord.flux.Stores.ChannelStore.getChannel(channelId)?.recipients ?? [];
    const without = recipients.filter(id => !session?.readerIds.includes(id));
    return (
        <>
            <Title>Encrypted</Title>
            <OffWarning {...chat} />
            <Body>{session ? `Everybody uses key ${session.epoch}.` : "This device doesn't have the newest key. Others are asked for it, and a new one is made when you write."}</Body>
            {!session && !chat.useIsOff() && <TurnOff {...chat} />}
            {session && without.length > 0 && <Body>Can't read new messages: {getNames(without)}. They need EncryptDMs and a secure chat with somebody in this group.</Body>}
        </>
    );
}

function SecureChat(chat: Chat) {
    const { View } = valenced.react.ReactNative;
    const engine = useEngine();
    const channel = valenced.discord.flux.Stores.ChannelStore.getChannel(chat.channelId);
    return (
        <View style={{ padding: 16, gap: 12 }}>
            {!channel?.isDM() && !channel?.isGroupDM() ? <Body>Only direct messages and groups can have a secure chat.</Body>
                : !engine ? <Body>{hasLoadFailed() ? "Your keys couldn't be loaded, so nothing is sent in direct messages and groups. Restart Discord to try again." : "Loading…"}</Body>
                    : channel.isDM() ? <Dm {...chat} /> : <Group {...chat} />}
        </View>
    );
}

export const openSecureChat = (chat: Chat) => openSheet(`Secure chat: ${getChatName(chat.channelId)}`, <SecureChat {...chat} />);
