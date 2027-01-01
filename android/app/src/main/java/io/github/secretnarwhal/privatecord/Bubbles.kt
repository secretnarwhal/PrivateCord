/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.LruCache
import androidx.annotation.StringRes
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.createBitmap
import androidx.core.graphics.drawable.IconCompat
import androidx.core.net.toUri
import org.json.JSONObject
import java.io.IOException
import java.net.URL
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection

data class Conversation(val channelId: String, val name: String, val avatar: String)

/**
 * Android only lets an app create a bubble as part of a conversation notification that is tied to a
 * sharing shortcut, which is why every bubble needs both
 */
object Bubbles {
    private const val CHANNEL = "dms"
    private const val OTHER_CHANNEL = "messages"
    private const val MAX_MESSAGES = 8
    private const val ICON_SIZE = 216
    private val avatarHosts = setOf("discord.com", "cdn.discordapp.com", "media.discordapp.net")

    private class Message(val text: String, val timestamp: Long)

    private val unread = mutableMapOf<String, ArrayDeque<Message>>()
    private val icons = LruCache<String, IconCompat>(32)
    private val executor = Executors.newSingleThreadExecutor()
    private val mainThread = Handler(Looper.getMainLooper())

    fun canEveryoneBubble(context: Context): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled()) return false

        return if (Build.VERSION.SDK_INT >= 31) manager.bubblePreference == NotificationManager.BUBBLE_PREFERENCE_ALL
        else @Suppress("DEPRECATION") manager.areBubblesAllowed()
    }

    fun onMessage(context: Context, conversation: Conversation, text: String, timestamp: Long, bubble: Boolean) {
        val messages = unread.getOrPut(conversation.channelId, ::ArrayDeque)
        messages.addLast(Message(text, timestamp))
        if (messages.size > MAX_MESSAGES) messages.removeFirst()

        withIcon(conversation) { icon ->
            // It may have been read while the avatar was loading
            if (unread[conversation.channelId] === messages) post(context, conversation, icon, messages.toList(), bubble, false)
        }
    }

    /** Opens the bubble right away. Android only allows this while the app is on screen */
    fun pop(context: Context, conversation: Conversation) = withIcon(conversation) { icon ->
        val placeholder = Message(context.getString(R.string.bubble_opened), System.currentTimeMillis())
        post(context, conversation, icon, listOf(placeholder), bubble = true, expand = true)
    }

    /** For servers and group chats, which don't get bubbles */
    fun notify(context: Context, conversation: Conversation, guildId: String, text: String) = withIcon(conversation) { icon ->
        if (!canNotify(context)) return@withIcon
        createChannel(context, OTHER_CHANNEL, R.string.channel_messages)

        val target = JSONObject().put("path", "/channels/$guildId/${conversation.channelId}")
        val openApp = Intent(context, MainActivity::class.java)
            .setAction(Intent.ACTION_VIEW)
            .putExtra(MainActivity.EXTRA_TARGET, target.toString())
        val notification = NotificationCompat.Builder(context, OTHER_CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setLargeIcon(icon.toIcon(context))
            .setColor(context.getColor(R.color.accent))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setContentTitle(conversation.name)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .setContentIntent(
                PendingIntent.getActivity(
                    context,
                    conversation.channelId.hashCode(),
                    openApp,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )
            .build()
        @SuppressLint("MissingPermission") // checked at the top
        NotificationManagerCompat.from(context).notify(conversation.channelId, 0, notification)
    }

    private fun canNotify(context: Context) = Build.VERSION.SDK_INT < 33
        || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun markRead(context: Context, channelId: String) {
        unread.remove(channelId)

        // Cancelling the notification of an active bubble would also close the bubble
        val manager = context.getSystemService(NotificationManager::class.java)
        val active = manager.activeNotifications.find { it.tag == channelId } ?: return
        if (active.notification.flags and Notification.FLAG_BUBBLE == 0) manager.cancel(channelId, active.id)
    }

    @SuppressLint("MissingPermission") // checked at the top
    private fun post(
        context: Context,
        conversation: Conversation,
        icon: IconCompat,
        messages: List<Message>,
        bubble: Boolean,
        expand: Boolean
    ) {
        if (!canNotify(context)) return
        createChannel(context, CHANNEL, R.string.channel_dms)

        val channelId = conversation.channelId
        val requestCode = channelId.hashCode()
        val person = Person.Builder().setKey(channelId).setName(conversation.name).setIcon(icon).setImportant(true).build()
        val openApp = Intent(context, MainActivity::class.java)
            .setAction(Intent.ACTION_VIEW)
            .putExtra(MainActivity.EXTRA_CHANNEL, channelId)

        val shortcut = ShortcutInfoCompat.Builder(context, channelId)
            .setShortLabel(conversation.name)
            .setIcon(icon)
            .setPerson(person)
            .setLongLived(true)
            .setLocusId(LocusIdCompat(channelId))
            .setIntent(openApp)
            .build()
        ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)

        val you = Person.Builder().setName(context.getString(R.string.you)).build()
        val style = NotificationCompat.MessagingStyle(you)
        messages.forEach { style.addMessage(it.text, it.timestamp, person) }

        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(context.getColor(R.color.accent))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setStyle(style)
            .setShortcutInfo(shortcut)
            .setWhen(messages.last().timestamp)
            .setAutoCancel(true)
            .setSilent(expand)
            .setContentIntent(
                PendingIntent.getActivity(
                    context, requestCode, openApp, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )

        if (bubble) {
            val openBubble = Intent(context, BubbleActivity::class.java)
                .setAction(Intent.ACTION_VIEW)
                .setData("privatecord://dm/$channelId".toUri())
            // Android requires bubble intents to be mutable
            val bubbleIntent = PendingIntent.getActivity(
                context,
                requestCode,
                openBubble,
                PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            )
            notification.setBubbleMetadata(
                NotificationCompat.BubbleMetadata.Builder(bubbleIntent, icon)
                    .setDesiredHeight(640)
                    .setAutoExpandBubble(expand)
                    .setSuppressNotification(expand)
                    .build()
            )
        }

        NotificationManagerCompat.from(context).notify(channelId, 0, notification.build())
    }

    private fun createChannel(context: Context, id: String, @StringRes name: Int) {
        val channel = NotificationChannel(id, context.getString(name), NotificationManager.IMPORTANCE_HIGH)
        channel.setAllowBubbles(id == CHANNEL)
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun withIcon(conversation: Conversation, callback: (IconCompat) -> Unit) {
        icons[conversation.avatar]?.let { return callback(it) }

        executor.execute {
            val avatar = try {
                downloadAvatar(conversation.avatar)
            } catch (e: IOException) {
                Log.w("PrivateCord", "Failed to load an avatar", e)
                null
            }
            val icon = IconCompat.createWithAdaptiveBitmap(drawIcon(avatar, conversation.name))
            mainThread.post {
                if (avatar != null) icons.put(conversation.avatar, icon)
                callback(icon)
            }
        }
    }

    private fun downloadAvatar(url: String): Bitmap? {
        val uri = url.toUri()
        if (uri.scheme != "https" || uri.host !in avatarHosts) return null

        val conn = URL(url).openConnection() as HttpsURLConnection
        conn.connectTimeout = 5000
        conn.readTimeout = 5000
        return conn.inputStream.use(BitmapFactory::decodeStream)
    }

    /** Android crops adaptive icons to their inner two thirds, so that is where the avatar goes */
    private fun drawIcon(avatar: Bitmap?, name: String): Bitmap {
        val bitmap = createBitmap(ICON_SIZE, ICON_SIZE)
        val canvas = Canvas(bitmap)
        canvas.drawColor(0xFF5B4BDB.toInt())

        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        if (avatar != null) {
            val inset = ICON_SIZE / 6f
            canvas.drawBitmap(avatar, null, RectF(inset, inset, ICON_SIZE - inset, ICON_SIZE - inset), paint)
        } else {
            paint.color = 0xFFFFFFFF.toInt()
            paint.textSize = ICON_SIZE / 3f
            paint.textAlign = Paint.Align.CENTER
            val initial = name.take(1).uppercase()
            canvas.drawText(initial, ICON_SIZE / 2f, ICON_SIZE / 2f - (paint.ascent() + paint.descent()) / 2, paint)
        }
        return bitmap
    }
}
