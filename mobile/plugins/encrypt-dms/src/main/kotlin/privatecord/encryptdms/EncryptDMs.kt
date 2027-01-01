/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

@file:JvmName("EncryptDMs")

package privatecord.encryptdms

import android.content.Context
import app.valenced.plugins.plugin
import app.valenced.xposed.api.registerNativeAsyncMethod
import app.valenced.xposed.api.registerNativeMethod
import java.security.GeneralSecurityException
import privatecord.encryption.createDirectory
import privatecord.encryption.registerFileMethods

@Suppress("unused")
val encryptDMs = plugin {
    start {
        registerNativeMethod("privatecord.encrypt-dms.encrypt") { (text, secret) ->
            encryptText(text as String, secret as String)
        }
        registerNativeMethod("privatecord.encrypt-dms.decrypt") { (text, secret) ->
            try {
                decryptText(text as String, secret as String)
            } catch (_: GeneralSecurityException) {
                null
            }
        }

        withAppContext { context: Context ->
            val directory = createDirectory(context, "privatecord-encrypt-dms")
            val files = EncryptedFiles(context, directory)
            registerFileMethods("privatecord.encrypt-dms", files, directory)
            registerNativeAsyncMethod("privatecord.encrypt-dms.encrypt-file") { (uri, meta, secret) ->
                files.encrypt(uri as String, meta as String, secret as String)
            }
            registerNativeAsyncMethod("privatecord.encrypt-dms.decrypt-file") { (url, secrets) ->
                files.decrypt(url as String, (secrets as List<*>).map { it as String })
            }
        }
    }
}
