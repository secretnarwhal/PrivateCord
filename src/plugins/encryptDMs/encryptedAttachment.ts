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

import { concat, read, uint } from "./protocol/bytes";
import { FILE_HEADER_BYTES, startFile } from "./protocol/messages";
import { aesDecryptBytes, aesEncryptBytes } from "./utils";

// 8-byte magic: "VCENC" + version(1) + reserved(0,0). Present in cleartext so
// receivers can recognize the format without attempting to decrypt every
// unknown attachment.
const MAGIC = new Uint8Array([0x56, 0x43, 0x45, 0x4e, 0x43, 0x01, 0x00, 0x00]);

export const ENCRYPTED_FILE_EXTENSION = ".vcenc";

const MIME_FALLBACK = "application/octet-stream";
const MEDIA_TYPE = /^(?:image\/(?!svg)|video\/|audio\/)[\w.+-]+$/;

interface FileMeta {
    filename: string;
    mimeType: string;
}

function packMeta(m: FileMeta): Uint8Array {
    const json = new TextEncoder().encode(JSON.stringify(m));
    if (json.length > 0xffff) throw new Error("Attachment metadata too large");
    const out = new Uint8Array(2 + json.length);
    out[0] = (json.length >> 8) & 0xff;
    out[1] = json.length & 0xff;
    out.set(json, 2);
    return out;
}

function unpackMeta(bytes: Uint8Array): { meta: FileMeta; payload: Uint8Array; } {
    if (bytes.length < 2) throw new Error("Invalid encrypted payload");
    const len = (bytes[0] << 8) | bytes[1];
    if (bytes.length < 2 + len) throw new Error("Invalid encrypted payload");
    const { filename, mimeType } = JSON.parse(new TextDecoder().decode(bytes.slice(2, 2 + len)));
    if (typeof filename !== "string" || typeof mimeType !== "string") throw new Error("Invalid encrypted payload");
    // Others can write any type here, and a page could run scripts as Discord
    const meta = { filename, mimeType: MEDIA_TYPE.test(mimeType) ? mimeType : MIME_FALLBACK };
    return { meta, payload: bytes.slice(2 + len) };
}

export function hasMagic(bytes: Uint8Array): boolean {
    if (bytes.length < MAGIC.length) return false;
    for (let i = 0; i < MAGIC.length; i++) {
        if (bytes[i] !== MAGIC[i]) return false;
    }
    return true;
}

export function isEncryptedAttachmentName(filename: string | undefined): boolean {
    return !!filename && filename.toLowerCase().endsWith(ENCRYPTED_FILE_EXTENSION);
}

function randomFileBase(): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(6)))
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
}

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

    const encryptedName = `${randomFileBase()}${ENCRYPTED_FILE_EXTENSION}`;
    return new File([out], encryptedName, { type: MIME_FALLBACK });
}

type FileKey = ReturnType<typeof startFile>;
const NONCE_BYTES = 12;
const TIME_BYTES = 6;

const importFileKey = ({ key }: FileKey, use: "encrypt" | "decrypt") => crypto.subtle.importKey("raw", key as BufferSource, "AES-GCM", false, [use]);

/** For chats with a key of their own. The format is in PROTOCOL.md */
export async function encryptChatFile(file: File, fileKey: FileKey): Promise<File> {
    const plain = concat(
        uint(Date.now(), TIME_BYTES),
        packMeta({ filename: file.name, mimeType: file.type || MIME_FALLBACK }),
        new Uint8Array(await file.arrayBuffer())
    );
    const iv = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: fileKey.aad as BufferSource }, await importFileKey(fileKey, "encrypt"), plain as BufferSource);
    return new File([fileKey.head as BlobPart, iv, sealed], `${randomFileBase()}${ENCRYPTED_FILE_EXTENSION}`, { type: MIME_FALLBACK });
}

export async function decryptChatFile(bytes: Uint8Array, fileKey: FileKey): Promise<DecryptedAttachment> {
    const iv = bytes.slice(FILE_HEADER_BYTES, FILE_HEADER_BYTES + NONCE_BYTES);
    const sealed = bytes.subarray(FILE_HEADER_BYTES + NONCE_BYTES);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: fileKey.aad as BufferSource }, await importFileKey(fileKey, "decrypt"), sealed as BufferSource);
    const { meta, payload } = unpackMeta(new Uint8Array(plain).subarray(TIME_BYTES));
    return { bytes: payload, filename: meta.filename, mimeType: meta.mimeType, time: read(new Uint8Array(plain)).number(TIME_BYTES) };
}

export interface DecryptedAttachment {
    /** When it was encrypted */
    time?: number;
    bytes: Uint8Array;
    filename: string;
    mimeType: string;
}

export async function decryptAttachmentBytes(bytes: Uint8Array, secret: string): Promise<DecryptedAttachment> {
    if (!hasMagic(bytes)) throw new Error("Not an encrypted attachment");
    const sealed = bytes.slice(MAGIC.length);
    const plaintext = await aesDecryptBytes(sealed, secret);
    const { meta, payload } = unpackMeta(plaintext);
    return { bytes: payload, filename: meta.filename, mimeType: meta.mimeType };
}
