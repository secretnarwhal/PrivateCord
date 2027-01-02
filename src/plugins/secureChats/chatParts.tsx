/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { ErrorCard } from "@components/ErrorCard";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Logger } from "@utils/Logger";
import { Margins } from "@utils/margins";
import { showToast, useState } from "@webpack/common";

import { DmState } from "./protocol/dm";
import { getSafetyCode } from "./protocol/handshake";
import { describeFailure } from "./protocol/texts";
import { getEngine, prepareSend, setups } from "./secureChats";
import { disabledChats } from "./store";
import { cl } from "./utils";

const logger = new Logger("SecureChats");

/** Buttons can't be pressed again while something is still going on */
export function useAction() {
    const [isBusy, setIsBusy] = useState(false);
    const run = (action: () => Promise<unknown>) => () => {
        setIsBusy(true);
        action().catch(error => {
            logger.error("Secure chat action failed", error);
            showToast({ text: `${describeFailure(error)}.`, variant: "critical" });
        }).finally(() => setIsBusy(false));
    };
    return { isBusy, run };
}

export function DisabledWarning({ channelId }: { channelId: string; }) {
    disabledChats.use();
    if (!disabledChats.get(channelId)) return null;
    const turnOn = () => {
        disabledChats.remove(channelId);
        setups.setUp(channelId, () => prepareSend(channelId));
    };
    return (
        <ErrorCard className={cl("warning")}>
            <Paragraph className={Margins.bottom8}>You turned encryption off in this chat. Discord can read what you send.</Paragraph>
            <Button size="small" onClick={turnOn}>Turn on</Button>
        </ErrorCard>
    );
}

/** Also for chats without a key, because anybody can write something that looks encrypted */
export function TurnOff({ channelId, hasKey }: { channelId: string; hasKey?: boolean; }) {
    disabledChats.use();
    if (disabledChats.get(channelId)) return <DisabledWarning channelId={channelId} />;
    return (
        <section className={Margins.top16}>
            <Paragraph className={Margins.bottom8}>{!hasKey && "Nothing is sent here without a key. "}If you don't want to encrypt this chat, you can turn that off. Discord can read what you send then.</Paragraph>
            <Button variant="dangerSecondary" size="small" onClick={() => disabledChats.set(channelId, true)}>Turn encryption off here</Button>
        </section>
    );
}

/** memberId is only for the keys of a group, and isGroup is for members whose code isn't the one of a whole chat */
export function VerifySection({ channelId, memberId, state, name, isGroup }: { channelId: string; memberId?: string; state: DmState; name: string; isGroup?: boolean; }) {
    const { isBusy, run } = useAction();
    const session = state.session!;
    return (
        <section className={Margins.top16}>
            <Heading>{isGroup ? `Make sure that it's really ${name}` : `Code of key ${session.epoch}`}</Heading>
            <Paragraph className={Margins.bottom8}>
                {state.isVerified
                    ? isGroup
                        ? `You compared this code with ${name}. It changes from time to time, and ${name} stays verified.`
                        : "You compared the code of this chat. It changes with every new key, and the chat stays verified."
                    : `Compare this code with ${name}, best in person or in a call, and not in this chat. If both of you see the same one, nobody is in between.`}
            </Paragraph>
            <code className={cl("code")}>{getSafetyCode(session).split(" ").map((group, i) => <span key={i}>{group} </span>)}</code>
            {!state.isVerified && (
                <Button className={Margins.top8} disabled={isBusy} onClick={run(() => getEngine()!.verify(channelId, session.keyId, memberId))}>
                    The codes are the same
                </Button>
            )}
        </section>
    );
}
