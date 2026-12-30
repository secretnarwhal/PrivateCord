/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryptdms

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.text.Html
import java.io.File
import java.net.URL

private const val MAX_PAGE_BYTES = 512 * 1024
private const val MAX_IMAGE_BYTES = 32 * 1024 * 1024
private const val MAX_TITLE = 256
private const val MAX_DESCRIPTION = 350
private const val JPEG_QUALITY = 85
private const val THUMBNAIL_WIDTH = 720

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

private fun isOneOf(host: String, sites: List<String>) = sites.any { host == it || host.endsWith(".$it") }

/** Makes the embeds that Discord can't, because it doesn't know the links in encrypted messages */
class LinkPreviews(private val directory: File) {
    /** Returns an embed like those from Discord's API, or null if there is nothing to show */
    fun load(url: String, isEverySiteAllowed: Boolean): Map<String, Any?>? =
        request(url, { isEverySiteAllowed || isOneOf(it, KNOWN_SITES) }) { describe(url, it) }
            ?.let { it + ("content_scan_version" to NOT_SCANNED) }

    private fun describe(url: String, response: Response): Map<String, Any?>? = when {
        response.mimeType.startsWith("image/") ->
            saveImage(response)?.let { mapOf("type" to "image", "url" to url, "thumbnail" to it) }
        response.mimeType.startsWith("video/") ->
            describeVideo(response.url)?.let { mapOf("type" to "video", "url" to url) + it }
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

        val isGif = video.isNotEmpty() && isOneOf(URL(url).host, GIF_SITES)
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
        return describe(file, response.mimeType).takeIf { "width" in it }
    }

    private fun describeVideo(url: String): Map<String, Any>? = useRetriever({ it.setDataSource(url, emptyMap()) }) { retriever ->
        val (width, height) = getVideoSize(retriever)
        if (width == 0 || height == 0) return@useRetriever null
        val video = mapOf("url" to url, "proxy_url" to url, "width" to width, "height" to height)
        val frame = retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC) ?: return@useRetriever mapOf("video" to video)

        val file = createFile(directory, "jpg")
        val scaled = Bitmap.createScaledBitmap(frame, THUMBNAIL_WIDTH, THUMBNAIL_WIDTH * frame.height / frame.width, true)
        file.outputStream().use { scaled.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, it) }
        mapOf("video" to video, "thumbnail" to describe(file, "image/jpeg"))
    }

    private fun decode(text: String) = Html.fromHtml(text, Html.FROM_HTML_MODE_LEGACY).toString()
}
