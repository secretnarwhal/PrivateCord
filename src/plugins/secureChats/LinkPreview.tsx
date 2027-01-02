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
import { RestAPI, useEffect, useState } from "@webpack/common";

import { isGifSite, isKnownSite } from "./knownSites";
import { Loading, Size } from "./Loading";
import type { LinkPreviewResult } from "./native";
import { cl } from "./utils";

const Native = VencordNative.pluginHelpers.SecureChats as PluginNative<typeof import("./native")>;

// Grab bare http(s) URLs; trailing sentence punctuation is trimmed so
// "see https://x.com/foo." doesn't capture the period.
const URL_RE = /https?:\/\/[^\s<>"']+/g;

export function extractUrls(text: string): string[] {
    const urls = new Set<string>();
    for (const match of text.matchAll(URL_RE)) {
        urls.add(match[0].replace(/[.,!?)\]}'"]+$/, ""));
    }
    // Cap so a message full of links can't fan out into many fetch buttons.
    return [...urls].slice(0, 5);
}

const IMAGE_EXT = ["gif", "apng", "png", "jpg", "jpeg", "webp", "avif", "bmp", "ico"];
const VIDEO_EXT = ["mp4", "webm", "mov", "m4v", "gifv"];
const AUDIO_EXT = ["mp3", "ogg", "oga", "wav", "flac", "m4a"];

// Used to give blobs a sensible type when the server sends octet-stream / nothing.
const EXT_MIME: Record<string, string> = {
    gif: "image/gif", apng: "image/apng", png: "image/png", jpg: "image/jpeg",
    jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", bmp: "image/bmp",
    ico: "image/x-icon",
    mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
    mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", wav: "audio/wav",
    flac: "audio/flac", m4a: "audio/mp4",
};

type MediaKind = "image" | "video" | "audio";

function urlExtension(url: string): string | undefined {
    try {
        return new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
    } catch {
        return undefined;
    }
}

function directMediaKind(url: string): MediaKind | null {
    const ext = urlExtension(url);
    if (!ext) return null;
    if (IMAGE_EXT.includes(ext)) return "image";
    if (VIDEO_EXT.includes(ext)) return "video";
    if (AUDIO_EXT.includes(ext)) return "audio";
    return null;
}

/** Links to files on Discord stop working after a day, unless Discord signs them again */
const DISCORD_FILE = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/(?:ephemeral-)?attachments\//;
const EXPIRY_MARGIN_MS = 60 * 60 * 1000;

async function refreshUrl(url: string): Promise<string> {
    if (!DISCORD_FILE.test(url)) return url;
    const expiry = parseInt(new URL(url).searchParams.get("ex") ?? "", 16) * 1000;
    if (expiry > Date.now() + EXPIRY_MARGIN_MS) return url;
    const { body } = await RestAPI.post({ url: "/attachments/refresh-urls", body: { attachment_urls: [url] } });
    return body.refreshed_urls[0].refreshed ?? url;
}

const MAX_CACHED = 200;
const cache = new Map<string, Promise<LinkPreviewResult>>();

/** Messages are drawn again all the time, for example while scrolling */
function fetchPreview(url: string, isKnownOnly: boolean) {
    const key = `${isKnownOnly} ${url}`;
    let result = cache.get(key);
    if (!result) {
        result = Native.fetchLinkPreview(url, isKnownOnly);
        cache.set(key, result);
        if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
        const forget = () => { cache.delete(key); };
        result.then(res => { if (!res.ok && !res.hasNone) forget(); }, forget);
    }
    return result;
}

interface MediaProps {
    kind: MediaKind;
    url: string;
    /** The user didn't click, so nobody else may see their IP address */
    isKnownOnly: boolean;
    /** render like Discord's gifv embeds: autoplaying, looping, muted */
    gif?: boolean;
    /** small preview-card thumbnail instead of full-size media */
    thumb?: boolean;
}

const THUMB_SIZE: Size = { width: 80, height: 80 };
const CARD_SIZE: Size = { width: 432, height: 80 };

function MediaElement({ kind, src, href, gif, thumb, onError }: {
    src: string;
    href: string;
    onError?: () => void;
} & Pick<MediaProps, "kind" | "gif" | "thumb">) {
    const [isLoaded, setLoaded] = useState(false);
    const onLoad = () => setLoaded(true);
    const style = isLoaded ? undefined : { display: "none" };

    if (kind === "audio") return <audio className={cl("preview-media")} src={src} controls onError={onError} />;
    return (
        <>
            {!isLoaded && <Loading size={thumb ? THUMB_SIZE : undefined} />}
            {kind === "image"
                ? (
                    <a href={href} target="_blank" rel="noreferrer" className={thumb ? cl("preview-thumb-link") : undefined} style={style}>
                        <img className={cl(thumb ? "preview-thumb" : "preview-media")} src={src} alt="" onLoad={onLoad} onError={onError} />
                    </a>
                )
                : <video className={cl("preview-media")} src={src} {...gif ? { autoPlay: true, loop: true, muted: true, playsInline: true } : { controls: true }} style={style} onLoadedMetadata={onLoad} onError={onError} />}
        </>
    );
}

// Fetches the media bytes in the main process (no CORS, no CSP) and renders them
// via a blob: URL, which Vencord's CSP patch allows in img-src/media-src.
function NativeBlobMedia(props: MediaProps) {
    const { url, isKnownOnly } = props;
    const [blobUrl, setBlobUrl] = useState<string>();
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        let created: string | undefined;
        (async () => {
            try {
                if (typeof Native?.fetchMedia !== "function") throw new Error("no native helper");
                const res = await Native.fetchMedia(url, isKnownOnly);
                if (!res.ok) throw new Error(res.error);
                const ext = urlExtension(url);
                const type = /^(image|video|audio)\//.test(res.mimeType)
                    ? res.mimeType
                    : (ext && EXT_MIME[ext]) || "";
                created = URL.createObjectURL(new Blob([res.data as BlobPart], { type }));
                if (cancelled) URL.revokeObjectURL(created);
                else setBlobUrl(created);
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => {
            cancelled = true;
            if (created) URL.revokeObjectURL(created);
        };
    }, [url, isKnownOnly]);

    if (failed)
        return (
            <div className={cl("preview-error")}>
                Couldn't load <a className={cl("preview-retry")} href={url} target="_blank" rel="noreferrer">this media</a>.
            </div>
        );
    if (!blobUrl) return <Loading size={props.thumb ? THUMB_SIZE : undefined} />;
    return <MediaElement {...props} src={blobUrl} href={url} onError={() => setFailed(true)} />;
}

// Try rendering the remote URL directly first — zero extra copies for hosts on
// Discord's CSP allowlist (its CDNs, tenor, …). Any load failure — usually the
// CSP silently blocking the host — falls back to fetching the bytes through the
// main process and rendering a blob: URL instead.
function Media(props: MediaProps) {
    const [blocked, setBlocked] = useState(false);
    if (props.isKnownOnly && !isKnownSite(props.url)) return null;
    if (!blocked)
        return <MediaElement {...props} src={props.url} href={props.url} onError={() => setBlocked(true)} />;
    return <NativeBlobMedia {...props} />;
}

type LoadState = "idle" | "loading" | "loaded" | "error";

function LinkPreview({ url, isEverySiteAllowed }: { url: string; isEverySiteAllowed: boolean; }) {
    const isAutomatic = isEverySiteAllowed || isKnownSite(url);
    const [state, setState] = useState<LoadState>(isAutomatic ? "loading" : "idle");
    const [isClicked, setClicked] = useState(false);
    const [mediaUrl, setMediaUrl] = useState(url);
    const [result, setResult] = useState<LinkPreviewResult>();

    const isKnownOnly = !isEverySiteAllowed && !isClicked;
    const directMedia = directMediaKind(url);

    const load = async (isKnownOnly: boolean) => {
        // Links that point straight at a media file skip the metadata fetch — the
        // Media component below renders them (direct or via the native fallback).
        if (directMedia) {
            setMediaUrl(await refreshUrl(url).catch(() => url));
            setState("loaded");
            return;
        }
        if (typeof Native?.fetchLinkPreview !== "function") {
            setState("error");
            return;
        }
        setState("loading");
        try {
            const res = await fetchPreview(url, isKnownOnly);
            setResult(res);
            setState(res.ok ? "loaded" : "error");
        } catch {
            setState("error");
        }
    };

    const onClick = () => {
        setClicked(true);
        load(false);
    };

    useEffect(() => {
        if (isAutomatic) load(isKnownOnly);
    }, [isAutomatic]);

    if (state === "idle")
        return (
            <button type="button" className={cl("load-preview")} onClick={onClick} title={url}>
                ▶ Load preview
            </button>
        );

    if (state === "loading")
        return <Loading size={directMedia ? undefined : CARD_SIZE} />;

    if (directMedia && state === "loaded")
        return <Media kind={directMedia} url={mediaUrl} gif={urlExtension(url) === "gifv" || isGifSite(url)} isKnownOnly={isKnownOnly} />;

    // Like in other messages, unless the user asked for it
    if (result && !result.ok && result.hasNone && !isClicked) return null;

    if (state === "error" || !result || !result.ok)
        return (
            <div className={cl("preview-error")}>
                Couldn't load preview{result && !result.ok ? ` — ${result.error}` : ""}.{" "}
                <button type="button" className={cl("preview-retry")} onClick={onClick}>Retry</button>
            </div>
        );

    if (result.kind === "media")
        return <Media kind={result.mediaType} url={result.url} gif={isGifSite(url)} isKnownOnly={isKnownOnly} />;

    return (
        <div className={cl("preview-card")}>
            <div className={cl("preview-card-main")}>
                <div className={cl("preview-body")}>
                    {result.siteName && <span className={cl("preview-site")}>{result.siteName}</span>}
                    {result.title && (
                        <a className={cl("preview-title")} href={result.url} target="_blank" rel="noreferrer">
                            {result.title}
                        </a>
                    )}
                    {result.description && <span className={cl("preview-desc")}>{result.description}</span>}
                </div>
                {!result.video && result.image && <Media kind="image" url={result.image} thumb isKnownOnly={isKnownOnly} />}
            </div>
            {result.video && <Media kind="video" url={result.video} gif isKnownOnly={isKnownOnly} />}
        </div>
    );
}

export function LinkPreviews({ text, isEverySiteAllowed }: { text: string; isEverySiteAllowed: boolean; }) {
    // Native fetching only exists on the desktop client; on web there is no main
    // process to bypass CORS, so previews are unavailable.
    if (IS_WEB) return null;

    const urls = extractUrls(text);
    if (urls.length === 0) return null;

    return (
        <div className={cl("previews")}>
            {urls.map(url => <LinkPreview key={url} url={url} isEverySiteAllowed={isEverySiteAllowed} />)}
        </div>
    );
}
