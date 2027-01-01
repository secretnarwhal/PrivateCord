/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Both only exist inside the Android app, see /android
declare global {
    interface Window {
        PrivateCordAndroid?: { postMessage(data: string): void };
        __privatecord?: {
            bubble: string | null;
            isPopoutOpen(): boolean;
            closePopout(): void;
            closeOverlay?(): boolean;
        };
    }
}

/** Whether this is running inside the PrivateCord Android app */
export const isAndroidApp = !!window.PrivateCordAndroid;

/** Whether this is one of the chat bubbles of the Android app, which each run their own Discord client */
export const isAndroidBubble = isAndroidApp && !!window.__privatecord?.bubble;

interface FullAppTarget {
    path?: string;
    profileId?: string;
    settings?: boolean;
}

/** Collapse the bubble this is running in and continue in the full app */
export function openInFullApp(target: FullAppTarget) {
    sendToAndroidApp({ type: "expand", target });
}

/** Send a message to the Android app. Does nothing outside of it */
export function sendToAndroidApp(data: { type: string; [key: string]: unknown }) {
    window.PrivateCordAndroid?.postMessage(JSON.stringify(data));
}
