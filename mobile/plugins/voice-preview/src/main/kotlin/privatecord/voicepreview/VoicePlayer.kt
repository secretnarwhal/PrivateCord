/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.voicepreview

import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer

/** Plays one recording at a time */
internal class VoicePlayer(private val audioManager: AudioManager) {
    private var path: String? = null
    private var player: MediaPlayer? = null

    private val focusListener = AudioManager.OnAudioFocusChangeListener {
        if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stop()
    }

    // The replacement for this needs Android 8
    @Suppress("DEPRECATION")
    @Synchronized
    fun play(path: String, position: Int) {
        stop()
        this.path = path
        player = MediaPlayer()
        player?.apply {
            setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            setDataSource(path)
            prepare()
            seekTo(position)
        }
        // Pauses music and Discord's own voice messages
        audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        player?.start()
    }

    /** In milliseconds, null if that recording isn't playing */
    @Synchronized
    fun getPosition(path: String) = player?.takeIf { this.path == path && it.isPlaying }?.currentPosition

    @Suppress("DEPRECATION")
    @Synchronized
    fun stop() {
        player?.release()
        player = null
        audioManager.abandonAudioFocus(focusListener)
    }
}
