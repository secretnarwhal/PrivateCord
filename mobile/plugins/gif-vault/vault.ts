/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Folders and names are saved in the same format as on desktop. These functions return a changed copy instead of changing the vault

export interface Folder {
    id: string;
    name: string;
    color: string | null;
    /** null if it isn't in another folder */
    parentId: string | null;
    createdAt: number;
}

export interface GifMeta {
    folderId?: string | null;
    title?: string;
    tags?: string[];
}

export interface Vault {
    folders: Folder[];
    /** By the URL of the GIF */
    gifs: Record<string, GifMeta>;
}

/** A favorite, as Discord's GIF picker has it */
export interface Gif {
    url: string;
    src: string;
    /** Higher is newer. Only favorites have this */
    order?: number;
}

export type FolderId = string | null;
export type Sort = "recent" | "oldest" | "name-az" | "name-za" | "shuffle";

export const SORT_LABELS: Record<Sort, string> = {
    recent: "Newest first",
    oldest: "Oldest first",
    "name-az": "Name (A–Z)",
    "name-za": "Name (Z–A)",
    shuffle: "Shuffled"
};

const compareNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

export const getFolder = (vault: Vault, id: FolderId) => vault.folders.find(folder => folder.id === id);

export const getSubfolders = (vault: Vault, parentId: FolderId) =>
    vault.folders.filter(folder => folder.parentId === parentId).sort((a, b) => compareNames(a.name, b.name));

/** The folder and everything in it, at any depth */
export const getSubtree = (vault: Vault, id: FolderId): FolderId[] =>
    [id, ...getSubfolders(vault, id).flatMap(folder => getSubtree(vault, folder.id))];

export function getPath(vault: Vault, id: FolderId): string {
    const folder = getFolder(vault, id);
    if (!folder) return "Favorites";
    return folder.parentId ? `${getPath(vault, folder.parentId)} / ${folder.name}` : folder.name;
}

export function getGifFolder(vault: Vault, url: string): FolderId {
    const id = vault.gifs[url]?.folderId ?? null;
    return getFolder(vault, id) ? id : null;
}

function getUniqueName(vault: Vault, name: string, parentId: FolderId) {
    const taken = new Set(getSubfolders(vault, parentId).map(folder => folder.name.toLowerCase()));
    let unique = name;
    for (let i = 2; taken.has(unique.toLowerCase()); i++) unique = `${name} (${i})`;
    return unique;
}

export function createFolder(vault: Vault, name: string, parentId: FolderId): Vault & { created: Folder; } {
    const created: Folder = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        name: getUniqueName(vault, name, parentId),
        color: null,
        parentId,
        createdAt: Date.now()
    };
    return { folders: [...vault.folders, created], gifs: vault.gifs, created };
}

export const updateFolder = (vault: Vault, id: string, changes: Partial<Folder>): Vault => ({
    folders: vault.folders.map(folder => folder.id === id ? { ...folder, ...changes } : folder),
    gifs: vault.gifs
});

export const moveFolder = (vault: Vault, { id, name }: Folder, parentId: FolderId) =>
    updateFolder(vault, id, { parentId, name: getUniqueName(vault, name, parentId) });

/** What was in the folder moves up into its parent */
export const deleteFolder = (vault: Vault, { id, parentId }: Folder): Vault => ({
    folders: vault.folders
        .filter(folder => folder.id !== id)
        .map(folder => folder.parentId === id ? { ...folder, parentId } : folder),
    gifs: Object.fromEntries(Object.entries(vault.gifs).map(([url, meta]) =>
        [url, meta.folderId === id ? { ...meta, folderId: parentId } : meta]
    ))
});

export const updateGif = (vault: Vault, url: string, changes: GifMeta): Vault => ({
    folders: vault.folders,
    gifs: { ...vault.gifs, [url]: { ...vault.gifs[url], ...changes } }
});

/** Adds a copied vault to this one. Throws if it isn't one */
export function mergeVaults(vault: Vault, json: string): Vault {
    const { folders, gifs } = JSON.parse(json);
    if (!Array.isArray(folders) || !folders.every(({ id, name }) => id && name) || typeof gifs !== "object") throw new Error("Not a vault");

    const added = new Set(folders.map(({ id }) => id));
    return {
        folders: [...vault.folders.filter(({ id }) => !added.has(id)), ...folders],
        gifs: { ...vault.gifs, ...gifs }
    };
}

function decode(text: string) {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

/** The name that it was given, or else one made from its URL */
export function getGifName(vault: Vault, { url }: Gif) {
    const title = vault.gifs[url]?.title;
    if (title) return title;
    const slug = decode(url.split(/[?#]/)[0].split("/").filter(Boolean).at(-1) ?? "");
    return slug
        .replace(/\.(gif|mp4|webm|png|jpe?g|webp|mov)$/i, "")
        // tenor.com/view/happy-dance-gif-1234567
        .replace(/-?gif-?\d*$/i, "")
        .replace(/[-_+.]+/g, " ")
        .trim();
}

export function matches(text: string, query: string) {
    const searched = text.toLowerCase();
    return query.toLowerCase().split(/\s+/).every(word => searched.includes(word));
}

export function matchesGif(vault: Vault, gif: Gif, query: string) {
    const { title = "", tags = [] } = vault.gifs[gif.url] ?? {};
    const url = decode(gif.url).replace(/[-_/+.%?=&]+/g, " ");
    return matches([title, ...tags.map(tag => `#${tag}`), url].join(" "), query);
}

function hash(text: string) {
    return Array.from(text).reduce((result, char) => Math.imul(result ^ char.charCodeAt(0), 16777619), 2166136261);
}

export function sortGifs(vault: Vault, gifs: Gif[], sort: Sort, shuffleSeed: number) {
    const compare: Record<Sort, (a: Gif, b: Gif) => number> = {
        recent: (a, b) => b.order! - a.order!,
        oldest: (a, b) => a.order! - b.order!,
        "name-az": (a, b) => compareNames(getGifName(vault, a), getGifName(vault, b)),
        "name-za": (a, b) => compareNames(getGifName(vault, b), getGifName(vault, a)),
        shuffle: (a, b) => hash(a.url + shuffleSeed) - hash(b.url + shuffleSeed)
    };
    return [...gifs].sort(compare[sort]);
}
