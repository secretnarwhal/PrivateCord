/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.graphics.Color
import org.json.JSONObject

/** Receives what the DMBubbles and MobileLayout plugins send */
object Bridge {
    private val channelIdRegex = Regex("\\d{15,21}")

    fun onMessage(view: DiscordWebView, data: JSONObject) {
        when (data.getString("type")) {
            "ready" -> {
                view.onReady()
                MainActivity.current?.onLoggedIn()
            }
            "settings" -> MainActivity.current?.openBubbleSettings()
            "haptic" -> view.host?.vibrateForLongPress()
            "background" -> view.barColor = Color.rgb(data.getInt("red"), data.getInt("green"), data.getInt("blue"))
            "expand" -> (view.host as? BubbleActivity)?.openInFullApp(data.getJSONObject("target"))
            "read" -> Bubbles.markRead(view.context, channelId(data) ?: return)
            "pop" -> {
                val context = view.host ?: return
                if (Bubbles.canEveryoneBubble(context)) Bubbles.pop(context, conversation(data) ?: return)
                else MainActivity.current?.openBubbleSettings()
            }
            "message" -> {
                val conversation = conversation(data) ?: return
                val isOpen = BubbleActivity.visibleChannelId == conversation.channelId
                    || (MainActivity.isInForeground && data.getBoolean("isSelected"))
                if (isOpen) return

                Bubbles.onMessage(
                    view.context.applicationContext,
                    conversation,
                    data.getString("text"),
                    data.getLong("timestamp"),
                    data.getBoolean("bubble")
                )
            }
        }
    }

    private fun channelId(data: JSONObject) = data.getString("channelId").takeIf(channelIdRegex::matches)

    private fun conversation(data: JSONObject): Conversation? {
        return Conversation(channelId(data) ?: return null, data.getString("name"), data.getString("avatar"))
    }
}
