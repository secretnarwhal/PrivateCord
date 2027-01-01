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
/** Version 2 is for chats with a key of their own: a head that says which key it is, then encrypted: the time, and the same as before */
private const val CHAT_VERSION: Byte = 2
private const val CHAT_HEAD_BYTES = 20
private const val TIME_BYTES = 6
/** All of it has to be in the memory at once */
private const val MAX_BYTES = 64 * 1024 * 1024
private val EXTENSION = Regex("[A-Za-z0-9]{1,8}")
private val MEDIA_TYPE = Regex("(image/(?!svg)|video/|audio/)[\\w.+-]+")
private val WAVEFORM = Regex("[A-Za-z0-9+/=]{1,400}")
private const val MAX_VOICE_SECONDS = 24 * 60 * 60
private val DISCORD_HOSTS = setOf("cdn.discordapp.com", "media.discordapp.net")

class EncryptedFiles(private val context: Context, private val directory: File) {
    /** [meta] is JSON with at least the filename and mimeType */
    fun encrypt(uri: String, meta: String, secret: String): Map<String, Any> {
        val plain = pack(uri, meta, byteArrayOf())
        return seal(MAGIC, encrypt(plain, secret), store(plain, 0))
    }

    fun encryptForChat(uri: String, meta: String, key: ByteArray, head: ByteArray, associated: ByteArray): Map<String, Any> {
        val time = ByteBuffer.allocate(Long.SIZE_BYTES).putLong(System.currentTimeMillis()).array().takeLast(TIME_BYTES).toByteArray()
        val plain = pack(uri, meta, time)
        return seal(head, encrypt(plain, toKey(key), associated), store(plain, TIME_BYTES))
    }

    private fun pack(uri: String, meta: String, prefix: ByteArray): ByteArray {
        val metaBytes = meta.toByteArray()
        require(metaBytes.size <= 0xffff) { "The name is too long" }
        val bytes = open(uri).use { it.readUpTo(MAX_BYTES) }
        return ByteBuffer.allocate(prefix.size + LENGTH_BYTES + metaBytes.size + bytes.size)
            .put(prefix).putShort(metaBytes.size.toShort()).put(metaBytes).put(bytes).array()
    }

    /** [shown] is the unencrypted copy, so the file doesn't have to be downloaded again */
    private fun seal(head: ByteArray, sealed: ByteArray, shown: Map<String, Any>): Map<String, Any> {
        val file = createFile(directory, "vcenc")
        file.outputStream().use {
            it.write(head)
            it.write(sealed)
        }
        return mapOf("uri" to "file://${file.path}", "filename" to file.name, "file" to shown)
    }

    /** Returns null if none of the [secrets] fits. Files of version 2 are only loaded, because their head says which key they need */
    fun decrypt(url: String, secrets: List<String>): Map<String, Any>? {
        val sealed = request(url, DISCORD_HOSTS::contains) { it.read(MAX_BYTES + 1024) }
        if (sealed.size > CHAT_HEAD_BYTES && sealed.copyOf(MAGIC.size).contentEquals(MAGIC.copyOf().also { it[5] = CHAT_VERSION })) {
            val file = createFile(directory, "vcenc").apply { writeBytes(sealed) }
            return mapOf("sealedName" to file.name, "head" to toBase64(sealed.copyOf(CHAT_HEAD_BYTES)))
        }
        require(sealed.size > MAGIC.size && sealed.copyOf(MAGIC.size).contentEquals(MAGIC)) { "Not an encrypted file" }

        val plain = secrets.firstNotNullOfOrNull {
            try {
                decrypt(sealed, MAGIC.size, it)
            } catch (_: GeneralSecurityException) {
                null
            }
        }
        return plain?.let { store(it, 0) }
    }

    /** [sealedName] is from [decrypt] */
    fun decryptForChat(sealedName: String, key: ByteArray, associated: ByteArray): Map<String, Any> {
        val file = File(directory, File(sealedName).name)
        val plain = decrypt(file.readBytes(), CHAT_HEAD_BYTES, toKey(key), associated)
        file.delete()
        val time = ByteBuffer.allocate(Long.SIZE_BYTES).put(ByteArray(Long.SIZE_BYTES - TIME_BYTES)).put(plain, 0, TIME_BYTES).getLong(0)
        return mapOf("time" to time, "file" to store(plain, TIME_BYTES))
    }

    private fun store(plain: ByteArray, offset: Int): Map<String, Any> {
        val metaStart = offset + LENGTH_BYTES
        val start = metaStart + (ByteBuffer.wrap(plain).getShort(offset).toInt() and 0xffff)
        val meta = JSONObject(plain.decodeToString(metaStart, start))
        val name = meta.getString("filename")
        // Others can write anything here
        val mimeType = meta.getString("mimeType").takeIf(MEDIA_TYPE::matches) ?: "application/octet-stream"
        val waveform = if (meta.has("waveform")) meta.getString("waveform").takeIf(WAVEFORM::matches) else null
        val duration = if (meta.has("durationSecs")) meta.getDouble("durationSecs").takeIf { it > 0 && it < MAX_VOICE_SECONDS } else null
        val file = createFile(directory, name.substringAfterLast('.', "").takeIf(EXTENSION::matches) ?: "bin")
        file.outputStream().use { it.write(plain, start, plain.size - start) }

        return describe(file, mimeType) + mapOf(
            "filename" to name,
            "content_type" to mimeType,
            "size" to plain.size - start,
        ) + when {
            // Only voice messages from a phone have these
            waveform != null && duration != null -> mapOf("waveform" to waveform, "duration_secs" to duration)
            else -> emptyMap()
        }
    }

    /** Saves it in the phone's downloads */
    fun save(uri: String, name: String) {
        val source = File(Uri.parse(uri).path!!)
        require(source.canonicalFile.parentFile == directory.canonicalFile)
        save(source, name)
    }

    fun save(bytes: ByteArray, name: String) {
        val source = createFile(directory, "bin").apply { writeBytes(bytes) }
        save(source, name)
        source.delete()
    }

    private fun save(source: File, name: String) {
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
