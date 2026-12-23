/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { shouldBubble } from "@plugins/dmBubbles.browser/settings";
import { isAndroidBubble, sendToAndroidApp } from "@utils/androidApp";
import { useForceUpdater } from "@utils/react";
import { Channel, Message } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { ChannelStore, ReactDOM, useEffect } from "@webpack/common";

import { cl, goTo } from "./common";
import { InAppNotifications } from "./settings/stored";

export interface NewNotification {
    channelId: string;
    message: Message;
    icon: string;
    title: string;
    body: string;
}

const VISIBLE_MS = 5000;

let current: (NewNotification & { path: string }) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let update = () => {};
// Channels with a notification outside of the app
const notified = new Set<string>();

function show(notification: typeof current) {
    clearTimeout(timer);
    current = notification;
    update();
    if (notification) timer = setTimeout(() => show(undefined), VISIBLE_MS);
}

export const hideBanner = () => show(undefined);

// Direct messages of one person are up to the DMBubbles plugin, unless the app is open and they don't use bubbles
export function onNotification(notification: NewNotification) {
    if (isAndroidBubble) return;

    const { channelId, icon, title, body } = notification;
    const channel: Channel | undefined = ChannelStore.getChannel(channelId);
    if (!channel) return;

    const isDm = channel.type === ChannelType.DM;
    const path = `/channels/${channel.guild_id ?? "@me"}/${channelId}`;
    if (document.visibilityState === "visible") {
        const isBubble = isDm && shouldBubble(channel.recipients[0]);
        if (!isBubble && InAppNotifications.getSetting()) show({ ...notification, path });
        return;
    }
    if (isDm) return;

    notified.add(channelId);
    sendToAndroidApp({
        type: "notification",
        channelId,
        guildId: channel.guild_id ?? "@me",
        name: title,
        text: body,
        avatar: new URL(icon, location.origin).href,
    });
}

export function onRead({ channelId }: { channelId: string }) {
    if (notified.delete(channelId)) sendToAndroidApp({ type: "read", channelId });
}

export function Banner() {
    const forceUpdate = useForceUpdater();
    useEffect(() => {
        update = forceUpdate;
        return () => {
            update = () => {};
        };
    }, []);
    if (!current) return null;

    const { message, icon, title, body, path } = current;
    return ReactDOM.createPortal(
        <button
            key={message.id}
            className={cl("banner")}
            onClick={e => {
                e.stopPropagation();
                hideBanner();
                goTo(path);
            }}
            onTouchMove={hideBanner}
        >
            <img src={icon} alt="" />
            <span>
                <b>{title}</b>
                <span>{body}</span>
            </span>
        </button>,
        document.body,
    );
}
