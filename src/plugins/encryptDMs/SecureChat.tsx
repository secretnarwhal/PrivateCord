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
import { Logger } from "@utils/Logger";
import { Margins } from "@utils/margins";
import { RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, Modal, openModal, showToast, UserStore, useState } from "@webpack/common";

import { openEncryptDMsModal } from "./EncryptDMsModal";
import { getChannelLabel } from "./keys";
import { DmState, Offer } from "./protocol/dm";
import { ChatRecord } from "./protocol/engine";
import { getSafetyCode } from "./protocol/handshake";
import { getEngine, useEngine } from "./secureChats";
import { cl } from "./utils";

const logger = new Logger("EncryptDMs");

/** Buttons can't be pressed again while something is still going on */
function useAction() {
    const [isBusy, setIsBusy] = useState(false);
    const run = (action: () => Promise<unknown>) => () => {
        setIsBusy(true);
        action().catch(error => {
            logger.error("Secure chat action failed", error);
            showToast({ text: "That didn't work. Check your connection and try again.", variant: "critical" });
        }).finally(() => setIsBusy(false));
    };
    return { isBusy, run };
}

const WARNINGS: Record<Offer["kind"], (name: string, isNew: boolean) => { text: string; accept: string; }> = {
    new: (name, isNew) => isNew
        ? { text: `${name} wants to start a secure chat with you.`, accept: "Start secure chat" }
        : { text: `${name}'s key changed. They may have a new device or installed Discord again. It could also be somebody who has their account, so ask them in another way, for example in a call.`, accept: "Use the new key" },
    old: name => ({ text: `${name} uses an old key, maybe from a backup. Ask them in another way whether that's right, because somebody could have stolen it.`, accept: "Make a new key" }),
    device: () => ({ text: "Another device of yours uses a different key in this chat. Use it only if you accepted it there.", accept: "Use that key here too" }),
    confirmed: name => ({ text: `${name} uses the key that you didn't want to keep.`, accept: "Use it after all" }),
    unlinked: () => ({ text: "A device of yours that isn't linked started a secure chat here. If that wasn't you, change your Discord password.", accept: "Make a new key" })
};

const PASSWORD_TEXTS = {
    matches: "You both have the same password for this chat. That's a good sign, but only comparing the codes makes sure.",
    differs: "Your passwords for this chat are different. Compare the codes before you trust this chat.",
    missing: "You have a password for this chat, but the other side doesn't. Compare the codes before you trust this chat."
};

interface ChatProps {
    channelId: string;
    record: ChatRecord | undefined;
}

function VerifySection({ channelId, state, name }: { channelId: string; state: DmState; name: string; }) {
    const { isBusy, run } = useAction();
    const session = state.session!;
    return (
        <section className={Margins.top16}>
            <Heading>Code of key {session.epoch}</Heading>
            <Paragraph className={Margins.bottom8}>
                {state.isVerified
                    ? "You compared the code of this chat. It changes with every new key, and the chat stays verified."
                    : `Compare this code with ${name}, best in person or in a call, and not in this chat. If both of you see the same one, nobody is in between.`}
            </Paragraph>
            <code className={cl("code")}>{getSafetyCode(session).split(" ").map((group, i) => <span key={i}>{group} </span>)}</code>
            {!state.isVerified && (
                <Button className={Margins.top8} disabled={isBusy} onClick={run(() => getEngine()!.verify(channelId, session.keyId))}>
                    The codes are the same
                </Button>
            )}
        </section>
    );
}

function DmSection({ channelId, record }: ChatProps) {
    const { isBusy, run } = useAction();
    const name = getChannelLabel(channelId);
    const engine = getEngine()!;
    const state = record?.dm;
    const start = run(() => engine.start(channelId));
    const isStarting = state?.pending?.base === "0".repeat(16) || state?.ready?.session.base === "0".repeat(16) || state?.approval !== undefined;

    if (state?.offer) {
        const { offer } = state;
        const { text, accept } = WARNINGS[offer.kind](name, !state.isSecure);
        return (
            <ErrorCard className={cl("warning")}>
                <Paragraph className={Margins.bottom16}>{text}{state.isSecure && " Nothing is sent in this chat until you decide."}</Paragraph>
                <Flex>
                    <Button variant={state.isSecure ? "dangerPrimary" : "primary"} disabled={isBusy} onClick={run(() => engine.accept(channelId, offer))}>{accept}</Button>
                    <Button variant="secondary" disabled={isBusy} onClick={run(() => engine.decline(channelId, offer))}>{state.session ? "Keep the old key" : "Not now"}</Button>
                </Flex>
            </ErrorCard>
        );
    }

    if (isStarting) return (
        <>
            <Paragraph className={Margins.bottom8}>
                Waiting for {name}. Both of you need EncryptDMs, and this continues by itself once they are online.
                {state!.isSecure ? " Nothing is sent in this chat until then." : " Until then this chat works like before."}
            </Paragraph>
            {!state!.ready && <Button variant="secondary" disabled={isBusy} onClick={run(() => engine.decline(channelId, undefined))}>{state!.session ? "Keep the old key" : "Cancel"}</Button>}
        </>
    );

    if (!state?.session) return (
        <>
            <Paragraph className={Margins.bottom8}>
                {state?.isSecure
                    ? "Another device of yours has the key of this chat. Link this device or restore a backup in the EncryptDMs settings, or start again with a new key."
                    : `Agree on a key with ${name}, without sending a password. It's safe against quantum computers, and Discord can't read what you write.`}
            </Paragraph>
            <Button disabled={isBusy} onClick={start}>Start secure chat</Button>
        </>
    );

    const { password } = state.session;
    return (
        <>
            <Heading className={cl(state.isVerified ? "verified" : "encrypted")}>{state.isVerified ? "Verified" : "Encrypted"}</Heading>
            <Paragraph>{state.isRestored ? "This key is from a backup. Messages can be sent once there is a new one." : "New messages and files are encrypted. Keys are replaced by themselves every week."}</Paragraph>
            {password && !state.isVerified && <Paragraph className={Margins.top8}>{PASSWORD_TEXTS[password]}</Paragraph>}
            {record?.unsafe && <Paragraph className={Margins.top8}>A device that you unlinked can still read this chat until {name} is online and the key was replaced.</Paragraph>}
            <VerifySection channelId={channelId} state={state} name={name} />
            <section className={Margins.top16}>
                <Paragraph className={Margins.bottom8}>Something doesn't work? You can start again with a new key. {name} is asked whether that's right.</Paragraph>
                <Button variant="dangerSecondary" size="small" disabled={isBusy} onClick={start}>Start again</Button>
            </section>
        </>
    );
}

function GroupSection({ channelId, record }: ChatProps) {
    const { isBusy, run } = useAction();
    const group = record?.group;
    const { recipients } = ChannelStore.getChannel(channelId);
    const getNames = (ids: string[]) => ids.map(id => UserStore.getUser(id)?.username ?? id).join(", ");
    const start = run(async () => {
        if (await getEngine()!.start(channelId) === "no-members") showToast({ text: "Start a secure chat with at least one person in this group first.", variant: "critical" });
    });

    if (!group?.isSecure) return (
        <>
            <Paragraph className={Margins.bottom8}>Everybody who has a secure chat with you gets a key for this group. People who join or leave get no access to what was written before or after.</Paragraph>
            <Button disabled={isBusy} onClick={start}>Encrypt this group</Button>
        </>
    );

    const session = group.state?.session;
    const without = recipients.filter(id => !session?.readerIds.includes(id));
    return (
        <>
            <Heading className={cl("encrypted")}>Encrypted</Heading>
            <Paragraph>{session ? `Everybody uses key ${session.epoch}.` : "This device doesn't have the newest key. Others are asked for it, and a new one is made when you write."}</Paragraph>
            {session && without.length > 0 && (
                <ErrorCard className={cl("warning")}>
                    <Paragraph>Can't read new messages: {getNames(without)}. They need EncryptDMs and a secure chat with somebody in this group.</Paragraph>
                </ErrorCard>
            )}
        </>
    );
}

function SecureChatModal({ rootProps, channelId }: { rootProps: RenderModalProps; channelId: string; }) {
    const engine = useEngine();
    const channel = ChannelStore.getChannel(channelId);
    const record = engine?.getRecord(channelId);
    const Section = channel?.isGroupDM() ? GroupSection : DmSection;
    return (
        <Modal {...rootProps} title={`Secure chat: ${getChannelLabel(channelId)}`}>
            {engine && channel ? <Section channelId={channelId} record={record} /> : <Paragraph>Loading…</Paragraph>}
            <TextButton className={Margins.top16} onClick={() => { rootProps.onClose(); openEncryptDMsModal(); }}>Devices, backups and passwords</TextButton>
        </Modal>
    );
}

let isOpen = false;

export function openSecureChatModal(channelId: string) {
    if (isOpen) return;
    isOpen = true;
    openModal(props => <SecureChatModal rootProps={props} channelId={channelId} />, { onCloseCallback: () => { isOpen = false; } });
}
