/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isAndroidBubble, sendToAndroidApp } from "@utils/androidApp";
import { FluxDispatcher } from "@webpack/common";

import { isWithoutPage } from "./common";

const LONG_PRESS_MS = 400;
const MOVE_TOLERANCE = 10;
const EDITABLE = "input, textarea, [contenteditable=true]";

let isHomeOpen: () => boolean;
let closeHome: () => void;
let abortController: AbortController | undefined;

let start: { x: number; y: number; time: number; target: Element } | undefined;
let longPressTimer: ReturnType<typeof setTimeout> | undefined;
let wasLongPress = false;
let isOutsidePopout = false;
let swipedPage: HTMLElement | null = null;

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

    if (!swipedPage) {
        if (Math.hypot(deltaX, deltaY) < MOVE_TOLERANCE) return;
        clearTimeout(longPressTimer);

        if (Math.abs(deltaX) > Math.abs(deltaY) * 1.5) swipedPage = canSwipe(start.target, deltaX);
        if (!swipedPage) {
            start = undefined;
            return;
        }
    }

    event.preventDefault();
    const origin = isHomeOpen() ? innerWidth : 0;
    swipedPage.style.visibility = "visible";
    swipedPage.style.transition = "none";
    swipedPage.style.transform = `translateX(${Math.min(Math.max(origin + deltaX, 0), innerWidth)}px)`;
}

function onTouchEnd(event: TouchEvent) {
    clearTimeout(longPressTimer);
    // Lifting the finger must not click what's below it
    if (wasLongPress) event.preventDefault();
    if (!swipedPage || !start) return;

    const deltaX = event.changedTouches[0].clientX - start.x;
    const speed = deltaX / (event.timeStamp - start.time);
    const isFarEnough =
        Math.abs(deltaX) > innerWidth / 3 || (Math.abs(speed) > 0.4 && Math.abs(deltaX) > 40);

    if (event.type === "touchend" && isFarEnough) {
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
