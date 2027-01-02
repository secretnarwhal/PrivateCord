/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.securechats

import android.content.Context
import java.io.File
import java.nio.ByteBuffer
import privatecord.encryption.FileStore
import privatecord.encryption.createFile
import privatecord.encryption.decrypt
import privatecord.encryption.encrypt
import privatecord.encryption.toBase64
import privatecord.encryption.toKey

// "VCENC", version, reserved, then the rest of a head that says which key it is, then encrypted: the time and the file
private val MAGIC = byteArrayOf(0x56, 0x43, 0x45, 0x4e, 0x43, 2, 0, 0)
private const val HEAD_BYTES = 20
private const val TIME_BYTES = 6

class EncryptedFiles(context: Context, directory: File) : FileStore(context, directory) {
    /** [meta] is JSON with at least the filename and mimeType */
    fun encrypt(uri: String, meta: String, key: ByteArray, head: ByteArray, associated: ByteArray): Map<String, Any> {
        val time = ByteBuffer.allocate(Long.SIZE_BYTES).putLong(System.currentTimeMillis()).array().takeLast(TIME_BYTES).toByteArray()
        val plain = pack(uri, meta, time)
        return seal(head, encrypt(plain, toKey(key), associated), store(plain, TIME_BYTES))
    }

    /** Only loads it, because the head says which key it needs. Returns null for files with another format */
    fun load(url: String): Map<String, Any>? {
        val sealed = download(url, MAGIC) ?: return null
        require(sealed.size > HEAD_BYTES) { "The file is broken" }
        val file = createFile(directory, "vcenc").apply { writeBytes(sealed) }
        return mapOf("sealedName" to file.name, "head" to toBase64(sealed.copyOf(HEAD_BYTES)))
    }

    /** [sealedName] is from [load] */
    fun decrypt(sealedName: String, key: ByteArray, associated: ByteArray): Map<String, Any> {
        val file = File(directory, File(sealedName).name)
        val plain = decrypt(file.readBytes(), HEAD_BYTES, toKey(key), associated)
        file.delete()
        val time = ByteBuffer.allocate(Long.SIZE_BYTES).put(ByteArray(Long.SIZE_BYTES - TIME_BYTES)).put(plain, 0, TIME_BYTES).getLong(0)
        return mapOf("time" to time, "file" to store(plain, TIME_BYTES))
    }
}
