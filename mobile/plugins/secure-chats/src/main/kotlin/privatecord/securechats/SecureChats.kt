/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

@file:JvmName("SecureChats")

package privatecord.securechats

import android.content.Context
import app.valenced.plugins.plugin
import app.valenced.xposed.api.HostScope
import app.valenced.xposed.api.callJSMethod
import app.valenced.xposed.api.registerNativeAsyncMethod
import app.valenced.xposed.api.registerNativeMethod
import java.security.SecureRandom
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine
import privatecord.encryption.createDirectory
import privatecord.encryption.deriveKey
import privatecord.encryption.fromBase64
import privatecord.encryption.registerFileMethods
import privatecord.encryption.toBase64

private const val PREFIX = "privatecord.secure-chats"
private const val MAX_BACKUP_BYTES = 16 * 1024 * 1024

private fun HostScope.callJS(name: String, value: String) =
    suspend { callJSMethod("$PREFIX.$name", listOf(value)) }.startCoroutine(Continuation(EmptyCoroutineContext) {})

@Suppress("unused")
val secureChats = plugin {
    start {
        registerNativeMethod("$PREFIX.random") { (length) ->
            toBase64(ByteArray((length as Number).toInt()).also(SecureRandom()::nextBytes))
        }
        registerNativeAsyncMethod("$PREFIX.backup-key") { (secret, salt, iterations) ->
            toBase64(deriveKey(secret as String, fromBase64(salt), (iterations as Number).toInt()))
        }

        withAppContext { context: Context ->
            val keyStore = KeyStore(context)
            registerNativeAsyncMethod("$PREFIX.load-keys") { (userId) -> keyStore.load(userId as String) }
            registerNativeAsyncMethod("$PREFIX.save-keys") { (userId, name, value) ->
                keyStore.save(userId as String, name as String, value as String)
            }

            val picker = FilePicker(MAX_BACKUP_BYTES) { callJS("picked", if (it?.isEmpty() == true) "error" else it?.let(::toBase64).orEmpty()) }
            registerNativeMethod("$PREFIX.pick-backup") { picker.open() }

            val scanner = QrScanner(context) { name, value -> callJS(name, value) }
            registerNativeMethod("$PREFIX.open-scanner") { (text) -> scanner.open(text as String) }
            registerNativeMethod("$PREFIX.update-scanner") { (text) -> scanner.update(text as String) }
            registerNativeMethod("$PREFIX.close-scanner") { scanner.close() }

            val directory = createDirectory(context, "privatecord-secure-chats")
            val files = EncryptedFiles(context, directory)
            registerFileMethods(PREFIX, files, directory)
            registerNativeAsyncMethod("$PREFIX.encrypt-file") { (uri, meta, key, head, associated) ->
                files.encrypt(uri as String, meta as String, fromBase64(key), fromBase64(head), fromBase64(associated))
            }
            registerNativeAsyncMethod("$PREFIX.load-file") { (url) -> files.load(url as String) }
            registerNativeAsyncMethod("$PREFIX.decrypt-file") { (sealedName, key, associated) ->
                files.decrypt(sealedName as String, fromBase64(key), fromBase64(associated))
            }
            registerNativeAsyncMethod("$PREFIX.save-bytes") { (bytes, name) -> files.save(fromBase64(bytes), name as String) }
        }
    }
}
