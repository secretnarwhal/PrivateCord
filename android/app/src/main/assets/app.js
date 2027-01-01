/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Runs right after the Vencord bundle, in the same scope, before any of Discord's own code
// Patches access this as a global
window.Vencord = Vencord;

(() => {
    const { onceReady, Common, findStoreLazy } = Vencord.Webpack;
    const app = window.__privatecord;

    const sidebar = findStoreLazy("MobileWebSidebarStore");

    app.isPopoutOpen = () => !!document.querySelector('[class*="layer_"] [role="menu"], [class*="clickTrapContainer_"] > [class*="layer_"] [role="dialog"]');

    // Menus and popouts listen for the key by themselves
    app.closePopout = () => (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true })
    );

    app.open = target => onceReady.then(() => {
        if (target.path) {
            Common.NavigationRouter.transitionTo(target.path);
            // Discord does not do this by itself if the page was already open
            if (/^\/channels\/[^/]+\/./.test(target.path)) Common.FluxDispatcher.dispatch({ type: "MOBILE_WEB_SIDEBAR_CLOSE" });
        }
        if (target.profileId) Vencord.Util.openUserProfile(target.profileId);
        if (target.settings) Common.SettingsRouter.openUserSettings();
    });

    function click(selector) {
        const button = document.querySelector(selector);
        button?.click();
        return !!button;
    }

    // Returns whether the press was used up. If not, the app handles it
    app.onBack = () => {
        try {
            if (app.isPopoutOpen()) {
                app.closePopout();
                return true;
            }
            if (app.closeOverlay?.()) return true;
            // Inside of a settings page without anything on top of it. Go back to the list first
            const topDialog = [...document.querySelectorAll('[class*="layerContainer_"] [role="dialog"]')].at(-1);
            const isSettings = !topDialog || topDialog.querySelector('[class*="contentHeader_"]');
            if (isSettings && click('[class*="mobile_"]:not([class*="mobileNavigationOpen_"]) > [class*="contentHeader_"] [class*="contentHeaderLeft_"] button')) return true;
            // Everything that covers the page also closes with the key, like popouts
            if (document.querySelector('[class*="layerContainer_"] [role="dialog"], [class*="layers_"] > [class*="layer_"] ~ [class*="layer_"]')) {
                app.closePopout();
                return true;
            }
            if (app.bubble || sidebar.getIsOpen() || !location.pathname.startsWith("/channels/")) return false;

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
