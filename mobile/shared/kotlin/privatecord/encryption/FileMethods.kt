/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.encryption

import android.content.Context
import app.valenced.xposed.api.HostScope
import app.valenced.xposed.api.registerNativeAsyncMethod
import java.io.File

/** Decrypted files are only kept until the app starts again */
fun createDirectory(context: Context, name: String) = File(context.cacheDir, name).also(File::deleteRecursively)

fun HostScope.registerFileMethods(prefix: String, files: FileStore, directory: File) {
    val previews = LinkPreviews(directory)
    registerNativeAsyncMethod("$prefix.save-file") { (uri, name) -> files.save(uri as String, name as String) }
    registerNativeAsyncMethod("$prefix.load-spinner") { (isLight) -> saveSpinner(directory, isLight as Boolean) }
    registerNativeAsyncMethod("$prefix.load-preview") { (url, isEverySiteAllowed) ->
        previews.load(url as String, isEverySiteAllowed as Boolean)
    }
}
