/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryption

import android.util.Base64
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.experimental.xor

private const val IV_BYTES = 12
private const val TAG_BITS = 128

/** The result starts with the IV */
fun encrypt(bytes: ByteArray, key: SecretKey, associated: ByteArray = byteArrayOf()): ByteArray {
    val iv = ByteArray(IV_BYTES).also(SecureRandom()::nextBytes)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
    cipher.updateAAD(associated)
    val sealed = iv.copyOf(IV_BYTES + cipher.getOutputSize(bytes.size))
    cipher.doFinal(bytes, 0, bytes.size, sealed, IV_BYTES)
    return sealed
}

fun decrypt(sealed: ByteArray, offset: Int, key: SecretKey, associated: ByteArray = byteArrayOf()): ByteArray {
    val start = offset + IV_BYTES
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, sealed, offset, IV_BYTES))
    cipher.updateAAD(associated)
    return cipher.doFinal(sealed, start, sealed.size - start)
}

fun toKey(bytes: ByteArray): SecretKey = SecretKeySpec(bytes, "AES")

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

fun toBase64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

fun fromBase64(text: Any?): ByteArray = Base64.decode(text as String, Base64.NO_WRAP)
