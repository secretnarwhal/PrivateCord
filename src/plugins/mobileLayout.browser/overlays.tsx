/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { useForceUpdater } from "@utils/react";
import { ReactDOM, useEffect } from "@webpack/common";
import { ReactNode } from "react";

// Screens and sheets of our own, which lie on top of each other like in the real app

interface Overlay {
    id: number;
    content: ReactNode;
    isSheet: boolean;
    isClosing: boolean;
}

const ANIMATION_MS = 200;

let overlays: Overlay[] = [];
let nextId = 0;
let update = () => {};

function open(content: ReactNode, isSheet: boolean) {
    (document.activeElement as HTMLElement | null)?.blur();
    overlays = [...overlays, { id: nextId++, content, isSheet, isClosing: false }];
    update();
}

export const openScreen = (content: ReactNode) => open(content, false);
export const openSheet = (content: ReactNode) => open(content, true);

// Returns whether there was anything to close
export function closeOverlay() {
    const top = overlays.findLast(o => !o.isClosing);
    if (!top) return false;

    top.isClosing = true;
    update();
    setTimeout(() => {
        overlays = overlays.filter(o => o !== top);
        update();
    }, ANIMATION_MS);
    return true;
}

// The back button closes what's on top. Sheets are above Discord's own dialogs, screens are below them
export function handleBack() {
    const isCovered = !!document.querySelector('[class*="layerContainer_"] [role="dialog"]');
    if (isCovered && !overlays.at(-1)?.isSheet) return false;
    return closeOverlay();
}

export function closeOverlays() {
    overlays = [];
    update();
}

export function Overlays() {
    const forceUpdate = useForceUpdater();
    useEffect(() => {
        update = forceUpdate;
        return () => {
            update = () => {};
        };
    }, []);

    return ReactDOM.createPortal(
        overlays.map(({ id, content, isSheet, isClosing }) => (
            <div
                key={id}
                className={isSheet ? "vc-mobile-sheet-overlay" : "vc-mobile-screen-overlay"}
                data-closing={isClosing || undefined}
                onClick={e => e.stopPropagation()}
            >
                <ErrorBoundary noop>{content}</ErrorBoundary>
            </div>
        )),
        document.body,
    );
}
