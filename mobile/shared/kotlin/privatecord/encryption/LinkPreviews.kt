/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryption

import android.media.MediaMetadataRetriever
import android.text.Html
import java.io.File
import java.net.URL

private const val MAX_PAGE_BYTES = 512 * 1024
private const val MAX_IMAGE_BYTES = 32 * 1024 * 1024
private const val MAX_TITLE = 256
private const val MAX_DESCRIPTION = 350

/** Who sent the link can't see who opens these, unlike a site of their own */
private val KNOWN_SITES = listOf(
    "discordapp.com", "discordapp.net", "tenor.com", "giphy.com", "klipy.com", "imgur.com", "youtube.com", "youtu.be",
    "x.com", "twitter.com", "fxtwitter.com", "fixupx.com", "vxtwitter.com", "fixvx.com", "twimg.com", "reddit.com", "redd.it",
    "tiktok.com", "instagram.com", "twitch.tv", "spotify.com", "steampowered.com", "steamcommunity.com", "github.com",
    "wikipedia.org", "bsky.app",
)
private val GIF_SITES = listOf("tenor.com", "giphy.com", "klipy.com")
private val IMAGE_EXTENSIONS =
    mapOf("image/png" to "png", "image/jpeg" to "jpg", "image/gif" to "gif", "image/webp" to "webp", "image/avif" to "avif")

private val META = Regex("<meta\\s[^>]*>", RegexOption.IGNORE_CASE)
private val ATTRIBUTE = Regex("([a-z:-]+)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", RegexOption.IGNORE_CASE)
private val TITLE = Regex("<title[^>]*>([^<]*)</title>", RegexOption.IGNORE_CASE)

/** Discord's proxy has the address of the file in the path: /external/hash/https/media.tenor.com/file.mp4 */
private val PROXIED_HOST = Regex("^/external/[^/]+/(?:[^/]+/)?https?/([^/]+)/")
/** GIFs that are copied from Discord end with their size, like #498x280 */
private val SIZE = Regex("^(\\d{1,5})x(\\d{1,5})$")

private fun isOneOf(host: String, sites: List<String>) = sites.any { host == it || host.endsWith(".$it") }

internal fun isGifLink(url: String) = URL(url).let {
    val isProxy = isOneOf(it.host, listOf("discordapp.net"))
    isOneOf(if (isProxy) PROXIED_HOST.find(it.path)?.groupValues?.get(1) ?: it.host else it.host, GIF_SITES)
}

internal fun getLinkSize(url: String) = SIZE.find(url.substringAfter('#', ""))?.destructured
    ?.let { (width, height) -> width.toInt() to height.toInt() }
    ?.takeIf { (width, height) -> width > 0 && height > 0 }

/** Makes the embeds that Discord can't, because it doesn't know the links in encrypted messages */
class LinkPreviews(private val directory: File) {
    /** Returns an embed like those from Discord's API, or null if there is nothing to show */
    fun load(url: String, isEverySiteAllowed: Boolean): Map<String, Any?>? {
        val isAllowed = { host: String -> isEverySiteAllowed || isOneOf(host, KNOWN_SITES) }
        // Without waiting for other downloads
        if (!isAllowed(URL(url).host)) return null
        val embed = try {
            request(url, isAllowed) { describe(url, it) }
        } catch (_: NotAllowed) {
            null
        }
        return embed?.let { it + ("content_scan_version" to NOT_SCANNED) }
    }

    private fun describe(url: String, response: Response): Map<String, Any?>? = when {
        response.mimeType.startsWith("image/") ->
            saveImage(response)?.let { mapOf("type" to "image", "url" to url, "thumbnail" to it) }
        response.mimeType.startsWith("video/") ->
            describeVideo(response.url.substringBefore('#'), getLinkSize(url))
                ?.let { mapOf("type" to if (isGifLink(url)) "gifv" else "video", "url" to url) + it }
        "html" in response.mimeType -> describePage(url, response)
        else -> null
    }

    private fun describePage(url: String, response: Response): Map<String, Any?>? {
        val html = response.read(MAX_PAGE_BYTES, isCut = true).decodeToString()
        val tags = META.findAll(html).mapNotNull { tag ->
            val attributes = ATTRIBUTE.findAll(tag.value).associate { it.groupValues[1].lowercase() to it.groupValues[2] + it.groupValues[3] }
            val name = attributes["property"] ?: attributes["name"] ?: return@mapNotNull null
            attributes["content"]?.takeIf { it.isNotBlank() }?.let { name.lowercase() to decode(it) }
        }.toList().asReversed().toMap()
        fun get(vararg names: String) = names.firstNotNullOfOrNull(tags::get)
        fun getUrl(vararg names: String) = get(*names)?.let { URL(URL(response.url), it).toString() }

        val title = get("og:title", "twitter:title") ?: TITLE.find(html)?.let { decode(it.groupValues[1]).trim() }
        val description = get("og:description", "twitter:description")
        val image = getUrl("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src")
            ?.let { runCatching { request(it, { true }, ::saveImage) }.getOrNull() }
        val videoUrl = getUrl("og:video:secure_url", "og:video:url", "og:video")
        val isPlayer = get("og:video:type") == "text/html"
        val video = videoUrl?.let {
            val size = mapOf("width" to (get("og:video:width")?.toIntOrNull() ?: 1280), "height" to (get("og:video:height")?.toIntOrNull() ?: 720))
            // Discord plays YouTube's own player, everything else has to be a file
            if (isPlayer) mapOf("video" to size + ("url" to it)) else mapOf("video" to size + mapOf("url" to it, "proxy_url" to it))
        }.takeIf { !isPlayer || isOneOf(URL(url).host, listOf("youtube.com", "youtu.be")) }.orEmpty()
        if (title.isNullOrBlank() && description == null && image == null && video.isEmpty()) return null

        val isGif = video.isNotEmpty() && isGifLink(url)
        val type = when {
            isGif -> "gifv"
            video.isNotEmpty() -> "video"
            get("twitter:card") == "summary_large_image" -> "article"
            else -> "link"
        }
        return mapOf(
            "type" to type,
            "url" to url,
            "provider" to get("og:site_name")?.let { mapOf("name" to it) },
            "title" to title?.take(MAX_TITLE).takeIf { !isGif },
            "description" to description?.take(MAX_DESCRIPTION).takeIf { !isGif },
            "thumbnail" to image,
        ).filterValues { it != null } + video
    }

    private fun saveImage(response: Response): Map<String, Any>? {
        val extension = IMAGE_EXTENSIONS[response.mimeType] ?: return null
        val file = createFile(directory, extension)
        file.writeBytes(response.read(MAX_IMAGE_BYTES))
        val image = describe(file, response.mimeType).takeIf { "width" in it } ?: return null
        val preview = image["preview"] ?: return image
        return image + mapOf("url" to preview, "proxy_url" to preview)
    }

    /** The video is still shown with the [knownSize] if Android can't read it */
    private fun describeVideo(url: String, knownSize: Pair<Int, Int>?): Map<String, Any>? {
        fun describe(size: Pair<Int, Int>, retriever: MediaMetadataRetriever?): Map<String, Any> {
            val poster = createFile(directory, "jpg")
            saveBitmap(getPoster(retriever), poster)
            val sizes = describeSize(size.first, size.second)
            return mapOf(
                "video" to mapOf("url" to url, "proxy_url" to url) + sizes,
                "thumbnail" to describe(poster, "image/jpeg") + sizes,
            )
        }

        return useRetriever({ it.setDataSource(url, emptyMap()) }) { retriever ->
            getVideoSize(retriever).takeIf { (width, height) -> width > 0 && height > 0 }?.let { describe(it, retriever) }
        } ?: knownSize?.let { describe(it, null) }
    }

    private fun decode(text: String) = Html.fromHtml(text, Html.FROM_HTML_MODE_LEGACY).toString()
}
