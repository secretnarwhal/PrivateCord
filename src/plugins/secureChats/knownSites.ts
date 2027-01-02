/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Previews of these load by themselves. Who sent the link can't see who opens them, unlike a site of their own

const KNOWN_SITES = [
    "discordapp.com", "discordapp.net", "tenor.com", "giphy.com", "klipy.com", "imgur.com", "youtube.com", "youtu.be",
    "x.com", "twitter.com", "fxtwitter.com", "fixupx.com", "vxtwitter.com", "fixvx.com", "reddit.com", "redd.it",
    "tiktok.com", "instagram.com", "twitch.tv", "spotify.com", "steampowered.com", "steamcommunity.com", "github.com",
    "wikipedia.org", "bsky.app",
    // Where they have their pictures
    "twimg.com", "ytimg.com", "redditmedia.com", "redditstatic.com", "tiktokcdn.com", "cdninstagram.com", "jtvnw.net", "scdn.co",
    "steamstatic.com", "githubassets.com", "githubusercontent.com", "wikimedia.org"
];
const GIF_SITES = ["tenor.com", "giphy.com", "klipy.com"];

/** Discord's proxy has the address of the file in the path: /external/hash/https/media.tenor.com/file.mp4 */
const PROXIED_HOST = /^\/external\/[^/]+\/(?:[^/]+\/)?https?\/([^/]+)\//;

const isOneOf = (host: string, sites: string[]) => sites.some(site => host === site || host.endsWith(`.${site}`));

const parseUrl = (url: string) => {
    try {
        return new URL(url);
    } catch {
        return undefined;
    }
};

export function isKnownSite(url: string) {
    const parsed = parseUrl(url);
    return parsed !== undefined && /^https?:$/.test(parsed.protocol) && !parsed.port && isOneOf(parsed.hostname, KNOWN_SITES);
}

export function isGifSite(url: string) {
    const parsed = parseUrl(url);
    if (!parsed) return false;
    const proxied = isOneOf(parsed.hostname, ["discordapp.net"]) ? parsed.pathname.match(PROXIED_HOST)?.[1] : undefined;
    return isOneOf(proxied ?? parsed.hostname, GIF_SITES);
}
