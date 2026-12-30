/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryptdms

import android.graphics.BitmapFactory
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import java.io.File
import java.util.UUID

/** What Discord has to know about a file to show it. The names are those of its API */
fun describe(file: File, mimeType: String): Map<String, Any> {
    val (width, height) = when {
        mimeType.startsWith("image/") -> getImageSize(file)
        mimeType.startsWith("video/") -> useRetriever({ it.setDataSource(file.path) }, ::getVideoSize) ?: (0 to 0)
        else -> 0 to 0
    }
    val url = "file://${file.path}"
    val sizes = if (width > 0 && height > 0) mapOf("width" to width, "height" to height) else emptyMap()
    return mapOf(
        "url" to url,
        "proxy_url" to url,
        "flags" to if (isAnimated(file)) IS_ANIMATED else 0,
        "content_scan_version" to NOT_SCANNED,
    ) + sizes
}

fun createFile(directory: File, extension: String): File {
    directory.mkdirs()
    return File(directory, "${UUID.randomUUID()}.$extension")
}

private const val IS_ANIMATED = 1 shl 5
/** Discord can't check encrypted files, so it shouldn't wait for that */
const val NOT_SCANNED = 0
private const val HEADER_BYTES = 21
/** The VP8X chunk of a WebP file has its flags here */
private const val WEBP_FLAGS_INDEX = 20
private const val WEBP_ANIMATION_FLAG = 2

private fun isAnimated(file: File): Boolean {
    val header = ByteArray(HEADER_BYTES)
    if (file.inputStream().use { it.read(header) } < HEADER_BYTES) return false
    val text = header.toString(Charsets.ISO_8859_1)
    return text.startsWith("GIF8") ||
        text.startsWith("WEBPVP8X", 8) && header[WEBP_FLAGS_INDEX].toInt() and WEBP_ANIMATION_FLAG != 0
}

private fun getImageSize(file: File): Pair<Int, Int> {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, options)
    val orientation = runCatching {
        ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
    val isSideways = orientation in ExifInterface.ORIENTATION_TRANSPOSE..ExifInterface.ORIENTATION_ROTATE_270
    return if (isSideways) options.outHeight to options.outWidth else options.outWidth to options.outHeight
}

fun getVideoSize(retriever: MediaMetadataRetriever): Pair<Int, Int> {
    fun get(key: Int) = retriever.extractMetadata(key)?.toIntOrNull() ?: 0
    val width = get(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
    val height = get(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
    val isSideways = get(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) % 180 != 0
    return if (isSideways) height to width else width to height
}

/** Returns null if it isn't a video that Android can read */
fun <T> useRetriever(open: (MediaMetadataRetriever) -> Unit, block: (MediaMetadataRetriever) -> T): T? {
    val retriever = MediaMetadataRetriever()
    return try {
        open(retriever)
        block(retriever)
    } catch (_: RuntimeException) {
        null
    } finally {
        retriever.release()
    }
}
