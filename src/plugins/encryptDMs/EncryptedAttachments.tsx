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

import { PluginNative } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { useEffect, useMemo, useState } from "@webpack/common";

import { decryptAttachmentBytes, decryptChatFile, ENCRYPTED_FILE_EXTENSION, hasMagic, isEncryptedAttachmentName } from "./encryptedAttachment";
import { getLabel, PASSWORD_ONLY } from "./protocol/texts";
import { isSecureChat, isWrongTime, openChatFile, useEngine } from "./secureChats";
import { cl } from "./utils";

const Native = VencordNative.pluginHelpers.EncryptDMs as PluginNative<typeof import("./native")> | undefined;

interface DecryptedItem {
    id: string;
    filename: string;
    mimeType: string;
    objectUrl: string;
    label?: string;
}

interface FailedItem {
    id: string;
    error: string;
}

type Item = DecryptedItem | FailedItem;

function isFailed(i: Item): i is FailedItem {
    return (i as FailedItem).error != null;
}

function classifyMime(mime: string): "image" | "video" | "audio" | "other" {
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return "audio";
    return "other";
}

// Renderer-side fetch first (works when the CDN grants CORS); fall back to the
// main process, which has no CORS restriction, on desktop.
async function fetchAttachmentBytes(url: string): Promise<Uint8Array> {
    try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return new Uint8Array(await resp.arrayBuffer());
    } catch (err) {
        if (typeof Native?.fetchAttachment !== "function") throw err;
        const res = await Native.fetchAttachment(url);
        if (!res.ok) throw new Error(res.error);
        return new Uint8Array(res.data);
    }
}

class AttachmentError extends Error { }

async function decryptFile(message: Message, bytes: Uint8Array, keys: { key: string; }[]) {
    if (hasMagic(bytes)) {
        if (!keys.length) throw new AttachmentError("There is no password for this attachment.");
        for (const { key } of keys) {
            try {
                const file = await decryptAttachmentBytes(bytes, key);
                return { ...file, label: isSecureChat(message.channel_id) ? PASSWORD_ONLY : undefined };
            } catch { /* another key may fit */ }
        }
        throw new AttachmentError("Wrong key — couldn't decrypt this attachment.");
    }
    const fileKey = openChatFile(message, bytes);
    if (!fileKey) throw new AttachmentError("Made by a newer version of EncryptDMs.");
    if (fileKey === "missing") throw new AttachmentError("This device doesn't have the key of this attachment.");
    const file = await decryptChatFile(bytes, fileKey);
    const label = getLabel({ ...fileKey, time: file.time!, isWrongTime: isWrongTime(message, file.time!) });
    return { ...file, label };
}

export function EncryptedAttachments({ message, keys, enabled }: { message: Message; keys: { key: string; }[]; enabled: boolean; }) {
    const { id: messageId, attachments } = message;
    const record = useEngine()?.getRecord(message.channel_id);
    const keysId = JSON.stringify([keys.map(({ key }) => key), record?.dm?.session?.keyId, record?.group?.keys.length]);
    const encrypted = useMemo(
        () => (attachments ?? []).filter(a => isEncryptedAttachmentName(a.filename)),
        [attachments]
    );

    // Lets the user decrypt on demand when auto-decrypt is off.
    const [forced, setForced] = useState(false);
    const active = enabled || forced;

    const [items, setItems] = useState<Item[]>([]);

    // Discord's CDN URLs are time-signed. We refetch whenever the URL list changes;
    // a stale URL just produces a one-shot error item, which is fine.
    const urlsKey = encrypted.map(a => a.url).join("|");

    useEffect(() => {
        if (!active || encrypted.length === 0) {
            setItems([]);
            return;
        }

        let cancelled = false;
        const createdUrls: string[] = [];

        (async () => {
            const out: Item[] = [];
            for (const att of encrypted) {
                try {
                    const bytes = await fetchAttachmentBytes(att.url);
                    const dec = await decryptFile(message, bytes, keys);
                    const blob = new Blob([dec.bytes as BlobPart], { type: dec.mimeType });
                    const objectUrl = URL.createObjectURL(blob);
                    createdUrls.push(objectUrl);
                    out.push({
                        id: att.id,
                        filename: dec.filename,
                        mimeType: dec.mimeType,
                        objectUrl,
                        label: dec.label,
                    });
                } catch (err) {
                    out.push({
                        id: att.id,
                        error: err instanceof AttachmentError ? err.message : "Failed to decrypt attachment.",
                    });
                }
            }
            if (cancelled) {
                createdUrls.forEach(URL.revokeObjectURL);
                return;
            }
            setItems(out);
        })();

        return () => {
            cancelled = true;
            createdUrls.forEach(URL.revokeObjectURL);
        };
    }, [urlsKey, keysId, active]);

    // Once at least one attachment decrypted, hide Discord's own cards for the
    // opaque .vcenc files — same best-effort DOM approach the accessory uses for
    // the encrypted message text.
    const decryptedSome = items.some(i => !isFailed(i));
    useEffect(() => {
        if (!decryptedSome) return;
        const accessories = document.getElementById(`message-accessories-${messageId}`);
        if (!accessories) return;

        const hidden = new Set<HTMLElement>();
        accessories.querySelectorAll<HTMLAnchorElement>(`a[href*="${ENCRYPTED_FILE_EXTENSION}"]`).forEach(a => {
            if (a.closest(`.${cl("encrypted-attachments")}`)) return; // our own UI
            const wrapper = a.closest<HTMLElement>("[class*='mosaicItem'], [class*='nonMediaAttachment'], [class*='attachment']") ?? a.parentElement;
            if (wrapper) hidden.add(wrapper);
        });

        hidden.forEach(el => { el.style.display = "none"; });
        return () => hidden.forEach(el => { el.style.display = ""; });
    }, [decryptedSome, messageId, urlsKey]);

    if (encrypted.length === 0) return null;

    if (!active)
        return (
            <div className={cl("encrypted-attachments")}>
                <button type="button" className={cl("load-preview")} onClick={() => setForced(true)}>
                    ▶ Decrypt {encrypted.length === 1 ? "encrypted attachment" : `${encrypted.length} encrypted attachments`}
                </button>
            </div>
        );

    if (items.length === 0)
        return <div className={cl("attachment-loading")}>Decrypting attachment{encrypted.length > 1 ? "s" : ""}…</div>;

    const labels = Array.from(new Set(items.flatMap(item => isFailed(item) || !item.label ? [] : [item.label])));

    return (
        <div className={cl("encrypted-attachments")}>
            {items.map(item => {
                if (isFailed(item)) {
                    return (
                        <div key={item.id} className={cl("attachment-error")}>
                            {item.error}
                        </div>
                    );
                }
                const kind = classifyMime(item.mimeType);
                if (kind === "image") {
                    return (
                        <a key={item.id} href={item.objectUrl} target="_blank" rel="noreferrer" download={item.filename}>
                            <img
                                src={item.objectUrl}
                                alt={item.filename}
                                className={cl("attachment-image")}
                            />
                        </a>
                    );
                }
                if (kind === "video") {
                    return (
                        <video
                            key={item.id}
                            src={item.objectUrl}
                            controls
                            className={cl("attachment-video")}
                        />
                    );
                }
                if (kind === "audio") {
                    return (
                        <audio
                            key={item.id}
                            src={item.objectUrl}
                            controls
                            className={cl("attachment-audio")}
                        />
                    );
                }
                return (
                    <a
                        key={item.id}
                        href={item.objectUrl}
                        download={item.filename}
                        className={cl("attachment-download")}
                    >
                        Download {item.filename}
                    </a>
                );
            })}
            {labels.map(label => <span key={label} className={cl("meta")}>{label}</span>)}
        </div>
    );
}
