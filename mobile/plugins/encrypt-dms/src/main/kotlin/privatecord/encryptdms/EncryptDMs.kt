/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

@file:JvmName("EncryptDMs")

package privatecord.encryptdms

import app.valenced.plugins.plugin
import app.valenced.xposed.api.registerNativeMethod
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
    }
}
