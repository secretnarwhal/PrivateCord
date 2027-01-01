/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.content.Intent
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
            "notificationSettings" -> MainActivity.current?.openNotificationSettings()
            "preferences" -> {
                view.setZoom(data.getInt("zoom"))
                view.usesInAppBrowser = data.getBoolean("usesInAppBrowser")
            }
            "share" -> {
                val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, data.getString("text"))
                view.host?.startActivity(Intent.createChooser(intent, null))
            }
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
                val isBubble = data.getBoolean("bubble")
                // Shown inside of the app instead
                if (isOpen || (MainActivity.isInForeground && !isBubble)) return

                Bubbles.onMessage(
                    view.context.applicationContext,
                    conversation,
                    data.getString("text"),
                    data.getLong("timestamp"),
                    isBubble
                )
            }
            "notification" -> {
                val conversation = conversation(data) ?: return
                val guildId = data.getString("guildId").takeIf { it == "@me" || channelIdRegex.matches(it) } ?: return
                Bubbles.notify(view.context.applicationContext, conversation, guildId, data.getString("text"))
            }
        }
    }

    private fun channelId(data: JSONObject) = data.getString("channelId").takeIf(channelIdRegex::matches)

    private fun conversation(data: JSONObject): Conversation? {
        return Conversation(channelId(data) ?: return null, data.getString("name"), data.getString("avatar"))
    }
}
