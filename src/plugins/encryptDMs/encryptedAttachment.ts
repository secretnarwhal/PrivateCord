/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2024 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { DecryptedAttachment, getRandomName, hasMagic, MAGIC, MIME_FALLBACK, packMeta, unpackMeta } from "@plugins/secureChats/encryptedAttachment";

import { aesDecryptBytes, aesEncryptBytes } from "./utils";

/**
 * Encrypt a File for sending. Returns a new File whose bytes are
 * MAGIC || iv[12] || AES-256-GCM(metadata-prefixed payload).
 * Original filename and mime type are sealed inside the ciphertext so Discord
 * never sees them.
 */
export async function encryptFile(file: File, secret: string): Promise<File> {
    const fileBytes = new Uint8Array(await file.arrayBuffer());
    const meta = packMeta({
        filename: file.name,
        mimeType: file.type || MIME_FALLBACK,
    });

    const plaintext = new Uint8Array(meta.length + fileBytes.length);
    plaintext.set(meta, 0);
    plaintext.set(fileBytes, meta.length);

    const sealed = await aesEncryptBytes(plaintext, secret);
    const out = new Uint8Array(MAGIC.length + sealed.length);
    out.set(MAGIC, 0);
    out.set(sealed, MAGIC.length);

    return new File([out], getRandomName(), { type: MIME_FALLBACK });
}

export async function decryptAttachmentBytes(bytes: Uint8Array, secret: string): Promise<DecryptedAttachment> {
    if (!hasMagic(bytes)) throw new Error("Not an encrypted attachment");
    const sealed = bytes.slice(MAGIC.length);
    const plaintext = await aesDecryptBytes(sealed, secret);
    const { meta, payload } = unpackMeta(plaintext);
    return { bytes: payload, filename: meta.filename, mimeType: meta.mimeType };
}
