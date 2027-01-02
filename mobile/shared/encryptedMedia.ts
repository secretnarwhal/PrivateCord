/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Attachment, Message, onModule, showChanges, showToast } from "./discord";
import { shared } from "./encryptionPlugins";

interface Options<Key> {
    cleanup(...callbacks: (() => void)[]): void;
    callNative(name: string, ...args: unknown[]): Promise<any>;
    isEverySiteAllowed(): boolean;
    /**
     * Resolves with null if another plugin has to do it, and with nothing if it can't be opened now.
     * This is called again when something changes, so what doesn't change has to be kept with once
     */
    open(message: Message, file: { id: string; getUrl(): Promise<string>; }, once: Once): Promise<DecryptedFile | null | undefined>;
    /** Before the decrypted file is shown */
    onDecrypted?(message: Message): void;
    encrypt(uri: string, meta: string, key: Key): Promise<{ uri: string; filename: string; file: DecryptedFile; }>;
}

/** Only does it once for each key, but failed ones can be tried again after a while */
export type Once = (key: string, load: () => Promise<any>) => Promise<any>;

/** A decrypted file, with the names of Discord's API */
export interface DecryptedFile {
    url: string;
    filename: string;
    flags: number;
    waveform?: string;
}

const EXTENSION = ".vcenc";
const MIME_TYPE = "application/octet-stream";
const IS_VOICE_MESSAGE = 1 << 13;
const SUPPRESS_EMBEDS = 1 << 2;

const MAX_LINKS = 5;
/** Links in <> have no preview, like in other messages */
const LINK = /(<?)(https:\/\/[^\s<>|]+)/g;
/** Bigger files are only downloaded once they are tapped */
const MAX_AUTOMATIC_BYTES = 25 * 1024 * 1024;
const FAILED_DELAY = 10_000;
const MAX_PREVIEW_RETRIES = 4;
/** Links to files on Discord stop working after a day, unless Discord signs them again */
const DISCORD_FILE = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/(?:ephemeral-)?attachments\//;

const getSealedFiles = ({ attachments }: Message) =>
    attachments.filter(({ filename, url }) => filename.endsWith(EXTENSION) && url.startsWith("https:"));

const getLinks = (text: string) => {
    const links = Array.from(text.matchAll(LINK)).filter(([, bracket]) => !bracket).map(([, , url]) => url.replace(/[.,!?)\]}'"]+$/, ""));
    return Array.from(new Set(links)).slice(0, MAX_LINKS);
};

export const hasSealedFiles = (message: Message) => getSealedFiles(message).length > 0;

/** Without the parts of a link that change */
const getPath = (url: string) => url.split(/[?#]/)[0];

/** Shows the files and previews that Discord can't, because it can't read encrypted messages */
export function startMedia<Key>({ cleanup, callNative, isEverySiteAllowed, open, onDecrypted, encrypt }: Options<Key>) {
    const loaded = new Map<string, Promise<any>>();
    /** Files that were sent from here, by the name that Discord knows */
    const sentFiles = new Map<string, DecryptedFile>();
    /** Messages with files that aren't decrypted yet */
    const sealed = new Map<string, Message>();
    const names = new Map<string, string>();
    let refreshUrl = (url: string): Promise<string> => Promise.resolve(url);

    const once: Once = (key, load) => {
        let result = loaded.get(key);
        if (!result) {
            result = load().catch(() => { setTimeout(() => loaded.delete(key), FAILED_DELAY); });
            loaded.set(key, result);
        }
        return result;
    };

    const loadFile = (message: Message, { id, filename, url }: Attachment): Promise<DecryptedFile | null | undefined> => {
        // Others can use the same name
        const isOwn = message.author.id === valenced.discord.flux.Stores.UserStore.getCurrentUser()?.id;
        const sent = isOwn ? sentFiles.get(`${message.channel_id} ${filename}`) : undefined;
        return sent ? Promise.resolve(sent) : open(message, { id, getUrl: () => refreshUrl(url) }, once);
    };

    /** Resolves to whether all of them could be decrypted, or null if another plugin has to do it */
    const showFiles = (message: Message, isRequested = false) => {
        const { id, channel_id } = message;
        const files = getSealedFiles(message);
        if (!files.length) return Promise.resolve(true);
        sealed.set(id, message);

        const wanted = files.filter(({ size }) => isRequested || size <= MAX_AUTOMATIC_BYTES);
        return Promise.all(wanted.map(attachment => loadFile(message, attachment).then(file => {
            if (!file) return file === null ? null : false;
            names.set(file.url, file.filename);
            onDecrypted?.(message);

            const current: Message | undefined = valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id);
            if (!current || !getSealedFiles(current).some(it => it.id === attachment.id)) return true;
            const attachments = current.attachments.map(it =>
                it.id === attachment.id ? { ...it, ...file, flags: (it.flags ?? 0) | file.flags } : it
            );
            showChanges(channel_id, id, { attachments, flags: file.waveform ? current.flags | IS_VOICE_MESSAGE : current.flags });
            return true;
        }))).then(results => {
            const isDone = results.every(Boolean);
            if (isDone && wanted.length === files.length) sealed.delete(id);
            return isDone || (results.includes(false) ? false : null);
        });
    };

    /** Messages with previews that are tried again later, because a message on the screen isn't drawn again by itself */
    const previewRetries = new Map<string, ReturnType<typeof setTimeout>>();
    cleanup(() => previewRetries.forEach(clearTimeout));

    const showPreviews = ({ id, channel_id, content, embeds, flags }: Message, retries = 0) => {
        const links = embeds.length || flags & SUPPRESS_EMBEDS ? [] : getLinks(content);
        if (!links.length) return;

        const isAllowed = isEverySiteAllowed();
        const loadPreview = (link: string) =>
            (DISCORD_FILE.test(link) ? refreshUrl(link) : Promise.resolve(link)).then(url => callNative("load-preview", url, isAllowed));
        Promise.all(links.map(link => once(JSON.stringify([link, isAllowed]), () => loadPreview(link)))).then(results => {
            const previews = results.filter(Boolean);
            const current: Message | undefined = valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id);
            if (current?.content !== content || current.embeds.length) return;
            // null is a link without a preview, undefined is one that failed
            if (!previews.length && results.includes(undefined) && retries < MAX_PREVIEW_RETRIES) {
                clearTimeout(previewRetries.get(id));
                previewRetries.set(id, setTimeout(() => {
                    previewRetries.delete(id);
                    const latest = valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id);
                    if (latest?.content === content) showPreviews(latest, retries + 1);
                }, FAILED_DELAY + 1000));
                return;
            }
            if (previews.length) showChanges(channel_id, id, { embeds: previews });
        });
    };

    // This is a new upload, because the old one has details of the file that Discord would send along
    const encryptUpload = (upload: any, key: Key) => {
        if (shared.encryptedUploads.has(upload)) return Promise.resolve(upload);

        return Promise.resolve(upload.reactNativeFilePrepped || upload.reactNativeCompressAndExtractData()).then(() => {
            const { item, filename, durationSecs, waveform } = upload;
            const mimeType = item.mimeType ?? upload.mimeType ?? MIME_TYPE;
            return encrypt(item.uri, JSON.stringify({ filename, mimeType, durationSecs, waveform }), key);
        }).then(({ uri, filename, file }) => {
            const item = { uri, originalUri: uri, filename, mimeType: MIME_TYPE, platform: upload.item.platform };
            const encrypted = new upload.constructor(item, upload.channelId);
            encrypted.spoiler = upload.spoiler;
            shared.encryptedUploads.add(encrypted);
            sentFiles.set(`${upload.channelId} ${filename}`, file);
            return encrypted;
        });
    };

    const saveFile = (url: string) => {
        const path = getPath(url);
        return callNative("save-file", path, names.get(path) ?? path.split("/").pop())
            .then(() => showToast("Saved to your downloads"), () => showToast("The file couldn't be saved"));
    };

    const openFile = (message: Message, openElsewhere: () => void) => {
        showToast("Decrypting…");
        showFiles(message, true).then(isDone => {
            if (isDone === null) openElsewhere();
            else if (!isDone) showToast("The file couldn't be loaded, or has a different key");
        });
    };

    cleanup(
        onModule("modules/messages/AttachmentUrlUtils.tsx", ({ maybeRefreshAttachmentUrl }) => {
            refreshUrl = url => Promise.resolve(maybeRefreshAttachmentUrl(url));
        }),
        // Discord only opens and downloads files from the internet
        onModule("components_native/chat/contentHandlers.tsx", ({ contentHandlers }) => {
            ["onTapAttachmentLink", "onTapAttachmentTextPreview"].forEach(name => {
                cleanup(valenced.patcher.instead(contentHandlers, name, (args, original) => {
                    const url: string = args[0].nativeEvent.data.attachmentUrl ?? "";
                    if (names.has(getPath(url))) return saveFile(url);

                    const message = Array.from(sealed.values()).find(it => getSealedFiles(it).some(file => getPath(file.url) === getPath(url)));
                    return message ? openFile(message, () => original(...args)) : original(...args);
                }));
            });
        }),
        onModule("modules/media_viewer/native/MediaSourceUtil.tsx", exports => {
            ["downloadMediaAsset", "downloadMediaAssetWithContentType"].forEach(name => {
                cleanup(valenced.patcher.instead(exports, name, (args, original) =>
                    names.has(getPath(args[0] ?? "")) ? saveFile(args[0]) : original(...args)
                ));
            });
        })
    );

    return {
        showFiles,
        showPreviews,
        retry: () => Array.from(sealed.values()).forEach(message => showFiles(message)),
        encryptUploads: (uploads: object[], key: Key): Promise<object[]> => Promise.all(uploads.map(upload => encryptUpload(upload, key))),
        hasDecryptedFiles: ({ attachments }: Message) => attachments.some(({ url }) => names.has(url)),
        isEncryptedUpload: (upload: object) => shared.encryptedUploads.has(upload)
    };
}

/** Discord only accepts voice messages that it can play, so encrypted ones are sent as a normal file */
export const withoutVoiceMessage = (flags: number | undefined) => flags && flags & ~IS_VOICE_MESSAGE;
