/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Runs right after the Vencord bundle, in the same scope, before any of Discord's own code
// Patches access this as a global
window.Vencord = Vencord;

(() => {
    const { onceReady, Common, findLazy } = Vencord.Webpack;
    const app = window.__privatecord;

    const escapeHandler = findLazy(m => m.binds?.length === 1 && m.binds[0] === "esc");
    let sidebarOpen = false;

    onceReady.then(() => {
        Common.FluxDispatcher.subscribe("MOBILE_WEB_SIDEBAR_OPEN", () => { sidebarOpen = true; });
        Common.FluxDispatcher.subscribe("MOBILE_WEB_SIDEBAR_CLOSE", () => { sidebarOpen = false; });
    });

    app.openChannel = id => onceReady.then(() => Common.NavigationRouter.transitionTo(`/channels/@me/${id}`));

    // Returns whether the press was used up. If not, the app handles it
    app.onBack = () => {
        try {
            // false means that a modal was closed
            if (escapeHandler.action() === false) return true;
            if (sidebarOpen || app.bubble || !location.pathname.startsWith("/channels/")) return false;

            Common.FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_OPEN" });
            return true;
        } catch {
            return false;
        }
    };

    document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = app.css;
        document.documentElement.append(style);
    }, { once: true });
})();
