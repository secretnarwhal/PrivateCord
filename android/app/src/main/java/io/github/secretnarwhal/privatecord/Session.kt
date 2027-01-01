/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.annotation.SuppressLint
import android.content.Context

/** The main Discord client. Kept outside of [MainActivity] so that it stays connected in the background */
@SuppressLint("StaticFieldLeak") // the view only holds on to an activity while that activity is alive
object Session {
    var view: DiscordWebView? = null
        private set

    fun start(context: Context, channelId: String? = null): DiscordWebView {
        val app = context.applicationContext
        val newView = DiscordWebView(app)
        view = newView

        newView.onRendererGone = {
            val activity = newView.host
            stop()
            start(app)
            activity?.recreate()
        }

        if (channelId != null) newView.openChannel(channelId) else newView.openHome()
        return newView
    }

    fun stop() {
        view?.destroy()
        view = null
    }
}
