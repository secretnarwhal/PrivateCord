/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryptdms

import android.util.Base64
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.experimental.xor

// The format of the desktop plugin: iv + AES-256-GCM ciphertext + tag, as base64 for text
private const val IV_BYTES = 12
private const val TAG_BITS = 128
private const val ITERATIONS = 100_000
private val SALT = "vencord-baseconv-v1".toByteArray()

private val keys = ConcurrentHashMap<String, SecretKey>()

fun encrypt(text: String, secret: String): String =
    Base64.encodeToString(encrypt(text.toByteArray(), secret), Base64.NO_WRAP)

fun decrypt(text: String, secret: String): String =
    decrypt(Base64.decode(text, Base64.NO_WRAP), 0, secret).decodeToString()

fun encrypt(bytes: ByteArray, secret: String): ByteArray {
    val iv = ByteArray(IV_BYTES).also(SecureRandom()::nextBytes)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, getKey(secret), GCMParameterSpec(TAG_BITS, iv))
    val sealed = iv.copyOf(IV_BYTES + cipher.getOutputSize(bytes.size))
    cipher.doFinal(bytes, 0, bytes.size, sealed, IV_BYTES)
    return sealed
}

fun decrypt(sealed: ByteArray, offset: Int, secret: String): ByteArray {
    val start = offset + IV_BYTES
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, getKey(secret), GCMParameterSpec(TAG_BITS, sealed, offset, IV_BYTES))
    return cipher.doFinal(sealed, start, sealed.size - start)
}

private fun getKey(secret: String) = keys.getOrPut(secret) { deriveKey(secret) }

/** The first block of PBKDF2, which is all that a 256 bit key needs */
private fun deriveKey(secret: String): SecretKey {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(secret.toByteArray(), "HmacSHA256"))
    mac.update(SALT)

    var block = mac.doFinal(byteArrayOf(0, 0, 0, 1))
    val key = block.copyOf()
    repeat(ITERATIONS - 1) {
        block = mac.doFinal(block)
        for (i in key.indices) key[i] = key[i] xor block[i]
    }
    return SecretKeySpec(key, "AES")
}
