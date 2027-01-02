/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryptdms

import android.content.Context
import java.io.File
import java.security.GeneralSecurityException
import privatecord.encryption.FileStore
import privatecord.encryption.decrypt
import privatecord.encryption.encrypt

// The format of the desktop plugin: "VCENC", version, reserved, then the encrypted file
private val MAGIC = byteArrayOf(0x56, 0x43, 0x45, 0x4e, 0x43, 1, 0, 0)

class EncryptedFiles(context: Context, directory: File) : FileStore(context, directory) {
    /** [meta] is JSON with at least the filename and mimeType */
    fun encrypt(uri: String, meta: String, secret: String): Map<String, Any> {
        val plain = pack(uri, meta, byteArrayOf())
        return seal(MAGIC, encrypt(plain, getKey(secret)), store(plain, 0))
    }

    /** Returns null for files with another format, and no file if none of the [secrets] fits */
    fun decrypt(url: String, secrets: List<String>): Map<String, Any>? {
        val sealed = download(url, MAGIC) ?: return null
        val plain = secrets.firstNotNullOfOrNull {
            try {
                decrypt(sealed, MAGIC.size, getKey(it))
            } catch (_: GeneralSecurityException) {
                null
            }
        }
        return plain?.let { mapOf("file" to store(it, 0)) } ?: emptyMap()
    }
}
