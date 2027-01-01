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

private val passwordKeys = ConcurrentHashMap<String, SecretKey>()

fun encrypt(text: String, secret: String): String =
    Base64.encodeToString(encrypt(text.toByteArray(), secret), Base64.NO_WRAP)

fun decrypt(text: String, secret: String): String =
    decrypt(Base64.decode(text, Base64.NO_WRAP), 0, secret).decodeToString()

fun encrypt(bytes: ByteArray, secret: String) = encrypt(bytes, getKey(secret))

fun encrypt(bytes: ByteArray, key: SecretKey, associated: ByteArray = byteArrayOf()): ByteArray {
    val iv = ByteArray(IV_BYTES).also(SecureRandom()::nextBytes)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
    cipher.updateAAD(associated)
    val sealed = iv.copyOf(IV_BYTES + cipher.getOutputSize(bytes.size))
    cipher.doFinal(bytes, 0, bytes.size, sealed, IV_BYTES)
    return sealed
}

fun decrypt(sealed: ByteArray, offset: Int, secret: String) = decrypt(sealed, offset, getKey(secret))

fun decrypt(sealed: ByteArray, offset: Int, key: SecretKey, associated: ByteArray = byteArrayOf()): ByteArray {
    val start = offset + IV_BYTES
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, sealed, offset, IV_BYTES))
    cipher.updateAAD(associated)
    return cipher.doFinal(sealed, start, sealed.size - start)
}

private fun getKey(secret: String) = passwordKeys.getOrPut(secret) { toKey(deriveKey(secret, SALT, ITERATIONS)) }

fun toKey(bytes: ByteArray): SecretKey = SecretKeySpec(bytes, "AES")

fun getPasswordKey(secret: String): ByteArray = getKey(secret).encoded

/** The first block of PBKDF2, which is all that a 256 bit key needs */
fun deriveKey(secret: String, salt: ByteArray, iterations: Int): ByteArray {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(secret.toByteArray(), "HmacSHA256"))
    mac.update(salt)

    var block = mac.doFinal(byteArrayOf(0, 0, 0, 1))
    val key = block.copyOf()
    repeat(iterations - 1) {
        block = mac.doFinal(block)
        for (i in key.indices) key[i] = key[i] xor block[i]
    }
    return key
}
