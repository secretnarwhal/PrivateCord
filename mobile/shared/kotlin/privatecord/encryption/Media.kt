/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryption

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import android.os.Build
import java.io.File
import java.util.UUID

/** What Discord has to know about a file to show it. The names are those of its API, except for the preview */
fun describe(file: File, mimeType: String): Map<String, Any> {
    val isAnimated = isAnimated(file)
    val media = when {
        mimeType.startsWith("image/") -> describeImage(file, isAnimated)
        mimeType.startsWith("video/") -> describeVideo(file)
        else -> emptyMap()
    }
    val url = "file://${file.path}"
    return mapOf(
        "url" to url,
        "proxy_url" to url,
        "flags" to if (isAnimated) IS_ANIMATED else 0,
        "content_scan_version" to NOT_SCANNED,
    ) + media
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

/** What Discord's chat can draw */
private val CHAT_TYPES = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
/** Discord's servers make pictures smaller for the chat. Drawing all of a photo is slow, and can be too much for the memory */
private const val PREVIEW_PIXELS = 1600
private const val JPEG_QUALITY = 85
private const val FRAME_WIDTH = 720

fun describeSize(width: Int, height: Int) = mapOf("width" to width, "height" to height)

private fun describeImage(file: File, isAnimated: Boolean): Map<String, Any> {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, options)
    val (width, height) = getImageSize(file, options)
    if (width <= 0 || height <= 0) return emptyMap()

    val scale = maxOf(width, height) / PREVIEW_PIXELS
    val isShownAsItIs = isAnimated || scale < 2 && options.outMimeType in CHAT_TYPES
    val preview = if (isShownAsItIs || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) null else runCatching {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, _, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetSampleSize(scale.coerceAtLeast(1))
        }
    }.getOrNull()?.let { savePreview(file, it) }
    return describeSize(width, height) + preview.orEmpty()
}

private fun describeVideo(file: File): Map<String, Any> = useRetriever({ it.setDataSource(file.path) }) { retriever ->
    val (width, height) = getVideoSize(retriever)
    if (width <= 0 || height <= 0) return@useRetriever null
    describeSize(width, height) + savePreview(file, getPoster(retriever))
}.orEmpty()

private fun savePreview(file: File, bitmap: Bitmap): Map<String, Any> {
    val preview = createFile(file.parentFile!!, if (bitmap.hasAlpha()) "png" else "jpg")
    saveBitmap(bitmap, preview)
    return mapOf("preview" to "file://${preview.path}")
}

fun saveBitmap(bitmap: Bitmap, file: File) {
    val format = if (file.extension == "png") Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
    file.outputStream().use { bitmap.compress(format, JPEG_QUALITY, it) }
}

/** Blank if Android can't read a frame, because Discord's chat can show a broken image without a poster */
fun getPoster(retriever: MediaMetadataRetriever?): Bitmap {
    val frame = retriever?.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
        ?: return Bitmap.createBitmap(FRAME_WIDTH, FRAME_WIDTH, Bitmap.Config.RGB_565)
    return Bitmap.createScaledBitmap(frame, FRAME_WIDTH, (FRAME_WIDTH * frame.height / frame.width).coerceAtLeast(1), true)
}

private fun isAnimated(file: File): Boolean {
    val header = ByteArray(HEADER_BYTES)
    if (file.inputStream().use { it.read(header) } < HEADER_BYTES) return false
    val text = header.toString(Charsets.ISO_8859_1)
    return text.startsWith("GIF8") ||
        text.startsWith("WEBPVP8X", 8) && header[WEBP_FLAGS_INDEX].toInt() and WEBP_ANIMATION_FLAG != 0
}

private fun getImageSize(file: File, options: BitmapFactory.Options): Pair<Int, Int> {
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
