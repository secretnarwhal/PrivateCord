/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule, showToast } from "../../shared/discord";
import { VaultPicker } from "./picker";
import { GifRows, Settings, Store } from "./sheets";
import { mergeVaults } from "./vault";

const defaultSettings: Settings = { folders: [], gifs: {}, sort: "recent" };

// A long copied vault becomes a file when it is sent to the phone in a message
const FILE_URL = /^https:\/\/cdn\.discordapp\.com\/attachments\/\S+$/;

export default plugin<Settings>({
    jsonStorage: { load: true, default: defaultSettings },

    start({ cleanup, jsonStorage }) {
        const store: Store = {
            get: () => jsonStorage.cache!,
            update: changes => jsonStorage.set({ ...jsonStorage.cache!, ...changes }, true)
        };

        const Picker = ({ original }: { original: React.ReactElement<any>; }) => {
            const vault = jsonStorage.use();
            const [header, list] = original.props.children;
            // Without favorites this isn't a list
            if (!vault || !list.props.resultItems) return original.props.children;
            return <VaultPicker header={header} list={list} vault={vault} store={store} />;
        };

        cleanup(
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
        const { Button, TableRow, TableRowGroup } = valenced.discord.design.Design;
        const { Clipboard } = valenced.externals.ReactNativeClipboard;
        const { folders, gifs } = jsonStorage.use() ?? defaultSettings;

        const copy = () => {
            Clipboard.setString(JSON.stringify({ version: 1, folders, gifs }));
            showToast("Copied your vault");
        };

        const paste = () => Clipboard.getString()
            .then(text => FILE_URL.test(text.trim()) ? fetch(text.trim()).then(response => response.text()) : text)
            .then(json => {
                const vault = mergeVaults(jsonStorage.cache!, json);
                jsonStorage.set({ ...jsonStorage.cache!, ...vault }, true);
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
                </TableRowGroup>
                <Button text="Paste vault" onPress={paste} />
                <Button text="Copy vault" variant="secondary" onPress={copy} />
            </Page>
        );
    }
});
