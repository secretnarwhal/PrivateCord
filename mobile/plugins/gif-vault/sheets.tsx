/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { onModule } from "../../shared/discord";
import {
    createFolder, deleteFolder, Folder, FolderId, getGifFolder, getGifName, getPath, getSubtree, Gif,
    moveFolder, Sort, SORT_LABELS, updateFolder, updateGif, Vault
} from "./vault";

export interface Settings extends Vault {
    sort: Sort;
}

export interface Store {
    get(): Settings;
    update(changes: Partial<Settings>): void;
}

const SHEET = "PRIVATECORD_GIF_VAULT";
const ALERT = "PRIVATECORD_GIF_VAULT_ALERT";

const FOLDER_COLORS = {
    Default: null,
    Blurple: "#5865f2",
    Sky: "#3b82f6",
    Teal: "#14b8a6",
    Green: "#23a559",
    Yellow: "#f0b232",
    Orange: "#f97316",
    Red: "#f23f43",
    Pink: "#eb459e",
    Purple: "#a855f7"
};

interface Field {
    label: string;
    value: string;
}

function openSheet(title: string, children: React.ReactNode) {
    const { ActionSheet, BottomSheetTitleHeader } = valenced.discord.design.Design;
    const Sheet = () => (
        <ActionSheet>
            <BottomSheetTitleHeader title={title} />
            {children}
        </ActionSheet>
    );
    valenced.discord.actions.ActionSheetActionCreators.openLazy(Promise.resolve({ default: Sheet }), SHEET, {});
}

const closeSheets = () => valenced.discord.actions.ActionSheetActionCreators.hideAllActionSheets();

function openAlert(title: string, content: React.ReactNode, confirmText: string, isDestructive: boolean, onConfirm: () => void) {
    const { AlertActionButton, AlertModal } = valenced.discord.design.Design;
    closeSheets();
    // The picker covers alerts, because it takes the place of the keyboard
    onModule("utils/native/KeyboardManagerUtils.tsx", ({ dismissGlobalKeyboard }) => dismissGlobalKeyboard());
    valenced.discord.actions.AlertActionCreators.openAlert(ALERT, (
        <AlertModal
            title={title}
            extraContent={content}
            actions={
                <>
                    <AlertActionButton
                        text={confirmText}
                        variant={isDestructive ? "destructive" : "primary"}
                        onPress={onConfirm}
                    />
                    <AlertActionButton text="Cancel" variant="secondary" />
                </>
            }
        />
    ));
}

function openForm(title: string, fields: Field[], onSave: (values: string[]) => void) {
    const { Stack, TextInput } = valenced.discord.design.Design;
    const values = fields.map(({ value }) => value);
    openAlert(title, (
        <Stack>
            {fields.map(({ label, value }, i) => (
                <TextInput
                    key={label}
                    label={label}
                    defaultValue={value}
                    autoFocus={i === 0}
                    onChange={(changed: string) => { values[i] = changed; }}
                />
            ))}
        </Stack>
    ), "Save", false, () => onSave(values.map(value => value.trim())));
}

export function openNewFolder(store: Store, parentId: FolderId, onCreate?: (folder: Folder) => void) {
    openForm("New folder", [{ label: "Name", value: "" }], ([name]) => {
        const { created, ...vault } = createFolder(store.get(), name || "New folder", parentId);
        store.update(vault);
        onCreate?.(created);
    });
}

function openMove(store: Store, title: string, current: FolderId, excluded: FolderId[], onMove: (id: FolderId) => void) {
    const { TableRow, TableRowGroup } = valenced.discord.design.Design;
    const { TableRowAssetIcon } = valenced.components;
    const vault = store.get();
    const targets = getSubtree(vault, null).filter(id => !excluded.includes(id));

    openSheet(title, (
        <TableRowGroup hasIcons>
            {targets.map(id => (
                <TableRow
                    key={id ?? "root"}
                    label={getPath(vault, id)}
                    icon={<TableRowAssetIcon name={id ? "FolderIcon" : "StarIcon"} />}
                    trailing={id === current ? <TableRowAssetIcon name="CheckmarkLargeIcon" /> : undefined}
                    onPress={() => {
                        closeSheets();
                        if (id !== current) onMove(id);
                    }}
                />
            ))}
            <TableRow
                label="New folder"
                icon={<TableRowAssetIcon name="FolderPlusIcon" />}
                onPress={() => openNewFolder(store, null, ({ id }) => onMove(id))}
            />
        </TableRowGroup>
    ));
}

/** The rows that get added to Discord's own sheet for a GIF */
export function GifRows({ store, gif }: { store: Store; gif: Gif; }) {
    const { TableRow, TableRowGroup } = valenced.discord.design.Design;
    const { TableRowAssetIcon } = valenced.components;
    const vault = store.get();
    const { title = "", tags = [] } = vault.gifs[gif.url] ?? {};
    const folderId = getGifFolder(vault, gif.url);

    return (
        <TableRowGroup hasIcons>
            <TableRow
                label="Move to folder"
                subLabel={getPath(vault, folderId)}
                icon={<TableRowAssetIcon name="FolderIcon" />}
                arrow
                onPress={() => openMove(store, "Move GIF", folderId, [], id =>
                    store.update(updateGif(store.get(), gif.url, { folderId: id }))
                )}
            />
            <TableRow
                label="Edit name and tags"
                subLabel={[getGifName(vault, gif), ...tags.map(tag => `#${tag}`)].join("  ")}
                icon={<TableRowAssetIcon name="PencilIcon" />}
                arrow
                onPress={() => openForm("Edit GIF", [
                    { label: "Name", value: title },
                    { label: "Tags, separated by spaces", value: tags.join(" ") }
                ], ([name, newTags]) => store.update(updateGif(store.get(), gif.url, {
                    title: name,
                    tags: newTags.split(/[\s,#]+/).filter(Boolean)
                })))}
            />
        </TableRowGroup>
    );
}

export function openFolderMenu(store: Store, folder: Folder) {
    const { TableRow, TableRowGroup } = valenced.discord.design.Design;
    const { TableRowAssetIcon } = valenced.components;

    openSheet(folder.name, (
        <TableRowGroup hasIcons>
            <TableRow
                label="Rename"
                icon={<TableRowAssetIcon name="PencilIcon" />}
                onPress={() => openForm("Rename folder", [{ label: "Name", value: folder.name }], ([name]) => {
                    if (name) store.update(updateFolder(store.get(), folder.id, { name }));
                })}
            />
            <TableRow
                label="Color"
                icon={<TableRowAssetIcon name="PaintPaletteIcon" />}
                arrow
                onPress={() => openColors(store, folder)}
            />
            <TableRow
                label="Move to folder"
                icon={<TableRowAssetIcon name="FolderIcon" />}
                arrow
                onPress={() => openMove(store, "Move folder", folder.parentId, getSubtree(store.get(), folder.id), id =>
                    store.update(moveFolder(store.get(), folder, id))
                )}
            />
            <TableRow
                label="Delete"
                variant="danger"
                icon={<TableRowAssetIcon name="TrashIcon" variant="danger" />}
                onPress={() => openAlert(
                    `Delete ${folder.name}?`,
                    <DeleteText />,
                    "Delete",
                    true,
                    () => store.update(deleteFolder(store.get(), folder))
                )}
            />
        </TableRowGroup>
    ));
}

function DeleteText() {
    const { Text } = valenced.discord.design.Design;
    return <Text variant="body-md/medium" color="text-default">What is in it moves up a folder. Your favorites stay.</Text>;
}

function openColors(store: Store, folder: Folder) {
    const { TableRow, TableRowGroup } = valenced.discord.design.Design;
    const { Image } = valenced.react.ReactNative;
    const { TableRowAssetIcon } = valenced.components;

    openSheet("Folder color", (
        <TableRowGroup hasIcons>
            {Object.entries(FOLDER_COLORS).map(([label, color]) => (
                <TableRow
                    key={label}
                    label={label}
                    icon={
                        <Image
                            source={valenced.assets.getAssetIdByName("FolderIcon")}
                            style={{ width: 24, height: 24, tintColor: color ?? "#ffffff" }}
                        />
                    }
                    trailing={color === folder.color ? <TableRowAssetIcon name="CheckmarkLargeIcon" /> : undefined}
                    onPress={() => {
                        closeSheets();
                        store.update(updateFolder(store.get(), folder.id, { color }));
                    }}
                />
            ))}
        </TableRowGroup>
    ));
}

export function openSort(store: Store) {
    const { TableRadioGroup, TableRadioRow } = valenced.discord.design.Design;
    openSheet("Sort GIFs", (
        <TableRadioGroup
            defaultValue={store.get().sort}
            onChange={(sort: Sort) => {
                closeSheets();
                store.update({ sort });
            }}
        >
            {Object.entries(SORT_LABELS).map(([value, label]) => <TableRadioRow key={value} value={value} label={label} />)}
        </TableRadioGroup>
    ));
}

