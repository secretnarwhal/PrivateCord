/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { ChannelStore, SelectedChannelStore, useStateFromStores } from "@webpack/common";

import { openSecureChatModal } from "./SecureChat";
import { useAttention, useEngine } from "./secureChats";
import { ShieldIcon } from "./ShieldIcon";
import { disabledChats } from "./store";
import { cl } from "./utils";

export const ChatBarIcon: ChatBarButtonFactory = ({ isMainChat }) => {
    const channelId = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());
    const record = useEngine()?.getRecord(channelId);
    disabledChats.use();
    const badge = useAttention(channelId);

    const channel = ChannelStore.getChannel(channelId);
    if (!isMainChat || !channel?.isDM() && !channel?.isGroupDM()) return null;

    const isOff = disabledChats.get(channelId);
    const isSecure = !isOff && (record?.dm?.isSecure || record?.group?.isSecure);

    return (
        <ChatBarButton
            badge={badge}
            tooltip={isSecure ? record?.dm?.isVerified ? "Verified secure chat" : "Secure chat" : "Start secure chat"}
            onClick={() => openSecureChatModal(channelId)}
            buttonProps={{ "aria-haspopup": "dialog" }}
        >
            <ShieldIcon className={cl({ "is-on": isSecure, "chat-button": true })} />
        </ChatBarButton>
    );
};
