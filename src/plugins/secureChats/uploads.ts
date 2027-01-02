/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { CloudUpload } from "@vencord/discord-types";
import { DraftType } from "@webpack/common";

// Files for commands go to a bot, which can't decrypt them
const COMMAND_DRAFTS = [DraftType.SlashCommand, DraftType.ApplicationLauncherCommand, DraftType.InteractionModal];
const commandUploads = new WeakSet<CloudUpload>();
/** With the file as it was before */
const encryptedUploads = new WeakMap<CloudUpload, { original: File; isSecure: boolean; }>();

export const noteDraftType = (upload: CloudUpload, draftType: number) => {
    if (COMMAND_DRAFTS.includes(draftType)) commandUploads.add(upload);
};

export const canEncrypt = (upload: CloudUpload) => !commandUploads.has(upload) && !encryptedUploads.has(upload);

/** A file that was only encrypted with a password is encrypted again from the start, so that it isn't encrypted twice */
export const getFileForChat = (upload: CloudUpload) => {
    const encrypted = encryptedUploads.get(upload);
    return commandUploads.has(upload) || encrypted?.isSecure ? undefined : encrypted?.original ?? upload.item.file;
};

export function replaceFile(upload: CloudUpload, encrypted: File, isSecure: boolean) {
    const original = encryptedUploads.get(upload)?.original ?? upload.item.file;
    // Spoiler status lives in the filename prefix, which must stay readable —
    // the original filename is sealed inside the ciphertext either way.
    const isSpoiler = upload.spoiler || upload.filename.startsWith("SPOILER_");
    const file = isSpoiler ? new File([encrypted], `SPOILER_${encrypted.name}`, { type: encrypted.type }) : encrypted;

    // Discord sends all of these along, so none of them can describe the original file
    Object.assign(upload, {
        item: { ...upload.item, file, originalMd5: undefined, compressionMetadata: undefined },
        filename: file.name,
        mimeType: file.type,
        currentSize: file.size,
        preCompressionSize: file.size,
        isImage: false,
        isVideo: false,
        isThumbnail: false,
        description: null,
        clip: undefined,
        allowOptimization: false,
        _originalMd5: null
    });
    encryptedUploads.set(upload, { original, isSecure });
}

/**
 * The patches of a plugin that encrypts uploads. Vencord changes them, so every plugin needs its own. Both keep what they match, so more than one plugin can have them.
 * It needs canUploadNow(upload, draftType) and prepareUpload(upload)
 */
export const getUploadPatches = () => [
    {
        // Discord uploads files as soon as they are attached, but encrypted ones have to wait until the message is sent
        find: 'displayName="UploadAttachmentStore"',
        replacement: {
            match: /(?<=draftType:(\i),allowOptimization:\i\}=.{0,800}?)(\i)\.upload\(\)/g,
            replace: "$self.canUploadNow($2,$1)&&$&"
        }
    },
    {
        find: "Unrecoverable error uploading",
        replacement: {
            match: /async upload\(\)\{if\("COMPLETED"===this\.status\)return;/,
            replace: "$&if(!await $self.prepareUpload(this))return void this.handleError(500);"
        }
    }
];
