/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryptdms

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.security.GeneralSecurityException

// The format of the desktop plugin: "VCENC", version, reserved, then encrypted: length of the metadata, metadata, file
private val MAGIC = byteArrayOf(0x56, 0x43, 0x45, 0x4e, 0x43, 1, 0, 0)
private const val LENGTH_BYTES = 2
/** All of it has to be in the memory at once */
private const val MAX_BYTES = 64 * 1024 * 1024
private val EXTENSION = Regex("[A-Za-z0-9]{1,8}")
private val DISCORD_HOSTS = setOf("cdn.discordapp.com", "media.discordapp.net")

class EncryptedFiles(private val context: Context, private val directory: File) {
    /** [meta] is JSON with at least the filename and mimeType */
    fun encrypt(uri: String, meta: String, secret: String): Map<String, Any> {
        val metaBytes = meta.toByteArray()
        val bytes = open(uri).use { it.readUpTo(MAX_BYTES) }
        val plain = ByteBuffer.allocate(LENGTH_BYTES + metaBytes.size + bytes.size)
            .putShort(metaBytes.size.toShort()).put(metaBytes).put(bytes).array()

        val file = createFile(directory, "vcenc")
        file.outputStream().use {
            it.write(MAGIC)
            it.write(encrypt(plain, secret))
        }
        // The unencrypted copy is shown, so the file doesn't have to be downloaded again
        return mapOf("uri" to "file://${file.path}", "filename" to file.name, "file" to store(plain))
    }

    /** Returns null if none of the [secrets] fits */
    fun decrypt(url: String, secrets: List<String>): Map<String, Any>? {
        val sealed = request(url, DISCORD_HOSTS::contains) { it.read(MAX_BYTES + 1024) }
        require(sealed.size > MAGIC.size && sealed.copyOf(MAGIC.size).contentEquals(MAGIC)) { "Not an encrypted file" }

        val plain = secrets.firstNotNullOfOrNull {
            try {
                decrypt(sealed, MAGIC.size, it)
            } catch (_: GeneralSecurityException) {
                null
            }
        }
        return plain?.let(::store)
    }

    private fun store(plain: ByteArray): Map<String, Any> {
        val start = LENGTH_BYTES + (ByteBuffer.wrap(plain).short.toInt() and 0xffff)
        val meta = JSONObject(plain.decodeToString(LENGTH_BYTES, start))
        val name = meta.getString("filename")
        val mimeType = meta.getString("mimeType")
        val file = createFile(directory, name.substringAfterLast('.', "").takeIf(EXTENSION::matches) ?: "bin")
        file.outputStream().use { it.write(plain, start, plain.size - start) }

        return describe(file, mimeType) + mapOf(
            "filename" to name,
            "content_type" to mimeType,
            "size" to plain.size - start,
        ) + when {
            // Only voice messages from a phone have these
            meta.has("waveform") -> mapOf("waveform" to meta.getString("waveform"), "duration_secs" to meta.getDouble("durationSecs"))
            else -> emptyMap()
        }
    }

    /** Saves it in the phone's downloads */
    fun save(uri: String, name: String) {
        val source = File(Uri.parse(uri).path!!)
        require(source.canonicalFile.parentFile == directory.canonicalFile)

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            source.copyTo(File(downloads, File(name).name))
            return
        }
        val values = ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, name) }
        val target = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
        context.contentResolver.openOutputStream(target)!!.use { output -> source.inputStream().use { it.copyTo(output) } }
    }

    private fun open(uri: String) = Uri.parse(uri).let {
        if (it.scheme == null) File(uri).inputStream() else context.contentResolver.openInputStream(it)!!
    }
}
