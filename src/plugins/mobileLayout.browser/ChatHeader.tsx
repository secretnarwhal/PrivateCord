/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { Microphone } from "@components/Icons";
import { canSendVoiceMessages, openVoiceMessageModal } from "@plugins/voiceMessages";
import { isAndroidBubble, openInFullApp } from "@utils/androidApp";
import { Channel } from "@vencord/discord-types";
import { findByPropsLazy } from "@webpack";
import {
    ChannelStore,
    ComponentDispatch,
    GuildMemberCountStore,
    useEffect,
    useRef,
    useState,
    useStateFromStores,
} from "@webpack/common";
import { FormEvent, ReactNode } from "react";

import { cl, MagnifyingGlassIcon, MaximizeIcon, PhoneCallIcon, VideoIcon, XLargeIcon } from "./common";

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

// Letters end up in the wrong order when typing into Discord's search bar with a phone keyboard,
// so it is hidden and only told what to search for
function SearchBar({
    isOpen,
    close,
    original,
}: {
    isOpen: boolean;
    close(): void;
    original: ReactNode;
}) {
    const [query, setQuery] = useState("");
    const inputRef = useRef<HTMLInputElement>(null);
    const originalRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (isOpen) inputRef.current?.focus();
    }, [isOpen]);

    function search(e: FormEvent) {
        e.preventDefault();
        if (!query.trim()) return;
        ComponentDispatch.dispatch("SET_SEARCH_QUERY", { query, replace: true, performSearch: true });
        inputRef.current?.blur();
    }

    function onClose() {
        // The X in Discord's search bar, which also closes the results
        originalRef.current?.querySelector<HTMLElement>('[class*="iconLayout_"]')?.click();
        setQuery("");
        close();
    }

    return (
        <form className={cl("search", { "search-open": isOpen })} onSubmit={search}>
            <input
                ref={inputRef}
                placeholder="Search"
                enterKeyHint="search"
                value={query}
                onChange={e => setQuery(e.currentTarget.value)}
            />
            <button
                type="button"
                className={cl("header-button")}
                aria-label="Close search"
                onClick={onClose}
            >
                <XLargeIcon width={20} height={20} size="custom" color="currentColor" />
            </button>
            <div hidden ref={originalRef}>
                {original}
            </div>
        </form>
    );
}

export function HeaderButtons({
    channelId,
    original,
    renderSearch,
}: {
    channelId?: string;
    original: ReactNode;
    renderSearch(): ReactNode;
}) {
    const [isSearching, setSearching] = useState(false);
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channelId!));
    useEffect(() => setSearching(false), [channelId]);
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
                onClick={() => setSearching(true)}
            >
                <MagnifyingGlassIcon width={22} height={22} size="custom" color="currentColor" />
            </button>
            <SearchBar
                key={channelId}
                isOpen={isSearching}
                close={() => setSearching(false)}
                original={renderSearch()}
            />
        </>
    );
}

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
