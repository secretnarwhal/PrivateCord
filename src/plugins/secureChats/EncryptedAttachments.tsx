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

import { DecryptedAttachment, ENCRYPTED_FILE_EXTENSION, isEncryptedAttachmentName } from "./encryptedAttachment";
import { Loading, Size } from "./Loading";
import { cl } from "./utils";

const Native = VencordNative.pluginHelpers.SecureChats as PluginNative<typeof import("./native")> | undefined;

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

/** Null if another plugin shows it */
type Item = DecryptedItem | FailedItem | null;

const isFailed = (item?: Item): item is FailedItem => item != null && "error" in item;
const isDecrypted = (item?: Item): item is DecryptedItem => item != null && !isFailed(item);

/** So that the chat doesn't jump if it's opened again */
const sizes = new Map<string, Size>();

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

/** The message is shown to the user */
export class AttachmentError extends Error { }

interface Props {
    message: Message;
    /** Resolves with nothing if another plugin shows this file */
    decrypt(bytes: Uint8Array, id: string): Promise<DecryptedAttachment & { label?: string; } | undefined>;
    /** Tries again when it changes */
    keysId: string;
    enabled: boolean;
    /** Another plugin shows that the same files are loading */
    isQuiet?: boolean;
}

/** Nothing is shown in place of a picture or video until it can be drawn */
function Media({ item }: { item: DecryptedItem; }) {
    const { id, filename, objectUrl } = item;
    const [isLoaded, setLoaded] = useState(false);
    const kind = classifyMime(item.mimeType);

    const onLoad = ({ currentTarget }: { currentTarget: HTMLElement; }) => {
        setLoaded(true);
        requestAnimationFrame(() => sizes.set(id, { width: currentTarget.offsetWidth, height: currentTarget.offsetHeight }));
    };

    const [isBroken, setBroken] = useState(false);
    const onError = () => setBroken(true);

    if (kind === "audio") return <audio src={objectUrl} controls className={cl("attachment-audio")} />;
    if (kind === "other" || isBroken)
        return <a href={objectUrl} download={filename} className={cl("attachment-download")}>Download {filename}</a>;

    const style = isLoaded ? undefined : { display: "none" };
    return (
        <>
            {!isLoaded && <Loading size={sizes.get(id)} />}
            {kind === "image"
                ? (
                    <a href={objectUrl} target="_blank" rel="noreferrer" download={filename} style={style}>
                        <img src={objectUrl} alt={filename} className={cl("attachment-image")} onLoad={onLoad} onError={onError} />
                    </a>
                )
                : <video src={objectUrl} controls className={cl("attachment-video")} style={style} onLoadedMetadata={onLoad} onError={onError} />}
        </>
    );
}

export function EncryptedAttachments({ message, decrypt, keysId, enabled, isQuiet }: Props) {
    const { id: messageId, attachments } = message;
    const encrypted = useMemo(
        () => (attachments ?? []).filter(a => isEncryptedAttachmentName(a.filename)),
        [attachments]
    );

    // Lets the user decrypt on demand when auto-decrypt is off.
    const [forced, setForced] = useState(false);
    const active = enabled || forced;

    /** By the id of the attachment. Those that aren't in here are still loading */
    const [items, setItems] = useState<Record<string, Item>>({});
    const [retries, setRetries] = useState(0);

    // Discord's CDN URLs are time-signed. We refetch whenever the URL list changes;
    // a stale URL just produces a one-shot error item, which is fine.
    const urlsKey = encrypted.map(a => a.url).join("|");

    useEffect(() => {
        setItems({});
        if (!active) return;

        let cancelled = false;
        const createdUrls: string[] = [];

        encrypted.forEach(async ({ id, url }) => {
            let item: Item = null;
            try {
                const dec = await decrypt(await fetchAttachmentBytes(url), id);
                if (cancelled) return;
                if (dec) {
                    const { filename, mimeType, label } = dec;
                    const objectUrl = URL.createObjectURL(new Blob([dec.bytes as BlobPart], { type: mimeType }));
                    createdUrls.push(objectUrl);
                    item = { id, filename, mimeType, objectUrl, label };
                }
            } catch (err) {
                item = { id, error: err instanceof AttachmentError ? err.message : "Couldn't load this file." };
            }
            if (!cancelled) setItems(current => ({ ...current, [id]: item }));
        });

        return () => {
            cancelled = true;
            createdUrls.forEach(URL.revokeObjectURL);
        };
    }, [urlsKey, keysId, active, retries]);

    // Hide Discord's own cards for the opaque .vcenc files if there is something better to show —
    // same best-effort DOM approach the accessory uses for the encrypted message text.
    const hidesCards = active && encrypted.some(({ id }) => isDecrypted(items[id]) || !(id in items) && !isQuiet);
    useEffect(() => {
        if (!hidesCards) return;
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
    }, [hidesCards, messageId, urlsKey]);

    if (encrypted.length === 0) return null;

    if (!active)
        return (
            <div className={cl("encrypted-attachments")}>
                <button type="button" className={cl("load-preview")} onClick={() => setForced(true)}>
                    ▶ Decrypt {encrypted.length === 1 ? "encrypted attachment" : `${encrypted.length} encrypted attachments`}
                </button>
            </div>
        );

    const labels = Array.from(new Set(Object.values(items).filter(isDecrypted).map(({ label }) => label).filter(Boolean)));

    return (
        <div className={cl("encrypted-attachments")}>
            {encrypted.map(({ id }) => {
                const item = items[id];
                if (isDecrypted(item)) return <Media key={id} item={item} />;
                if (!isFailed(item)) return item === null || isQuiet ? null : <Loading key={id} size={sizes.get(id)} />;
                return (
                    <div key={id} className={cl("attachment-error")}>
                        {item.error}{" "}
                        <button type="button" className={cl("preview-retry")} onClick={() => setRetries(count => count + 1)}>Try again</button>
                    </div>
                );
            })}
            {labels.map(label => <span key={label} className={cl("meta")}>{label}</span>)}
        </div>
    );
}
