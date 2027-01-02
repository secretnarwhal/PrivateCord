/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NO_KEY_ID } from "../../../src/plugins/secureChats/protocol/handshake";
import { describeOffer } from "../../../src/plugins/secureChats/protocol/texts";
import { openLongSheet } from "../../shared/sheets";
import { Action, Body, Chat, Code, OffWarning, Title, TurnOff } from "./chatParts";
import { GroupMenu } from "./GroupMenu";
import { PhrasesEntry } from "./Phrases";
import { getChatName, getEngine, hasLoadFailed, setups, useEngine } from "./secureChats";
import { SetupProgress } from "./SetupProgress";

function Dm(chat: Chat) {
    const { channelId } = chat;
    const engine = getEngine()!;
    const record = engine.getRecord(channelId);
    const state = record?.dm;
    const name = getChatName(channelId);
    const start = () => setups.setUp(channelId, () => engine.start(channelId));

    if (state?.offer) {
        const { offer } = state;
        const { text, accept, decline } = describeOffer(offer, state, name);
        return (
            <>
                <Body>{text}{state.isSecure && " Nothing is sent in this chat until you decide."}</Body>
                <Action text={accept} variant={state.isSecure ? "destructive" : "primary"} onPress={() => engine.accept(channelId, offer)} />
                <Action text={decline} variant="secondary" onPress={() => engine.decline(channelId, offer)} />
            </>
        );
    }

    if (state?.pending?.base === NO_KEY_ID || state?.ready?.session.base === NO_KEY_ID || state?.approval) return (
        <>
            <Body>
                Waiting for {name}. Both of you need SecureChats, and this continues by itself once they are online.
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
        </>
    );

    return (
        <>
            <Title color={state.isVerified ? "text-feedback-positive" : undefined}>{state.isVerified ? "Verified" : "Encrypted"}</Title>
            {!chat.useIsOff() && <Body>{state.isRestored ? "This key is from a backup. Messages can be sent once there is a new one." : "New messages and files are encrypted. Keys are replaced by themselves every week."}</Body>}
            {record?.unsafe && <Body>A device that you unlinked can still read this chat until {name} is online and the key was replaced.</Body>}
            <Code channelId={channelId} state={state} name={name} />
            <Body>Something doesn't work? You can start again with a new key. {name} is asked whether that's right.</Body>
            <Action text="Start again" variant="destructive" onPress={start} />
        </>
    );
}

function SecureChat(chat: Chat) {
    const { React, ReactNative: { View } } = valenced.react;
    const engine = useEngine();
    const setup = setups.get(chat.channelId);
    React.useEffect(() => () => setups.close(chat.channelId), []);
    const channel = valenced.discord.flux.Stores.ChannelStore.getChannel(chat.channelId);
    return (
        <View style={{ padding: 16, gap: 12 }}>
            {!channel?.isDM() && !channel?.isGroupDM() ? <Body>Only direct messages and groups can have a secure chat.</Body>
                : !engine ? <Body>{hasLoadFailed() ? "Your keys couldn't be loaded, so nothing is sent in direct messages and groups. Restart Discord to try again." : "Loading…"}</Body>
                    : <>
                        {setup && <SetupProgress {...setup} />}
                        {setup?.state === "running" ? null : !channel.isDM() ? <GroupMenu {...chat} /> : (
                            <>
                                {engine.isSecure(chat.channelId) && <OffWarning {...chat} />}
                                <Dm {...chat} />
                                {engine.isSecure(chat.channelId) && (
                                    <>
                                        <PhrasesEntry storage={chat.storage} />
                                        <TurnOff {...chat} />
                                    </>
                                )}
                            </>
                        )}
                    </>}
        </View>
    );
}

export const openSecureChat = (chat: Chat) => openLongSheet(`Secure chat: ${getChatName(chat.channelId)}`, <SecureChat {...chat} />);
