/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.content.Intent
import android.os.Bundle
import org.json.JSONObject

/** The chat that opens when a bubble is tapped */
class BubbleActivity : WebActivity() {
    private lateinit var channelId: String

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        channelId = intent.data!!.lastPathSegment!!
        val view = DiscordWebView(this, channelId)
        view.onRendererGone = ::recreate
        view.openChannel(channelId)
        attach(view)
    }

    override fun onStart() {
        super.onStart()
        webView?.onResume()
    }

    override fun onResume() {
        super.onResume()
        visibleChannelId = channelId
        Bubbles.markRead(this, channelId)
    }

    override fun onPause() {
        if (visibleChannelId == channelId) visibleChannelId = null
        super.onPause()
    }

    override fun onStop() {
        webView?.onPause()
        super.onStop()
    }

    override fun onDestroy() {
        val view = webView
        detach()
        view?.destroy()
        super.onDestroy()
    }

    fun openInFullApp(target: JSONObject) {
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(MainActivity.EXTRA_CHANNEL, channelId)
                .putExtra(MainActivity.EXTRA_TARGET, target.toString())
        )
        // Collapses the bubble
        moveTaskToBack(true)
    }

    override fun onUnhandledBack() {
        moveTaskToBack(true)
    }

    companion object {
        var visibleChannelId: String? = null
            private set
    }
}
