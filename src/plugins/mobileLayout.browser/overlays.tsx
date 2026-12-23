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
    // The dialog that it's a part of
    host: Element | null;
    isClosing: boolean;
}

const ANIMATION_MS = 200;

let overlays: Overlay[] = [];
let nextId = 0;
let update = () => {};

function open(content: ReactNode, isSheet: boolean, host: Element | null = null) {
    (document.activeElement as HTMLElement | null)?.blur();
    overlays = [...overlays, { id: nextId++, content, isSheet, host, isClosing: false }];
    update();
}

// Those of a dialog disappear together with it
const isOpen = ({ isClosing, host }: Overlay) => !isClosing && (!host || host.isConnected);

export const openScreen = (content: ReactNode, host?: Element | null) =>
    open(content, false, host);
export const openSheet = (content: ReactNode) => open(content, true);

// Returns whether there was anything to close
export function closeOverlay() {
    const top = overlays.findLast(isOpen);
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
    const top = overlays.findLast(isOpen);
    const view = [...document.querySelectorAll('[class*="standardSidebarView_"]')].at(-1);
    const dialog = [
        ...document.querySelectorAll('[class*="layerContainer_"] [role="dialog"]'),
    ].findLast(dialog => !dialog.closest(".vc-mobile-screen"));
    // The dialog to add a server has steps
    const step = document.querySelector<HTMLElement>(
        '[class*="slideWrapper_"] > [class*="footer_"] button[class*="textButton_"]',
    );
    if (step && !top?.isSheet) {
        step.click();
        return true;
    }
    if (dialog && !(top?.isSheet || (top?.host && dialog.contains(top.host)))) return false;
    // The settings of a channel open above the ones of its server
    const isBelow =
        view && top?.host && view.compareDocumentPosition(top.host) & Node.DOCUMENT_POSITION_PRECEDING;
    if (top && !isBelow) return closeOverlay();

    const button = [...(view?.querySelectorAll<HTMLElement>(".vc-mobile-view-header > .vc-mobile-back") ?? [])]
        .find(button => button.checkVisibility());
    button?.click();
    return !!button;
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

    return overlays
        .filter(({ host }) => !host || host.isConnected)
        .map(({ id, content, isSheet, host, isClosing }) =>
            ReactDOM.createPortal(
                <div
                    className={isSheet ? "vc-mobile-sheet-overlay" : "vc-mobile-screen-overlay"}
                    data-closing={isClosing || undefined}
                    onClick={e => e.stopPropagation()}
                >
                    <ErrorBoundary noop>{content}</ErrorBoundary>
                </div>,
                host ?? document.body,
                String(id),
            ),
        );
}
