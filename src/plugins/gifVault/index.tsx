/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { beforeCloudUpload } from "@api/SettingsSync/cloudSync";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { copyWithToast } from "@utils/discord";
import { Margins } from "@utils/margins";
import definePlugin from "@utils/types";
import { createRoot } from "@webpack/common";

import { Explorer, ExplorerToolbar } from "./components/Explorer";
import { PopoutHost } from "./components/Popout";
import { settings } from "./settings";
import { cl } from "./utils";
import { FavGif, pickerExplorer, preloadVault, pullVault, setPopoutOpen, togglePopout } from "./vault";

interface PickerInstance {
    state?: { resultType?: string; };
    props: { contentClassName?: string; };
    handleSelectGIF?: (gif: FavGif) => void;
}

let popoutContainer: HTMLDivElement | null = null;
let popoutRoot: ReturnType<typeof createRoot> | null = null;
let pullBeforeUpload: () => Promise<void>;

export default definePlugin({
    name: "GifVault",
    description: "Turns your favorite GIFs into a file explorer: nested folders, drag & drop, search, sorting, names & tags, and a resizable popout window. Fully replaces the Favorites section of the GIF picker.",
    authors: [{ name: "ryan", id: 0n }],
    tags: ["Media", "Organisation", "Customisation"],

    settings,

    settingsAboutComponent: () => (
        <>
            <Heading className={Margins.bottom8}>How to use</Heading>
            <Paragraph>
                Open the GIF picker → Favorites. Click folders to open them, drag GIFs onto folders
                (or breadcrumbs) to organize, and drag folders into folders to nest them. Hovering a
                folder while dragging opens it, like a real file explorer. Backspace goes up one level.
            </Paragraph>
            <Paragraph>
                Right-click GIFs, folders or the background for actions: rename, tags, colors,
                move-to, delete, unfavorite. Drag a GIF into the chat box to insert its link.
                The ↗ toolbar button opens a resizable, movable popout window that works anywhere
                — even with the picker closed.
            </Paragraph>
            <Heading className={Margins.top16}>GifVault on your phone</Heading>
            <Paragraph className={Margins.bottom8}>
                Your folders, names and tags sync with your phone if you turn on Settings Sync in Vencord's Cloud settings,
                and sync in GifVault's settings on your phone. To take them with you without the cloud, copy your vault,
                send it to yourself, and press Paste vault on your phone after copying that message, or the link to its file.
            </Paragraph>
            <Button
                size="small"
                disabled={!settings.store.syncedVaultData}
                onClick={() => copyWithToast(settings.store.syncedVaultData!, "Vault copied!")}
            >
                Copy vault
            </Button>
        </>
    ),

    patches: [
        {
            find: "renderHeaderContent(){",
            replacement: [
                {
                    // Take over the content area of the Favorites view with the GifVault explorer
                    match: /renderContent\(\)\{/,
                    replace: "$&if($self.shouldHijack(this))return $self.renderPickerContent(this);"
                },
                {
                    // Replace the "Favorites" heading with the GifVault toolbar (search/sort/new folder/popout)
                    match: /renderHeaderContent\(\)\{/,
                    replace: "$&if($self.shouldHijack(this))return $self.renderPickerHeader(this);"
                }
            ]
        }
    ],

    shouldHijack(instance: PickerInstance) {
        return settings.store.hijackFavorites && instance?.state?.resultType === "Favorites";
    },

    renderPickerHeader(_instance: PickerInstance) {
        return (
            <ErrorBoundary noop>
                <ExplorerToolbar store={pickerExplorer} variant="picker" />
            </ErrorBoundary>
        );
    },

    renderPickerContent(instance: PickerInstance) {
        return (
            <ErrorBoundary>
                <Explorer
                    store={pickerExplorer}
                    variant="picker"
                    className={cl("picker-root")}
                    onSelectGif={gif => instance.handleSelectGIF?.(gif)}
                />
            </ErrorBoundary>
        );
    },

    toolboxActions: {
        "Toggle GIF Vault window": () => togglePopout()
    },

    start() {
        const loaded = preloadVault();
        pullBeforeUpload = () => loaded.then(pullVault);
        beforeCloudUpload.add(pullBeforeUpload);

        popoutContainer = document.createElement("div");
        popoutContainer.id = "vc-gifvault-popout-root";
        (document.getElementById("app-mount") ?? document.body).appendChild(popoutContainer);
        popoutRoot = createRoot(popoutContainer);
        popoutRoot.render(
            <ErrorBoundary noop>
                <PopoutHost />
            </ErrorBoundary>
        );
    },

    stop() {
        beforeCloudUpload.delete(pullBeforeUpload);
        setPopoutOpen(false);
        popoutRoot?.unmount();
        popoutRoot = null;
        popoutContainer?.remove();
        popoutContainer = null;
    }
});
