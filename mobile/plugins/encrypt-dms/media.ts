/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { toBase64 } from "../../../src/plugins/encryptDMs/protocol/bytes";
import { startFile } from "../../../src/plugins/encryptDMs/protocol/messages";
import { getLabel, PASSWORD_ONLY } from "../../../src/plugins/encryptDMs/protocol/texts";
import { Attachment, Message, onModule, showChanges, showToast } from "../../shared/discord";
import { callNative } from "./native";
import { isSecureChat, isWrongTime, openChatFile, toNativeKey } from "./secureChats";

interface Options {
    cleanup(...callbacks: (() => void)[]): void;
    getReceiveKeys(channelId: string): string[];
    isEverySiteAllowed(): boolean;
}

/** A password, or the key of a secure chat */
export type FileKey = string | ReturnType<typeof startFile>;

/** A decrypted file, with the names of Discord's API */
interface DecryptedFile {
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
const FAILED_DELAY = 30_000;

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
export function startMedia({ cleanup, getReceiveKeys, isEverySiteAllowed }: Options) {
    const loaded = new Map<string, Promise<any>>();
    /** Files that were sent from here, by the name that Discord knows */
    const sentFiles = new Map<string, DecryptedFile>();
    /** Messages with files that aren't decrypted yet */
    const sealed = new Map<string, Message>();
    const names = new Map<string, string>();
    /** What is shown next to messages with files of secure chats */
    const labels = new Map<string, string>();
    /** Whether each was encrypted with the key of a secure chat */
    const encryptedUploads = new WeakMap<object, boolean>();
    let refreshUrl = (url: string): Promise<string> => Promise.resolve(url);

    /** Only does it once for each key, but failed ones can be tried again after a while */
    const once = (key: string, load: () => Promise<any>) => {
        let result = loaded.get(key);
        if (!result) {
            result = load().catch(() => { setTimeout(() => loaded.delete(key), FAILED_DELAY); });
            loaded.set(key, result);
        }
        return result;
    };

    const loadFile = (message: Message, { id, filename, url }: Attachment): Promise<DecryptedFile | undefined> => {
        // Others can use the same name
        const isOwn = message.author.id === valenced.discord.flux.Stores.UserStore.getCurrentUser()?.id;
        const sent = isOwn ? sentFiles.get(`${message.channel_id} ${filename}`) : undefined;
        const keys = getReceiveKeys(message.channel_id);
        if (sent || !keys.length && !isSecureChat(message.channel_id)) return Promise.resolve(sent);

        return once(JSON.stringify([id, keys]), () => refreshUrl(url).then(freshUrl => callNative("decrypt-file", freshUrl, keys))).then(file => {
            if (!file?.head) {
                if (file && isSecureChat(message.channel_id)) labels.set(message.id, PASSWORD_ONLY);
                return file;
            }
            // Only the head says which key it needs
            const key = openChatFile(message, file.head);
            if (!key || key === "missing") return;
            return once(file.sealedName, () => callNative("decrypt-chat-file", file.sealedName, ...toNativeKey(key))).then(opened => {
                if (opened) labels.set(message.id, getLabel({ ...key, time: opened.time, isWrongTime: isWrongTime(message, opened.time) }));
                return opened?.file;
            });
        });
    };

    /** Resolves to whether all of them could be decrypted */
    const showFiles = (message: Message, isRequested = false) => {
        const { id, channel_id } = message;
        const files = getSealedFiles(message);
        if (!files.length) return Promise.resolve(true);
        sealed.set(id, message);

        const wanted = files.filter(({ size }) => isRequested || size <= MAX_AUTOMATIC_BYTES);
        return Promise.all(wanted.map(attachment => loadFile(message, attachment).then(file => {
            if (!file) return false;
            names.set(file.url, file.filename);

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
            return isDone;
        });
    };

    const showPreviews = ({ id, channel_id, content, embeds, flags }: Message) => {
        const links = embeds.length || flags & SUPPRESS_EMBEDS ? [] : getLinks(content);
        if (!links.length) return;

        const isAllowed = isEverySiteAllowed();
        Promise.all(links.map(link => once(JSON.stringify([link, isAllowed]), () => callNative("load-preview", link, isAllowed)))).then(results => {
            const previews = results.filter(Boolean);
            const current: Message | undefined = valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id);
            if (previews.length && current?.content === content && !current.embeds.length) showChanges(channel_id, id, { embeds: previews });
        });
    };

    // This is a new upload, because the old one has details of the file that Discord would send along
    const encryptUpload = (upload: any, key: FileKey) => {
        const isSecure = typeof key !== "string";
        const wasSecure = encryptedUploads.get(upload);
        if (isSecure && wasSecure === false) return Promise.reject(new Error("This file was encrypted with a password"));
        if (wasSecure !== undefined) return Promise.resolve(upload);

        return Promise.resolve(upload.reactNativeFilePrepped || upload.reactNativeCompressAndExtractData()).then(() => {
            const { item, filename, durationSecs, waveform } = upload;
            const mimeType = item.mimeType ?? upload.mimeType ?? MIME_TYPE;
            const meta = JSON.stringify({ filename, mimeType, durationSecs, waveform });
            if (typeof key === "string") return callNative("encrypt-file", item.uri, meta, key);
            const [secret, aad] = toNativeKey(key);
            return callNative("encrypt-chat-file", item.uri, meta, secret, toBase64(key.head), aad);
        }).then(({ uri, filename, file }) => {
            const item = { uri, originalUri: uri, filename, mimeType: MIME_TYPE, platform: upload.item.platform };
            const encrypted = new upload.constructor(item, upload.channelId);
            encrypted.spoiler = upload.spoiler;
            encryptedUploads.set(encrypted, isSecure);
            sentFiles.set(`${upload.channelId} ${filename}`, file);
            return encrypted;
        });
    };

    const saveFile = (url: string) => {
        const path = getPath(url);
        return callNative("save-file", path, names.get(path) ?? path.split("/").pop())
            .then(() => showToast("Saved to your downloads"), () => showToast("The file couldn't be saved"));
    };

    const openFile = (message: Message) => {
        showToast("Decrypting…");
        showFiles(message, true).then(isDone => isDone || showToast("The file couldn't be loaded, or has a different key"));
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
                    return message ? openFile(message) : original(...args);
                }));
            });
        }),
        onModule("modules/media_viewer/native/MediaSourceUtil.tsx", exports => {
            ["downloadMediaAsset", "downloadMediaAssetWithContentType"].forEach(name => {
                cleanup(valenced.patcher.instead(exports, name, (args, original) =>
                    args[0]?.startsWith("file:") ? saveFile(args[0]) : original(...args)
                ));
            });
        })
    );

    return {
        showFiles,
        showPreviews,
        retry: () => Array.from(sealed.values()).forEach(message => showFiles(message)),
        encryptUploads: (uploads: object[], key: FileKey): Promise<object[]> => Promise.all(uploads.map(upload => encryptUpload(upload, key))),
        hasDecryptedFiles: ({ attachments }: Message) => attachments.some(({ url }) => names.has(url)),
        getLabel: ({ id }: Message) => labels.get(id),
        isEncryptedUpload: (upload: object) => encryptedUploads.has(upload)
    };
}

/** Discord only accepts voice messages that it can play, so encrypted ones are sent as a normal file */
export const withoutVoiceMessage = (flags: number | undefined) => flags && flags & ~IS_VOICE_MESSAGE;
