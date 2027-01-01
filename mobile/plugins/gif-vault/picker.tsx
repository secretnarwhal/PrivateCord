/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openFolderMenu, openNewFolder, openSort, Store } from "./sheets";
import { Folder, FolderId, getFolder, getGifFolder, getSubfolders, getSubtree, Gif, matches, matchesGif, sortGifs, Vault } from "./vault";

// Like the category tiles of Discord's picker
const TILE_HEIGHT = 82;
const GUTTER = 8;

const shuffleSeed = Date.now();
/** Stays the same while the picker is closed */
let lastFolderId: FolderId = null;

function FolderTile({ folder, cover, count, columns, onOpen, onLongPress }: {
    folder: Folder;
    cover: Gif | undefined;
    count: number;
    columns: number;
    onOpen(): void;
    onLongPress(): void;
}) {
    const { Text } = valenced.discord.design.Design;
    const { Image, TouchableOpacity, View } = valenced.react.ReactNative;
    const fill = { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 };

    return (
        <View style={{ width: `${100 / columns}%`, height: TILE_HEIGHT + GUTTER, paddingHorizontal: GUTTER / 2, paddingBottom: GUTTER }}>
            <TouchableOpacity
                style={{ flex: 1, borderRadius: 4, overflow: "hidden", backgroundColor: "#4e505880" }}
                accessibilityRole="button"
                accessibilityLabel={`Folder, ${folder.name}, ${count} GIFs`}
                onPress={onOpen}
                onLongPress={onLongPress}
            >
                {cover && <Image style={fill} source={{ uri: cover.src }} />}
                <View style={{ ...fill, backgroundColor: "#000000", opacity: 0.6 }} />
                <View style={{ ...fill, flexDirection: "row", alignItems: "center", justifyContent: "center", padding: GUTTER, gap: 4 }}>
                    <Image
                        style={{ width: 16, height: 16, tintColor: folder.color ?? "#ffffff" }}
                        source={valenced.assets.getAssetIdByName("FolderIcon")}
                    />
                    <Text style={{ flexShrink: 1 }} lineClamp={1} variant="body-sm/semibold" color="text-overlay-light">
                        {folder.name}
                    </Text>
                    <Text variant="body-xs/medium" color="text-overlay-light">{count}</Text>
                </View>
            </TouchableOpacity>
        </View>
    );
}

function HeaderActions({ search, store, folderId }: { search: React.ReactElement<any>; store: Store; folderId: FolderId; }) {
    const { IconButton } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    const { getAssetIdByName } = valenced.assets;

    // Discord's search button, which grows into a translucent field over the other buttons
    const searchParts = (search.type as any)(search.props);
    const isSearching = searchParts.props.children[0].props.pointerEvents === "none";

    return (
        <View style={{ flexDirection: "row" }}>
            {!isSearching && (
                <>
                    <IconButton
                        variant="icon-only"
                        size="md"
                        icon={getAssetIdByName("FolderPlusIcon")}
                        accessibilityLabel="New folder"
                        onPress={() => openNewFolder(store, folderId)}
                    />
                    <IconButton
                        variant="icon-only"
                        size="md"
                        icon={getAssetIdByName("ArrowsUpDownIcon")}
                        accessibilityLabel="Sort"
                        onPress={() => openSort(store)}
                    />
                </>
            )}
            {searchParts}
        </View>
    );
}

function Header({ element, title, onBack, onQueryChange, store, folderId }: {
    element: React.ReactElement<any>;
    title: string;
    onBack(): void;
    onQueryChange(query: string): void;
    store: Store;
    folderId: FolderId;
}) {
    const { cloneElement } = valenced.react.React;

    // Discord's own header, with the folder's name and two more buttons
    const header = (element.type as any).type({ ...element.props, onQueryClear: onBack, onFavoritesQueryChange: onQueryChange });
    const row = header.props.children;
    const [back, search] = row.props.children;
    const [chevron, label] = back.props.children;

    return cloneElement(header, {}, cloneElement(row, {},
        cloneElement(back, { style: [back.props.style, { flexShrink: 1 }], accessibilityLabel: `${title}, Back` },
            chevron,
            cloneElement(label, { lineClamp: 1, style: { flexShrink: 1 } }, title)
        ),
        <HeaderActions search={search} store={store} folderId={folderId} />
    ));
}

function Gifs({ element, gifs, folders }: { element: React.ReactElement<any>; gifs: Gif[]; folders: React.ReactNode; }) {
    const { cloneElement } = valenced.react.React;
    const list = (element.type as any)({ ...element.props, resultItems: gifs });
    return cloneElement(list, { ListHeaderComponent: folders });
}

/** Takes the place of the header and the list of Discord's picker while it shows the favorites */
export function VaultPicker({ header, list, vault, store }: {
    header: React.ReactElement<any>;
    list: React.ReactElement<any>;
    vault: Vault;
    store: Store;
}) {
    const { useState } = valenced.react.React;
    const { Text } = valenced.discord.design.Design;
    const { View } = valenced.react.ReactNative;
    const [openedId, setOpenedId] = useState(lastFolderId);
    const [query, setQuery] = useState("");

    const folder = getFolder(vault, openedId);
    const folderId = folder?.id ?? null;
    const open = (id: FolderId) => {
        lastFolderId = id;
        setOpenedId(id);
        setQuery("");
    };

    const gifsByFolder = new Map<FolderId, Gif[]>();
    list.props.resultItems.forEach((gif: Gif) => {
        const id = getGifFolder(vault, gif.url);
        if (!gifsByFolder.has(id)) gifsByFolder.set(id, []);
        gifsByFolder.get(id)!.push(gif);
    });
    const getGifs = (ids: FolderId[]) => ids.flatMap(id => gifsByFolder.get(id) ?? []);

    const search = query.trim();
    const subtree = getSubtree(vault, folderId);
    const folders = search
        ? subtree.slice(1).map(id => getFolder(vault, id)!).filter(({ name }) => matches(name, search))
        : getSubfolders(vault, folderId);
    const gifs = search
        ? getGifs(subtree).filter(gif => matchesGif(vault, gif, search))
        : getGifs([folderId]);

    return (
        <>
            <Header
                key={`header-${folderId}`}
                element={header}
                title={folder?.name ?? "Favorites"}
                onBack={folder ? () => open(folder.parentId) : header.props.onQueryClear}
                onQueryChange={setQuery}
                store={store}
                folderId={folderId}
            />
            <Gifs
                key={`gifs-${folderId}`}
                element={list}
                gifs={sortGifs(vault, gifs, store.get().sort, shuffleSeed)}
                folders={
                    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                        {folders.map(child => {
                            const content = getGifs(getSubtree(vault, child.id));
                            return (
                                <FolderTile
                                    key={child.id}
                                    folder={child}
                                    cover={content[0]}
                                    count={content.length}
                                    columns={list.props.columns}
                                    onOpen={() => open(child.id)}
                                    onLongPress={() => openFolderMenu(store, child)}
                                />
                            );
                        })}
                        {!folders.length && !gifs.length && (
                            <Text style={{ flex: 1, padding: 16, textAlign: "center" }} variant="body-sm/medium" color="text-muted">
                                {search ? "Nothing found" : "This folder is empty. Hold a GIF to move it here"}
                            </Text>
                        )}
                    </View>
                }
            />
        </>
    );
}
