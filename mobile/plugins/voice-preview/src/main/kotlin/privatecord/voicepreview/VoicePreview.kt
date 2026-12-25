/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

@file:JvmName("VoicePreview")

package privatecord.voicepreview

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import app.valenced.plugins.plugin
import app.valenced.xposed.api.registerNativeMethod
import java.io.File
import java.util.UUID

private fun getPath(uri: Any?) = Uri.parse(uri as String).path!!

@Suppress("unused")
val voicePreview = plugin {
    var player: VoicePlayer? = null

    start {
        withAppContext { context: Context ->
            val voicePlayer = VoicePlayer(context.getSystemService(AudioManager::class.java))
            player = voicePlayer
            val directory = File(context.cacheDir, "privatecord-voice-preview")
            directory.deleteRecursively()

            // Discord records everything into the same file
            registerNativeMethod("privatecord.voice-preview.keep") { (uri) ->
                val path = getPath(uri)
                val copy = File(path).copyTo(File(directory, "${UUID.randomUUID()}.ogg"))
                (uri as String).replace(path, copy.path)
            }
            registerNativeMethod("privatecord.voice-preview.delete") { (uri) -> File(getPath(uri)).delete() }
            registerNativeMethod("privatecord.voice-preview.play") { (uri, position) ->
                voicePlayer.play(getPath(uri), (position as Number).toInt())
            }
            registerNativeMethod("privatecord.voice-preview.get-position") { (uri) -> voicePlayer.getPosition(getPath(uri)) }
            registerNativeMethod("privatecord.voice-preview.stop") { voicePlayer.stop() }
        }
    }

    stop { player?.stop() }
}
