/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// The phone's GifVault in mobile/ uses this file too, so it can't import anything

interface Changeable {
    /** Decides which side wins if a vault was changed on two devices. Missing for what never changed */
    updatedAt?: number;
}

export interface VaultFolder extends Changeable {
    id: string;
    name: string;
    /** null = default accent color */
    color: string | null;
    /** null = lives at the root */
    parentId: string | null;
    createdAt: number;
}

export interface GifMeta extends Changeable {
    /** null/undefined = root */
    folderId?: string | null;
    /** custom display name, searchable */
    title?: string;
    /** custom tags, searchable */
    tags?: string[];
}

export interface Vault {
    folders: VaultFolder[];
    /** By the URL of the gif */
    gifs: Record<string, GifMeta>;
    /** When each folder was deleted, by its id. Other devices would bring them back otherwise */
    deletedFolders?: Record<string, number>;
}

/** The new updatedAt of something that is being changed. Later than the last one, even if another device's clock is ahead */
export const getUpdateTime = ({ updatedAt = 0 }: Changeable = {}) => Math.max(Date.now(), updatedAt + 1);

const isNewer = (a: Changeable, b: Changeable | undefined) => !b || (a.updatedAt ?? 0) > (b.updatedAt ?? 0);

/** Is its parent gone, or is it inside of itself? Neither would be reachable from the root */
function isLost(folders: Map<string, VaultFolder>, { id, parentId }: VaultFolder) {
    if (parentId == null) return false;
    if (!folders.has(parentId)) return true;

    const seen = new Set<string>();
    let current: string | null | undefined = parentId;
    while (current != null && current !== id && !seen.has(current)) {
        seen.add(current);
        current = folders.get(current)?.parentId;
    }
    return current === id;
}

/** Combines two vaults into a new one. The newer version of each folder and gif wins, or that of `other` if neither is newer */
export function mergeVaults(vault: Vault, other: Vault): Required<Vault> {
    const deletedFolders = { ...other.deletedFolders };
    for (const [id, time] of Object.entries(vault.deletedFolders ?? {})) {
        deletedFolders[id] = Math.max(time, deletedFolders[id] ?? 0);
    }

    const folders = new Map(other.folders.map(folder => [folder.id, folder]));
    for (const folder of vault.folders) {
        if (isNewer(folder, folders.get(folder.id))) folders.set(folder.id, folder);
    }
    for (const [id, time] of Object.entries(deletedFolders)) {
        if ((folders.get(id)?.updatedAt ?? 0) <= time) folders.delete(id);
    }
    for (const folder of folders.values()) {
        if (isLost(folders, folder)) folders.set(folder.id, { ...folder, parentId: null });
    }

    const gifs = { ...other.gifs };
    for (const [url, meta] of Object.entries(vault.gifs)) {
        if (isNewer(meta, gifs[url])) gifs[url] = meta;
    }

    return { folders: [...folders.values()], gifs, deletedFolders };
}
