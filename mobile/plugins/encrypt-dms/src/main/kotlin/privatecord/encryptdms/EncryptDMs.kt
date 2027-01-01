/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

@file:JvmName("EncryptDMs")

package privatecord.encryptdms

import android.content.Context
import android.util.Base64
import app.valenced.plugins.plugin
import app.valenced.xposed.api.HostScope
import app.valenced.xposed.api.callJSMethod
import app.valenced.xposed.api.registerNativeAsyncMethod
import app.valenced.xposed.api.registerNativeMethod
import java.io.File
import java.security.GeneralSecurityException
import java.security.SecureRandom
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

private const val MAX_BACKUP_BYTES = 16 * 1024 * 1024

private fun HostScope.callJS(name: String, value: String) =
    suspend { callJSMethod("privatecord.encrypt-dms.$name", listOf(value)) }.startCoroutine(Continuation(EmptyCoroutineContext) {})

@Suppress("unused")
val encryptDMs = plugin {
    start {
        registerNativeMethod("privatecord.encrypt-dms.encrypt") { (text, secret) ->
            encrypt(text as String, secret as String)
        }
        registerNativeMethod("privatecord.encrypt-dms.decrypt") { (text, secret) ->
            try {
                decrypt(text as String, secret as String)
            } catch (_: GeneralSecurityException) {
                null
            }
        }
        registerNativeMethod("privatecord.encrypt-dms.random") { (length) ->
            toBase64(ByteArray((length as Number).toInt()).also(SecureRandom()::nextBytes))
        }
        registerNativeAsyncMethod("privatecord.encrypt-dms.password-key") { (secret) -> toBase64(getPasswordKey(secret as String)) }
        registerNativeAsyncMethod("privatecord.encrypt-dms.backup-key") { (secret, salt, iterations) ->
            toBase64(deriveKey(secret as String, fromBase64(salt), (iterations as Number).toInt()))
        }

        withAppContext { context: Context ->
            val keyStore = KeyStore(context)
            registerNativeAsyncMethod("privatecord.encrypt-dms.load-keys") { (userId) -> keyStore.load(userId as String) }
            registerNativeAsyncMethod("privatecord.encrypt-dms.save-keys") { (userId, name, value) ->
                keyStore.save(userId as String, name as String, value as String)
            }

            val picker = FilePicker(MAX_BACKUP_BYTES) { callJS("picked", if (it?.isEmpty() == true) "error" else it?.let(::toBase64).orEmpty()) }
            registerNativeMethod("privatecord.encrypt-dms.pick-backup") { picker.open() }

            val scanner = QrScanner(context) { name, value -> callJS(name, value) }
            registerNativeMethod("privatecord.encrypt-dms.open-scanner") { (text) -> scanner.open(text as String) }
            registerNativeMethod("privatecord.encrypt-dms.update-scanner") { (text) -> scanner.update(text as String) }
            registerNativeMethod("privatecord.encrypt-dms.close-scanner") { scanner.close() }
            // Decrypted files are only kept until the app starts again
            val directory = File(context.cacheDir, "privatecord-encrypt-dms")
            directory.deleteRecursively()
            val files = EncryptedFiles(context, directory)
            val previews = LinkPreviews(directory)

            registerNativeAsyncMethod("privatecord.encrypt-dms.encrypt-file") { (uri, meta, secret) ->
                files.encrypt(uri as String, meta as String, secret as String)
            }
            registerNativeAsyncMethod("privatecord.encrypt-dms.decrypt-file") { (url, secrets) ->
                files.decrypt(url as String, (secrets as List<*>).map { it as String })
            }
            registerNativeAsyncMethod("privatecord.encrypt-dms.encrypt-chat-file") { (uri, meta, key, head, associated) ->
                files.encryptForChat(uri as String, meta as String, fromBase64(key), fromBase64(head), fromBase64(associated))
            }
            registerNativeAsyncMethod("privatecord.encrypt-dms.decrypt-chat-file") { (sealedName, key, associated) ->
                files.decryptForChat(sealedName as String, fromBase64(key), fromBase64(associated))
            }
            registerNativeAsyncMethod("privatecord.encrypt-dms.save-bytes") { (bytes, name) -> files.save(fromBase64(bytes), name as String) }
            registerNativeAsyncMethod("privatecord.encrypt-dms.save-file") { (uri, name) ->
                files.save(uri as String, name as String)
            }
            registerNativeAsyncMethod("privatecord.encrypt-dms.load-preview") { (url, isEverySiteAllowed) ->
                previews.load(url as String, isEverySiteAllowed as Boolean)
            }
        }
    }
}

fun toBase64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

private fun fromBase64(text: Any?): ByteArray = Base64.decode(text as String, Base64.NO_WRAP)
