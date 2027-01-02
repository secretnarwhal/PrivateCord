/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Attachment, Message, onModule, redraw, showChanges, showToast, withChanges } from "./discord";
import { shared } from "./encryptionPlugins";

interface Options<Key> {
    cleanup(...callbacks: (() => void)[]): void;
    callNative(name: string, ...args: unknown[]): Promise<any>;
    isEverySiteAllowed(): boolean;
    /** Whether files in this chat can be for this plugin */
    canOpen(message: Message): boolean;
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
    /** Only for pictures and videos */
    width?: number;
    height?: number;
    /** A picture that is shown in the chat instead of the file, not from Discord's API */
    preview?: string;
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
/** Most previews are there before that, and then the label would only flash */
const PREVIEW_LABEL_DELAY = 300;
/** After this the label says that it failed, even if it is still tried again */
const PREVIEW_LABEL_LIMIT = 20_000;
/** A message that is drawn again after this time tries it again */
const PREVIEW_AGAIN_DELAY = 60_000;
const MAX_CHECKS = 3;
const CHECK_DELAY = 400;
/** The image loader doesn't always answer */
const CHECK_TIMEOUT = 5000;

const FAILED = "Couldn't load this file. Tap to try again";
const TOO_BIG = "Encrypted file. Tap to open";
interface PreviewLoad {
    content: string;
    label?: keyof typeof PREVIEW_LABELS;
    canTryAgain?: boolean;
    timers: ReturnType<typeof setTimeout>[];
}

const PREVIEW_LABELS = { loading: "Loading preview…", failed: "Failed loading" };
/** Links to files on Discord stop working after a day, unless Discord signs them again */
const DISCORD_FILE = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/(?:ephemeral-)?attachments\//;

const isSealed = ({ filename, url }: Attachment) => filename.endsWith(EXTENSION) && url.startsWith("https:");

export const getSealedFiles = ({ attachments }: Message) => attachments.filter(isSealed);

const getLinks = (text: string) => {
    const links = Array.from(text.matchAll(LINK)).filter(([, bracket]) => !bracket).map(([, , url]) => url.replace(/[.,!?)\]}'"]+$/, ""));
    return Array.from(new Set(links)).slice(0, MAX_LINKS);
};

export const hasSealedFiles = (message: Message) => getSealedFiles(message).length > 0;

/** Without the parts of a link that change */
const getPath = (url: string) => url.split(/[?#]/)[0];

/** Discord's chat shows a broken image if it can't read a picture. This asks the same image loader before the chat does */
const canShow = (url: string, checks = 1): Promise<boolean> => new Promise<boolean>(resolve => {
    setTimeout(() => resolve(true), CHECK_TIMEOUT);
    valenced.react.ReactNative.Image.getSize(url, () => resolve(true), error => {
        console.warn("[PrivateCord] Discord can't read a picture", error);
        if (checks >= MAX_CHECKS) resolve(false);
        else setTimeout(() => resolve(canShow(url, checks + 1)), CHECK_DELAY);
    });
});

const openAttachment = (attachment: Attachment, file: DecryptedFile) => ({ ...attachment, ...file, flags: (attachment.flags ?? 0) | file.flags });

/** Shows the files and previews that Discord can't, because it can't read encrypted messages */
export function startMedia<Key>({ cleanup, callNative, isEverySiteAllowed, canOpen, open, onDecrypted, encrypt }: Options<Key>) {
    const loaded = new Map<string, Promise<any>>();
    const failedKeys = new Set<string>();
    /** What is known about the files, by the ids of their attachments. Those that aren't in here are still loading */
    const results = new Map<string, DecryptedFile | "failed" | "foreign">();
    /** Files that were tapped */
    const requested = new Set<string>();
    /** Files that were sent from here, by the name that Discord knows */
    const sentFiles = new Map<string, DecryptedFile>();
    /** Messages with files that aren't decrypted yet */
    const sealed = new Map<string, Message>();
    const names = new Map<string, string>();
    const pictures = new Map<string, string>();
    let spinner: DecryptedFile | undefined;
    let refreshUrl = (url: string): Promise<string> => Promise.resolve(url);

    const forget = (key: string) => {
        if (failedKeys.delete(key)) loaded.delete(key);
    };

    const once: Once = (key, load) => {
        let result = loaded.get(key);
        if (!result) {
            result = load().catch(() => {
                failedKeys.add(key);
                setTimeout(() => forget(key), FAILED_DELAY);
            });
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

    const loadSpinner = () => {
        const isLight = valenced.discord.flux.Stores.ThemeStore?.theme === "light";
        return once(`spinner ${isLight}`, () => callNative("load-spinner", isLight).then(file => canShow(file.url).then(isShown => {
            if (isShown) spinner = file;
        })));
    };

    /** Shown as a file that can be saved if Discord can't draw it */
    const checkPicture = (file: DecryptedFile): Promise<DecryptedFile> => {
        const picture = file.preview ?? file.url;
        if (!file.width) return Promise.resolve(file);
        // If not even the spinner could be read, the check doesn't work with this version of Discord
        return once(`picture ${picture}`, () => loadSpinner().then(() => !spinner || canShow(picture)))
            .then(isShown => isShown ? file : { ...file, width: undefined, height: undefined });
    };

    const isWanted = ({ id, size }: Attachment) => requested.has(id) || size <= MAX_AUTOMATIC_BYTES;

    /** How a file looks in the chat. Another plugin can have changed how it is [shown] already */
    const getShownFile = (attachment: Attachment, shown: Attachment): Attachment => {
        const result = results.get(attachment.id);
        if (!isSealed(attachment) || result === "foreign") return shown;
        if (result && result !== "failed") return openAttachment(attachment, result);
        if (!isSealed(shown)) return shown;
        if (result === "failed") return { ...attachment, filename: FAILED };
        if (!isWanted(attachment)) return { ...attachment, filename: TOO_BIG };
        return spinner ? { ...attachment, ...spinner, filename: "loading.gif" } : { ...attachment, filename: "Decrypting…" };
    };

    /** The same message, but with decrypted files, or what is shown instead of them while they load */
    const getShownMessage = (message: Message, shown: Message): Message => {
        if (!hasSealedFiles(message) || !canOpen(message)) return shown;
        // The chat couldn't be drawn at all if this threw
        try {
            loadSpinner();
            const attachments = message.attachments.map((attachment, i) => getShownFile(attachment, shown.attachments[i]));
            const isVoiceMessage = attachments.some(({ id }) => (results.get(id) as DecryptedFile | undefined)?.waveform);
            return withChanges(shown, { attachments, flags: isVoiceMessage ? shown.flags | IS_VOICE_MESSAGE : shown.flags });
        } catch (error) {
            console.error("PrivateCord", error);
            return shown;
        }
    };

    /** The chat shows small pictures, and everything else uses the whole file */
    const usePictures = (attachments: { url?: string; }[]) => attachments.map(attachment => {
        const path = getPath(attachment.url ?? "");
        const picture = pictures.get(path);
        return picture ? { ...attachment, url: picture + attachment.url!.slice(path.length) } : attachment;
    });

    /** Resolves to whether all of them could be decrypted, or null if another plugin has to do it */
    const showFiles = (message: Message) => {
        const { id, channel_id } = message;
        const files = getSealedFiles(message);
        if (!files.length) return Promise.resolve(true);
        sealed.set(id, message);
        if (!canOpen(message)) return Promise.resolve(null);

        const wanted = files.filter(isWanted);
        return Promise.all(wanted.map(attachment => loadFile(message, attachment).then(file => file && checkPicture(file)).catch(() => undefined).then(file => {
            if (!file) {
                const result = file === null ? "foreign" : "failed";
                if (results.get(attachment.id) !== result) {
                    results.set(attachment.id, result);
                    redraw(message);
                }
                return file === null ? null : false;
            }
            results.set(attachment.id, file);
            names.set(file.url, file.filename);
            if (file.preview) pictures.set(file.url, file.preview);
            onDecrypted?.(message);

            const current: Message | undefined = valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id);
            if (!current || !getSealedFiles(current).some(it => it.id === attachment.id)) return true;
            const attachments = current.attachments.map(it => it.id === attachment.id ? openAttachment(it, file) : it);
            showChanges(channel_id, id, { attachments, flags: file.waveform ? current.flags | IS_VOICE_MESSAGE : current.flags });
            return true;
        }))).then(results => {
            const isDone = results.every(Boolean);
            if (isDone && wanted.length === files.length) sealed.delete(id);
            return isDone || (results.includes(false) ? false : null);
        });
    };

    /** Messages with previews that aren't there yet, by id. Those on the screen aren't drawn again by themselves */
    const previewLoads = new Map<string, PreviewLoad>();
    const endPreview = (id: string) => {
        previewLoads.get(id)?.timers.forEach(clearTimeout);
        previewLoads.delete(id);
    };
    cleanup(() => previewLoads.forEach(({ timers }) => timers.forEach(clearTimeout)));

    const showPreviews = (message: Message) => {
        const { id, channel_id, content, embeds, flags } = message;
        const before = previewLoads.get(id);
        if (before?.content === content && !before.canTryAgain) return;
        endPreview(id);
        const links = embeds.length || flags & SUPPRESS_EMBEDS ? [] : getLinks(content);
        if (!links.length) return;

        const load: PreviewLoad = { content, timers: [] };
        previewLoads.set(id, load);
        const isCurrent = () => previewLoads.get(id) === load;
        const later = (ms: number, action: () => void) => { load.timers.push(setTimeout(() => { if (isCurrent()) action(); }, ms)); };
        const setLabel = (label: typeof load.label) => {
            if (load.label === label) return;
            load.label = label;
            redraw(message);
        };
        later(PREVIEW_LABEL_DELAY, () => setLabel("loading"));
        later(PREVIEW_LABEL_LIMIT, () => setLabel("failed"));

        const isAllowed = isEverySiteAllowed();
        const loadPreview = (link: string) =>
            (DISCORD_FILE.test(link) ? refreshUrl(link) : Promise.resolve(link)).then(url => callNative("load-preview", url, isAllowed)).then(preview => {
                if (!preview?.thumbnail) return preview;
                return canShow(preview.thumbnail.url).then(isShown =>
                    isShown ? preview : preview.type === "image" ? null : { ...preview, thumbnail: undefined }
                );
            });
        const tryPreviews = (retries: number) => {
            Promise.all(links.map(link => once(JSON.stringify([link, isAllowed]), () => loadPreview(link)))).then(results => {
                if (!isCurrent()) return;
                const previews = results.filter(Boolean);
                const current: Message | undefined = valenced.discord.flux.Stores.MessageStore.getMessage(channel_id, id);
                // null is a link without a preview, undefined is one that failed
                if (current?.content === content && !current.embeds.length && !previews.length && results.includes(undefined)) {
                    if (retries < MAX_PREVIEW_RETRIES) return later(FAILED_DELAY + 1000, () => tryPreviews(retries + 1));
                    setLabel("failed");
                    return later(PREVIEW_AGAIN_DELAY, () => { load.canTryAgain = true; });
                }
                endPreview(id);
                if (current?.content !== content || current.embeds.length) return;
                if (previews.length) showChanges(channel_id, id, { embeds: previews });
                else if (load.label) redraw(message);
            });
        };
        tryPreviews(0);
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
            checkPicture(file);
            return encrypted;
        });
    };

    const saveFile = (url: string) => {
        const path = getPath(url);
        return callNative("save-file", path, names.get(path) ?? path.split("/").pop())
            .then(() => showToast("Saved to your downloads"), () => showToast("The file couldn't be saved"));
    };

    const openFile = (message: Message, openElsewhere: () => void) => {
        failedKeys.forEach(forget);
        getSealedFiles(message).forEach(({ id }) => {
            requested.add(id);
            if (results.get(id) === "failed") results.delete(id);
        });
        redraw(message);
        showFiles(message).then(isDone => {
            if (isDone === null) openElsewhere();
            else if (!isDone) showToast("The file couldn't be loaded, or has a different key");
        });
    };

    // So that it's there before the first file
    loadSpinner();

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
            // Discord would open the sealed file as a picture
            if (contentHandlers.onTapImage) cleanup(valenced.patcher.instead(contentHandlers, "onTapImage", (args, original) => {
                const { id, index } = args[0].nativeEvent.data;
                const file = sealed.get(id)?.attachments[index];
                return file && !results.has(file.id) ? undefined : original(...args);
            }));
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
        getShownMessage,
        usePictures,
        showPreviews,
        /** Shown next to the label of a message while its previews aren't there */
        getPreviewLabel({ id, content }: Message) {
            const load = previewLoads.get(id);
            return load?.content === content && load.label ? PREVIEW_LABELS[load.label] : undefined;
        },
        retry: () => sealed.forEach(message => {
            // They look different now if this plugin couldn't open them before
            if (canOpen(message) && getSealedFiles(message).some(({ id }) => !results.has(id))) redraw(message);
            showFiles(message);
        }),
        encryptUploads: (uploads: object[], key: Key): Promise<object[]> => Promise.all(uploads.map(upload => encryptUpload(upload, key))),
        hasDecryptedFiles: ({ attachments }: Message) => attachments.some(({ url }) => names.has(url)),
        isEncryptedUpload: (upload: object) => shared.encryptedUploads.has(upload)
    };
}

/** Discord only accepts voice messages that it can play, so encrypted ones are sent as a normal file */
export const withoutVoiceMessage = (flags: number | undefined) => flags && flags & ~IS_VOICE_MESSAGE;
