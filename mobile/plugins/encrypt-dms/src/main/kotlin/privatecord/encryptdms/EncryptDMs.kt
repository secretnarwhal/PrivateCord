/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

@file:JvmName("EncryptDMs")

package privatecord.encryptdms

import android.content.Context
import app.valenced.plugins.plugin
import app.valenced.xposed.api.registerNativeAsyncMethod
import app.valenced.xposed.api.registerNativeMethod
import java.io.File
import java.security.GeneralSecurityException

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

        withAppContext { context: Context ->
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
            registerNativeAsyncMethod("privatecord.encrypt-dms.save-file") { (uri, name) ->
                files.save(uri as String, name as String)
            }
            registerNativeAsyncMethod("privatecord.encrypt-dms.load-preview") { (url, isEverySiteAllowed) ->
                previews.load(url as String, isEverySiteAllowed as Boolean)
            }
        }
    }
}
