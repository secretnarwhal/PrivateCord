/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isAndroidBubble, sendToAndroidApp } from "@utils/androidApp";
import { Message } from "@vencord/discord-types";
import { findByCodeLazy } from "@webpack";
import {
    ChannelStore,
    FluxDispatcher,
    MessageStore,
    MessageTypeSets,
    PermissionsBits,
    PermissionStore,
    SelectedChannelStore,
    UserStore,
} from "@webpack/common";

import { openChannelDetails } from "./ChannelDetails";
import { isWithoutPage } from "./common";
import { getReaction } from "./settings/app";
import { DoubleTapEmoji, SwipeMode, SwipeRightToLeft } from "./settings/stored";

const addReaction = findByCodeLazy("userHasReactedWithEmoji(", '"Message Shortcut"===');
const removeReaction = findByCodeLazy("location:", ".isRetry;", '"MESSAGE_REACTION_REMOVE"', "userId:");

const LONG_PRESS_MS = 400;
const MOVE_TOLERANCE = 10;
const DOUBLE_TAP_MS = 300;
const REPLY_DISTANCE = 64;
const EDITABLE = "input, textarea, [contenteditable=true]";

let isHomeOpen: () => boolean;
let closeHome: () => void;
let abortController: AbortController | undefined;

let start: { x: number; y: number; time: number; target: Element } | undefined;
let longPressTimer: ReturnType<typeof setTimeout> | undefined;
let wasLongPress = false;
let isOutsidePopout = false;
let swipedPage: HTMLElement | null = null;
let swipedMessage: HTMLElement | null = null;
let isSwipingToDetails = false;
let lastTap: { id: string; time: number } | undefined;

const getPage = () =>
    document.querySelector<HTMLElement>(
        '[class*="base_"] > [class*="content_"] > [class*="page_"]',
    );

function longPress({ x, y, target }: NonNullable<typeof start>) {
    // Some menu items only work while the message is hovered
    target.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, view: window, clientX: x, clientY: y }),
    );
    target.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true, view: window, clientX: x, clientY: y }),
    );

    const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: x,
        clientY: y,
        button: 2,
    });
    // Discord prevents the default menu whenever it shows its own
    wasLongPress = !target.dispatchEvent(event);
    if (wasLongPress) sendToAndroidApp({ type: "haptic" });
}

function canScrollSideways(element: Element | null, deltaX: number) {
    for (; element; element = element.parentElement) {
        if (
            element.scrollWidth <= element.clientWidth ||
            !/auto|scroll/.test(getComputedStyle(element).overflowX)
        )
            continue;
        if (
            deltaX > 0
                ? element.scrollLeft > 0
                : element.scrollLeft + element.clientWidth < element.scrollWidth - 1
        )
            return true;
    }
    return false;
}

function canSwipe(target: Element, deltaX: number) {
    // A bubble has nothing to go back to
    if (isAndroidBubble) return null;

    const page = getPage();
    // Only the main screen itself, not something on top of it
    if (
        !page ||
        !page.parentElement!.contains(target) ||
        target.closest("input[type=range], [role=slider], video")
    )
        return null;
    if (deltaX > 0 === isHomeOpen() || canScrollSideways(target, deltaX)) return null;
    // No chat has been opened yet
    if (deltaX < 0 && isWithoutPage()) return null;
    return page;
}

const getMessageElement = (target: Element) =>
    target.closest<HTMLElement>('li[id^="chat-messages-"]');

function getMessage(element: Element): Message | undefined {
    const [, channelId, messageId] = /^chat-messages-(\d+)-(\d+)$/.exec(element.id) ?? [];
    return MessageStore.getMessage(channelId, messageId);
}

function canReply(message: Message | undefined) {
    if (!message || (message.state as string) !== "SENT" || !MessageTypeSets.REPLYABLE.has(message.type))
        return false;
    const channel = ChannelStore.getChannel(message.channel_id);
    return channel.isPrivate() || PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
}

function startSwipingLeft(target: Element) {
    if (
        isHomeOpen() ||
        !getPage()?.contains(target) ||
        target.closest("input[type=range], [role=slider], video") ||
        canScrollSideways(target, -1)
    )
        return;

    if (SwipeRightToLeft.getSetting() === SwipeMode.DETAILS) {
        isSwipingToDetails = !isAndroidBubble && !isWithoutPage();
        return;
    }
    const element = getMessageElement(target);
    if (element && canReply(getMessage(element))) swipedMessage = element;
}

function reply(message: Message) {
    const channel = ChannelStore.getChannel(message.channel_id);
    const isOwn = message.author.id === UserStore.getCurrentUser().id;
    FluxDispatcher.dispatch({
        type: "CREATE_PENDING_REPLY",
        channel,
        message,
        shouldMention: !isOwn,
        showMentionToggle: !channel.isPrivate() && !isOwn,
    });
}

function onTap(event: TouchEvent, target: Element) {
    const element = getMessageElement(target);
    const isControl = target.closest('a, button, [role="button"], img, video, ' + EDITABLE);
    if (!element || isControl || DoubleTapEmoji.getSetting().disableDoubleTap?.value) return;

    const isDouble =
        lastTap?.id === element.id && event.timeStamp - lastTap.time < DOUBLE_TAP_MS;
    lastTap = isDouble ? undefined : { id: element.id, time: event.timeStamp };
    const message = getMessage(element);
    if (!isDouble || !message) return;

    // Would select the word otherwise
    event.preventDefault();
    const emoji = getReaction();
    sendToAndroidApp({ type: "haptic" });
    const { channel_id: channelId, id: messageId } = message;
    if ((message as any).userHasReactedWithEmoji(emoji, false))
        removeReaction({ channelId, messageId, emoji });
    else addReaction(channelId, messageId, emoji);
}

// Tapping next to a menu should only close it, not also press what's there.
// Discord would close it on pointerdown, and the rest of the touch would then go to whatever is behind it
function onPointerDown(event: PointerEvent) {
    isOutsidePopout =
        !(event.target as Element).closest('[role="menu"], [role="dialog"]') &&
        !!window.__privatecord?.isPopoutOpen();
    if (isOutsidePopout) event.stopImmediatePropagation();
}

function onTouchStart(event: TouchEvent) {
    clearTimeout(longPressTimer);
    wasLongPress = false;
    start = undefined;
    if (event.touches.length !== 1 || !(event.target instanceof Element)) return;

    if (isOutsidePopout) {
        event.preventDefault();
        window.__privatecord!.closePopout();
        return;
    }

    const { clientX: x, clientY: y } = event.touches[0];
    const touch = (start = { x, y, time: event.timeStamp, target: event.target });
    if (!event.target.closest(EDITABLE))
        longPressTimer = setTimeout(() => longPress(touch), LONG_PRESS_MS);
}

function onTouchMove(event: TouchEvent) {
    if (!start || wasLongPress) return;

    const deltaX = event.touches[0].clientX - start.x;
    const deltaY = event.touches[0].clientY - start.y;

    if (!swipedPage && !swipedMessage && !isSwipingToDetails) {
        if (Math.hypot(deltaX, deltaY) < MOVE_TOLERANCE) return;
        clearTimeout(longPressTimer);

        if (Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
            swipedPage = canSwipe(start.target, deltaX);
            if (!swipedPage && deltaX < 0) startSwipingLeft(start.target);
        }
        if (!swipedPage && !swipedMessage && !isSwipingToDetails) {
            start = undefined;
            return;
        }
    }

    event.preventDefault();
    if (swipedMessage) {
        const isReady = -deltaX >= REPLY_DISTANCE;
        if (isReady && !swipedMessage.dataset.vcMobileReply) sendToAndroidApp({ type: "haptic" });
        swipedMessage.dataset.vcMobileReply = isReady ? "ready" : "";
        swipedMessage.style.translate = `${Math.min(Math.max(deltaX, -REPLY_DISTANCE * 1.25), 0)}px`;
        return;
    }
    if (!swipedPage) return;

    const origin = isHomeOpen() ? innerWidth : 0;
    swipedPage.style.visibility = "visible";
    swipedPage.style.transition = "none";
    swipedPage.style.transform = `translateX(${Math.min(Math.max(origin + deltaX, 0), innerWidth)}px)`;
}

function onTouchEnd(event: TouchEvent) {
    clearTimeout(longPressTimer);
    // Lifting the finger must not click what's below it
    if (wasLongPress) event.preventDefault();
    if (!start) return;

    const isFinished = event.type === "touchend";
    if (swipedMessage) {
        const message = getMessage(swipedMessage);
        if (isFinished && swipedMessage.dataset.vcMobileReply && message) reply(message);
        delete swipedMessage.dataset.vcMobileReply;
        swipedMessage.style.translate = "";
        swipedMessage = null;
        start = undefined;
        return;
    }

    const deltaX = event.changedTouches[0].clientX - start.x;
    const speed = deltaX / (event.timeStamp - start.time);
    const isFarEnough =
        Math.abs(deltaX) > innerWidth / 3 || (Math.abs(speed) > 0.4 && Math.abs(deltaX) > 40);

    if (isSwipingToDetails) {
        isSwipingToDetails = false;
        start = undefined;
        if (isFinished && isFarEnough && deltaX < 0)
            openChannelDetails(SelectedChannelStore.getChannelId());
        return;
    }
    if (!swipedPage) {
        if (isFinished && !wasLongPress) onTap(event, start.target);
        return;
    }

    if (isFinished && isFarEnough) {
        if (deltaX > 0 && !isHomeOpen())
            FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_OPEN" });
        if (deltaX < 0) closeHome();
    }

    swipedPage.style.transition = swipedPage.style.transform = swipedPage.style.visibility = "";
    swipedPage = null;
    start = undefined;
}

// Android sends its own long press as well, which would open the menu a second time and select text
function onNativeContextMenu(event: MouseEvent) {
    if (!event.isTrusted || (event.target as Element).closest?.(EDITABLE)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
}

export function startGestures(isOpen: typeof isHomeOpen, close: typeof closeHome) {
    isHomeOpen = isOpen;
    closeHome = close;

    abortController = new AbortController();
    const options = { capture: true, passive: false, signal: abortController.signal };
    window.addEventListener("pointerdown", onPointerDown, options);
    window.addEventListener("touchstart", onTouchStart, options);
    window.addEventListener("touchmove", onTouchMove, options);
    window.addEventListener("touchend", onTouchEnd, options);
    window.addEventListener("touchcancel", onTouchEnd, options);
    window.addEventListener("contextmenu", onNativeContextMenu, options);
}

export function stopGestures() {
    clearTimeout(longPressTimer);
    abortController?.abort();
}
