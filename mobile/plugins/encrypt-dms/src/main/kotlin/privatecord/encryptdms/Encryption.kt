/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryptdms

import java.util.concurrent.ConcurrentHashMap
import javax.crypto.SecretKey
import privatecord.encryption.decrypt
import privatecord.encryption.deriveKey
import privatecord.encryption.encrypt
import privatecord.encryption.fromBase64
import privatecord.encryption.toBase64
import privatecord.encryption.toKey

private const val ITERATIONS = 100_000
private val SALT = "vencord-baseconv-v1".toByteArray()

private val passwordKeys = ConcurrentHashMap<String, SecretKey>()

fun encryptText(text: String, secret: String): String = toBase64(encrypt(text.toByteArray(), getKey(secret)))

fun decryptText(text: String, secret: String): String = decrypt(fromBase64(text), 0, getKey(secret)).decodeToString()

fun getKey(secret: String): SecretKey = passwordKeys.getOrPut(secret) { toKey(deriveKey(secret, SALT, ITERATIONS)) }
