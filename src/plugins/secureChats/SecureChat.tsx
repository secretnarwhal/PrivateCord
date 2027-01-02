/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button, TextButton } from "@components/Button";
import { ErrorCard } from "@components/ErrorCard";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Margins } from "@utils/margins";
import { RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, Modal, openModal, useEffect } from "@webpack/common";

import { DisabledWarning, TurnOff, useAction, VerifySection } from "./chatParts";
import { GroupMenu } from "./GroupMenu";
import { PhrasesEntry } from "./Phrases";
import { ChatRecord } from "./protocol/engine";
import { NO_KEY_ID } from "./protocol/handshake";
import { describeOffer } from "./protocol/texts";
import { getEngine, hasLoadFailed, setups, useEngine } from "./secureChats";
import { openSettingsModal } from "./SettingsModal";
import { SetupProgress } from "./SetupProgress";
import { disabledChats, getChannelLabel } from "./store";
import { cl } from "./utils";

interface ChatProps {
    channelId: string;
    record: ChatRecord | undefined;
}

function DmSection({ channelId, record }: ChatProps) {
    const { isBusy, run } = useAction();
    disabledChats.use();
    const isOff = disabledChats.get(channelId);
    const name = getChannelLabel(channelId);
    const engine = getEngine()!;
    const state = record?.dm;
    const start = run(() => setups.setUp(channelId, () => engine.start(channelId)));
    const isStarting = state?.pending?.base === NO_KEY_ID || state?.ready?.session.base === NO_KEY_ID || state?.approval !== undefined;

    if (state?.offer) {
        const { offer } = state;
        const { text, accept, decline } = describeOffer(offer, state, name);
        return (
            <ErrorCard className={cl("warning")}>
                <Paragraph className={Margins.bottom16}>{text}{state.isSecure && " Nothing is sent in this chat until you decide."}</Paragraph>
                <Flex>
                    <Button variant={state.isSecure ? "dangerPrimary" : "primary"} disabled={isBusy} onClick={run(() => engine.accept(channelId, offer))}>{accept}</Button>
                    <Button variant="secondary" disabled={isBusy} onClick={run(() => engine.decline(channelId, offer))}>{decline}</Button>
                </Flex>
            </ErrorCard>
        );
    }

    if (isStarting) return (
        <>
            <Paragraph className={Margins.bottom8}>
                Waiting for {name}. Both of you need SecureChats, and this continues by itself once they are online.
                {state!.isSecure ? " Nothing is sent in this chat until then." : " Until then this chat works like before."}
            </Paragraph>
            {!state!.ready && <Button variant="secondary" disabled={isBusy} onClick={run(() => engine.decline(channelId, undefined))}>{state!.session ? "Keep the old key" : "Cancel"}</Button>}
        </>
    );

    if (!state?.session) return (
        <>
            <Paragraph className={Margins.bottom8}>
                {state?.isSecure
                    ? "Somebody writes encrypted here, but this device doesn't have the key. If another device of yours does, link this one or restore a backup in the SecureChats settings. You can also start with a new key."
                    : `Agree on a key with ${name}, without sending a password. It's safe against quantum computers, and Discord can't read what you write.`}
            </Paragraph>
            <Button disabled={isBusy} onClick={start}>Start secure chat</Button>
            {state?.isSecure && <TurnOff channelId={channelId} />}
        </>
    );

    return (
        <>
            <Heading className={cl(state.isVerified ? "verified" : "encrypted")}>{state.isVerified ? "Verified" : "Encrypted"}</Heading>
            <DisabledWarning channelId={channelId} />
            {!isOff && <Paragraph>{state.isRestored ? "This key is from a backup. Messages can be sent once there is a new one." : "New messages and files are encrypted. Keys are replaced by themselves every week."}</Paragraph>}
            {record?.unsafe && <Paragraph className={Margins.top8}>A device that you unlinked can still read this chat until {name} is online and the key was replaced.</Paragraph>}
            <VerifySection channelId={channelId} state={state} name={name} />
            <section className={Margins.top16}>
                <Paragraph className={Margins.bottom8}>Something doesn't work? You can start again with a new key. {name} is asked whether that's right.</Paragraph>
                <Button variant="dangerSecondary" size="small" disabled={isBusy} onClick={start}>Start again</Button>
            </section>
        </>
    );
}

function SecureChatModal({ rootProps, channelId }: { rootProps: RenderModalProps; channelId: string; }) {
    const engine = useEngine();
    const channel = ChannelStore.getChannel(channelId);
    const record = engine?.getRecord(channelId);
    const setup = setups.get(channelId);
    useEffect(() => () => setups.close(channelId), [channelId]);
    const more = (
        <>
            {engine?.isSecure(channelId) && <PhrasesEntry />}
            <TextButton className={Margins.top16} onClick={() => { rootProps.onClose(); openSettingsModal(); }}>Devices and backups</TextButton>
        </>
    );
    return (
        <Modal {...rootProps} title={`Secure chat: ${getChannelLabel(channelId)}`}>
            {setup && <SetupProgress {...setup} />}
            {setup?.state !== "running" && (engine && channel?.isGroupDM()
                ? <GroupMenu channelId={channelId}>{more}</GroupMenu>
                : <>
                    {engine && channel
                        ? <DmSection channelId={channelId} record={record} />
                        : <Paragraph>{hasLoadFailed() ? "Your keys couldn't be loaded, so nothing is sent in DMs and groups. Restart Discord to try again." : "Loading…"}</Paragraph>}
                    {more}
                </>)}
        </Modal>
    );
}

let isOpen = false;

export function openSecureChatModal(channelId: string) {
    if (isOpen) return;
    isOpen = true;
    openModal(props => <SecureChatModal rootProps={props} channelId={channelId} />, { onCloseCallback: () => { isOpen = false; } });
}
