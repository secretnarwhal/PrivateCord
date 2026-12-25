/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule, showToast } from "../../shared/discord";
import { connect, openConnect, sync } from "./cloud";
import { VaultPicker } from "./picker";
import { GifRows, Settings, Store } from "./sheets";
import { pasteVault } from "./vault";

const defaultSettings: Settings = { folders: [], gifs: {}, sort: "recent" };

// A long copied vault becomes a file when it is sent to the phone in a message
const FILE_URL = /^https:\/\/cdn\.discordapp\.com\/attachments\/\S+$/;

let syncTimer: ReturnType<typeof setTimeout>;

/** Doesn't show errors. What couldn't be uploaded stays on the phone until the next sync */
const syncQuietly = (store: Store) => store.get() && sync(store).catch(() => { });

function createStore(jsonStorage: PluginApi<Settings>["jsonStorage"]): Store {
    const store: Store = {
        get: () => jsonStorage.cache!,
        set: changes => jsonStorage.set({ ...jsonStorage.cache!, ...changes }, true),
        update(changes) {
            const { cloud } = store.get();
            store.set({ ...changes, cloud: cloud && { ...cloud, version: undefined } });
            // Waits for the other changes that are made at the same time
            clearTimeout(syncTimer);
            syncTimer = setTimeout(() => sync(store).catch(error => showToast(`Couldn't sync your GIF folders: ${error.message}`)));
        }
    };
    return store;
}

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        const store = createStore(jsonStorage);

        const Picker = ({ original }: { original: React.ReactElement<any>; }) => {
            const vault = jsonStorage.use();
            valenced.react.React.useEffect(() => { syncQuietly(store); }, []);
            const [header, list] = original.props.children;
            // Without favorites this isn't a list
            if (!vault || !list.props.resultItems) return original.props.children;
            return <VaultPicker header={header} list={list} vault={vault} store={store} />;
        };

        cleanup(
            () => clearTimeout(syncTimer),
            // Also after the phone was offline. UserStore handles this event later
            valenced.discord.flux.onFluxEventDispatched("CONNECTION_OPEN", payload => {
                setTimeout(() => syncQuietly(store));
                return payload;
            }),
            onModule("modules/gif_picker/native/GIFPicker.tsx", ({ default: GIFPicker }) => {
                cleanup(valenced.patcher.instead(GIFPicker, "type", (args, original) => {
                    const picker = original(...args);
                    const isFavorites = picker.props.children[0].props.categoryType === "Favorites";
                    return isFavorites ? valenced.react.React.cloneElement(picker, {}, <Picker original={picker} />) : picker;
                }));
            }),
            onModule("modules/gif_picker/native/GIFPickerItemActionSheet.tsx", exports => {
                cleanup(valenced.patcher.instead(exports, "default", (args, original) => {
                    const sheet = original(...args);
                    const { item } = args[0];
                    if (item.order == null || !jsonStorage.cache) return sheet;
                    return valenced.react.React.cloneElement(sheet, {}, sheet.props.children, <GifRows store={store} gif={item} />);
                }));
            })
        );
    },

    SettingsComponent({ api: { jsonStorage } }) {
        const { Page } = valenced.components;
        const { Button, TableRow, TableRowGroup, TableSwitchRow } = valenced.discord.design.Design;
        const { Clipboard } = valenced.externals.ReactNativeClipboard;
        const { folders, gifs, deletedFolders, cloud } = jsonStorage.use() ?? defaultSettings;
        const store = createStore(jsonStorage);

        const syncNow = () => sync(store)
            .then(() => showToast(`Synced, your vault has ${store.get().folders.length} folders`))
            .catch(error => showToast(error.message));

        const toggleSync = (isOn: boolean) => {
            if (!isOn) return store.set({ cloud: undefined });
            openConnect(() => connect()
                .then(cloud => {
                    store.set({ cloud });
                    return syncNow();
                })
                .catch(error => showToast(`Couldn't connect to the cloud: ${error.message}`))
            );
        };

        const copy = () => {
            Clipboard.setString(JSON.stringify({ version: 1, folders, gifs, deletedFolders }));
            showToast("Copied your vault");
        };

        const paste = () => Clipboard.getString()
            .then(text => FILE_URL.test(text.trim()) ? fetch(text.trim()).then(response => response.text()) : text)
            .then(json => {
                const vault = pasteVault(store.get(), json);
                store.update(vault);
                showToast(`Your vault has ${vault.folders.length} folders now`);
            })
            .catch(() => showToast("Copy a vault first, or the link to the file with it"));

        return (
            <Page>
                <TableRowGroup>
                    <TableRow
                        label={`${folders.length} folders`}
                        subLabel="Open Favorites in the GIF picker to see them. Hold a GIF or a folder for more"
                    />
                    <TableSwitchRow
                        label="Sync with Vencord's cloud"
                        subLabel="Keeps your folders, names and tags the same as on desktop, where Settings Sync has to be on"
                        value={!!cloud}
                        onValueChange={toggleSync}
                    />
                </TableRowGroup>
                {cloud && <Button text="Sync now" onPress={syncNow} />}
                <Button text="Paste vault" variant={cloud ? "secondary" : "primary"} onPress={paste} />
                <Button text="Copy vault" variant="secondary" onPress={copy} />
            </Page>
        );
    }
});
