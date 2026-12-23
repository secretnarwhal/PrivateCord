/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { Microphone } from "@components/Icons";
import { canSendVoiceMessages, openVoiceMessageModal } from "@plugins/voiceMessages";
import { isAndroidBubble, openInFullApp } from "@utils/androidApp";
import { Channel, User } from "@vencord/discord-types";
import { findByPropsLazy, findModuleId, proxyLazyWebpack, wreq } from "@webpack";
import {
    ChannelStore,
    GuildMemberCountStore,
    UserStore,
    useStateFromStores,
} from "@webpack/common";
import { ReactNode } from "react";

import { openChannelDetails } from "./ChannelDetails";
import { cl, GiftIcon, MagnifyingGlassIcon, MaximizeIcon, PhoneCallIcon, VideoIcon } from "./common";
import { Icon } from "./ui";

const CallActions = findByPropsLazy("call", "ring") as {
    call(channelId: string, video: boolean, ring: boolean, recipientId: string | null): void;
};

const call = (channel: Channel, video: boolean) =>
    CallActions.call(channel.id, video, true, channel.isDM() ? channel.recipients[0] : null);

function OnlineCount({ guildId }: { guildId: string }) {
    const count = useStateFromStores([GuildMemberCountStore], () =>
        GuildMemberCountStore.getOnlineCount(guildId),
    );
    return count ? <div className={cl("online")}>{count.toLocaleString()} Online</div> : null;
}

export function HeaderButtons({
    channelId,
    original,
}: {
    channelId?: string;
    original: ReactNode;
}) {
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channelId!));
    if (!channel) return original;

    if (isAndroidBubble) {
        return (
            <button
                className={cl("header-button")}
                aria-label="Open in the full app"
                onClick={() => openInFullApp({ path: `/channels/@me/${channelId}` })}
            >
                <MaximizeIcon width={22} height={22} size="custom" color="currentColor" />
            </button>
        );
    }

    return (
        <>
            {original}
            {channel.guild_id && <OnlineCount guildId={channel.guild_id} />}
            {channel.isPrivate() && (
                <>
                    <button
                        className={cl("header-button")}
                        aria-label="Voice call"
                        onClick={() => call(channel, false)}
                    >
                        <PhoneCallIcon width={22} height={22} size="custom" color="currentColor" />
                    </button>
                    <button
                        className={cl("header-button")}
                        aria-label="Video call"
                        onClick={() => call(channel, true)}
                    >
                        <VideoIcon width={22} height={22} size="custom" color="currentColor" />
                    </button>
                </>
            )}
            <button
                className={cl("header-button")}
                aria-label="Search"
                onClick={() => openChannelDetails(channel.id, true)}
            >
                <MagnifyingGlassIcon width={22} height={22} size="custom" color="currentColor" />
            </button>
        </>
    );
}

// Opens the choice of what to give
const openGift = proxyLazyWebpack(() => {
    const id = findModuleId('"gift-selection-modal"');
    return id && Object.values(wreq(id)).find(value => typeof value === "function");
}) as (options: { giftRecipient?: User; analyticsLocations: string[] }) => void;

export const GiftButton: ChatBarButtonFactory = ({ channel, isAnyChat }) =>
    isAnyChat && !isAndroidBubble ? (
        <ChatBarButton
            tooltip="Send a gift"
            onClick={() =>
                openGift({
                    giftRecipient: channel.isDM() ? UserStore.getUser(channel.recipients[0]) : undefined,
                    analyticsLocations: [],
                })
            }
            buttonProps={{ className: cl("gift") }}
        >
            <Icon as={GiftIcon} size={22} />
        </ChatBarButton>
    ) : null;

export const VoiceMessageButton: ChatBarButtonFactory = ({ channel, isAnyChat }) =>
    isAnyChat && canSendVoiceMessages(channel) ? (
        <ChatBarButton
            tooltip="Record voice message"
            onClick={openVoiceMessageModal}
            buttonProps={{ className: cl("mic") }}
        >
            <Microphone width={22} height={22} />
        </ChatBarButton>
    ) : null;
