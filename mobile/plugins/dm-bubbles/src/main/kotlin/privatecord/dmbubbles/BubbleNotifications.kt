/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.dmbubbles

import android.app.Notification
import android.app.Notification.BubbleMetadata
import android.app.Notification.MessagingStyle
import android.app.NotificationManager
import android.app.Person
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import de.robv.android.xposed.XC_MethodHook
import de.robv.android.xposed.XposedBridge
import java.net.URL
import kotlin.math.max
import kotlin.math.min

// How Discord posts messages: one notification for each chat, whose shortcut is the ID of the channel
private const val TAG_PREFIX = "MESSAGE_CREATE"
private const val DM_CHANNEL = "directMessages"
private const val CONVERSATION = "android.shortcut.conversation"
private const val SHARE_TARGET = "com.discord.intent.category.DIRECT_SHARE_TARGET"

// Discord builds its next notification from the one that is still there, including these
private const val MESSAGE_IDS = "messageIds"
private const val LATEST_MESSAGE_ID = "latestMessageId"
private const val UNREAD_COUNT = "privatecord.unreadCount"
private const val COUNTED_ID = "privatecord.countedId"

private const val DISCORD_EPOCH = 1_420_070_400_000

/** Masks can cut off everything around the inner two thirds of an adaptive icon */
private const val ICON_SIZE = 216
private const val AVATAR_SIZE = ICON_SIZE * 2 / 3

// Android has its dot and the app's icon in the corners of one side, so the number is in the middle at the top
private const val BADGE_COLOR = 0xFFDA373C.toInt()
private const val BADGE_RADIUS = AVATAR_SIZE * 0.2f
private const val BADGE_Y = (ICON_SIZE - AVATAR_SIZE) / 2f + AVATAR_SIZE * 0.21f

/** Android limits this to the space that it has */
private const val MAX_HEIGHT_DP = 10_000

/** [avatar] is a URL, or the name of a drawable of Discord */
internal class Chat(val id: String, val name: String, val avatar: String, val isGroup: Boolean)

internal class BubbleNotifications(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val shortcuts = context.getSystemService(ShortcutManager::class.java)

    /** Posting goes through more than one of the hooked methods */
    private val prepared = ThreadLocal<Notification>()

    // Small methods can be inlined into Discord, so this also hooks what they call
    private val hooks = listOf("notify", "notifyAsUser").flatMap { name ->
        hookAll(name) { param ->
            val index = param.args.indexOfFirst { it is Notification }
            val tag = param.args.firstOrNull() as? String ?: return@hookAll
            val notification = param.args[index] as Notification
            if (notification !== prepared.get() && isPrivateChat(tag, notification)) param.args[index] = withBubble(notification)
        }
    } + listOf("cancel", "cancelAsUser").flatMap { name ->
        hookAll(name) { param ->
            val tag = param.args.firstOrNull() as? String ?: return@hookAll
            if (tag.startsWith(TAG_PREFIX) && keepBubble(tag)) param.result = null
        }
    }

    private fun hookAll(name: String, before: (XC_MethodHook.MethodHookParam) -> Unit) =
        XposedBridge.hookAllMethods(NotificationManager::class.java, name, object : XC_MethodHook() {
            override fun beforeHookedMethod(param: MethodHookParam) = before(param)
        })

    fun stop() = hooks.forEach { it.unhook() }

    fun areAllowed() = manager.areNotificationsEnabled() && manager.areBubblesEnabled() &&
        manager.bubblePreference == NotificationManager.BUBBLE_PREFERENCE_ALL

    private fun isAllowed(channelId: String) = areAllowed() ||
        manager.areNotificationsEnabled() && manager.areBubblesEnabled() &&
        manager.bubblePreference == NotificationManager.BUBBLE_PREFERENCE_SELECTED &&
        manager.getNotificationChannel(DM_CHANNEL, channelId)?.canBubble() == true

    fun openSettings() = context.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )

    /** Returns false if the user has to allow bubbles first */
    fun open(chat: Chat): Boolean {
        if (!isAllowed(chat.id)) return false

        val builder = getConversation(chat).setOnlyAlertOnce(true)
        post(chat.id, prepare(chat.id, builder, unread = 0, getActive(TAG_PREFIX + chat.id)?.extras?.getLongArray(MESSAGE_IDS), isExpanded = true))
        return true
    }

    /** Discord shows messages itself while it's open, so this only adds them to the bubble */
    @Synchronized
    fun receive(chat: Chat, messageId: Long, senderName: String, text: String) {
        if (!isAllowed(chat.id)) return
        val active = getActive(TAG_PREFIX + chat.id)
        val ids = active?.extras?.getLongArray(MESSAGE_IDS) ?: longArrayOf()
        if (messageId in ids) return

        val builder = getConversation(chat).setOnlyAlertOnce(true)
        val messages = (builder.style as MessagingStyle).messages
        // Discord's own have an avatar. The name can be another one there, but that only matters in groups
        val sender = messages.mapNotNull { it.senderPerson }.lastOrNull { !chat.isGroup || it.name == senderName }
            ?: Person.Builder().setName(senderName).build()
        val message = MessagingStyle.Message(text, (messageId shr 22) + DISCORD_EPOCH, sender)
        val unread = active?.extras?.getInt(UNREAD_COUNT) ?: 0
        val shownUnread = minOf(unread, ids.size, MessagingStyle.MAXIMUM_RETAINED_MESSAGES - 1)
        setMessages(builder, messages.takeLast(shownUnread) + message)

        val isHidden = active == null || active.bubbleMetadata?.isNotificationSuppressed == true
        val notification = prepare(chat.id, builder, unread + 1, (ids.takeLast(shownUnread) + messageId).toLongArray(), isHidden)
        notification.extras.putLong(LATEST_MESSAGE_ID, messageId)
        post(chat.id, notification)
    }

    /** Messages can arrive here before Discord's JS part knows them, so this gets the last one that was read */
    fun markAsRead(channelId: String, messageId: Long) {
        val active = getActive(TAG_PREFIX + channelId) ?: return
        // Goes through the hook, which keeps the bubble
        if (active.extras.getLong(COUNTED_ID) <= messageId) manager.cancel(TAG_PREFIX + channelId, 0)
    }

    private fun post(channelId: String, notification: Notification) {
        prepared.set(notification)
        manager.notify(TAG_PREFIX + channelId, 0, notification)
    }

    private fun getConversation(chat: Chat): Notification.Builder {
        val active = getActive(TAG_PREFIX + chat.id)
        if (active?.getLargeIcon() != null) return Notification.Builder.recoverBuilder(context, active)
        return createConversation(chat, loadAvatar(chat.avatar))
    }

    private fun loadAvatar(avatar: String): Bitmap {
        if ("://" in avatar) return URL(avatar).openStream().use(BitmapFactory::decodeStream)
        val resources = context.resources
        // Valenced renames the app, but not necessarily its resources
        val resourcePackage = resources.getResourcePackageName(context.applicationInfo.icon)
        return BitmapFactory.decodeResource(resources, resources.getIdentifier(avatar, "drawable", resourcePackage))
    }

    private fun getShortcut(channelId: String) =
        shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_DYNAMIC or ShortcutManager.FLAG_MATCH_CACHED).find { it.id == channelId }

    private fun createConversation(chat: Chat, avatar: Bitmap): Notification.Builder {
        val person = Person.Builder().setName(chat.name).setIcon(toBubbleIcon(avatar)).build()
        if (getShortcut(chat.id) == null) {
            shortcuts.pushDynamicShortcut(
                ShortcutInfo.Builder(context, chat.id)
                    .setShortLabel(chat.name)
                    .setIcon(person.icon)
                    .setPerson(person)
                    .setLongLived(true)
                    .setCategories(setOf(CONVERSATION, SHARE_TARGET))
                    .setIntent(
                        Intent(Intent.ACTION_VIEW, Uri.parse("https://discord.com/channels/@me/${chat.id}"))
                            .setPackage(context.packageName)
                    )
                    .build()
            )
        }
        val style = MessagingStyle(person).addMessage("Chat bubble", System.currentTimeMillis(), person)
        if (chat.isGroup) style.setConversationTitle(chat.name).setGroupConversation(true)
        val builder = Notification.Builder(context, DM_CHANNEL)
            .setSmallIcon(context.applicationInfo.icon)
            .setLargeIcon(avatar)
            .setShortcutId(chat.id)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setStyle(style)
        // Doesn't make a sound. Older versions of Android don't show a bubble then
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            builder.setGroup(TAG_PREFIX).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
        }
        return builder
    }

    private fun getActive(tag: String) = manager.activeNotifications.find { it.tag == tag }?.notification

    private fun isPrivateChat(tag: String, notification: Notification): Boolean {
        val channelId = notification.shortcutId
        return channelId != null && tag == TAG_PREFIX + channelId && notification.getLargeIcon() != null &&
            (!notification.extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION) || isGroup(channelId, notification))
    }

    /** The channels of servers are group conversations as well, but their links have the ID of the server */
    private fun isGroup(channelId: String, notification: Notification) =
        notification.channelId == DM_CHANNEL || "/@me/" in getShortcut(channelId)?.intent?.dataString.orEmpty()

    private fun withBubble(notification: Notification): Notification {
        val builder = Notification.Builder.recoverBuilder(context, notification)
        // The one from before can be from `createConversation`, but Discord's own make a sound
        if (notification.group == TAG_PREFIX) builder.setGroup(null).setGroupAlertBehavior(Notification.GROUP_ALERT_ALL)
        return prepare(notification.shortcutId, builder, countUnread(notification.extras), notification.extras.getLongArray(MESSAGE_IDS))
            .also(prepared::set)
    }

    private fun prepare(
        channelId: String,
        builder: Notification.Builder,
        unread: Int,
        ids: LongArray?,
        isHidden: Boolean = unread == 0,
        isExpanded: Boolean = false
    ): Notification {
        val icon = toBubbleIcon(toBitmap(builder.build().getLargeIcon()), unread)
        val bubble = BubbleMetadata.Builder(bubbleIntent(context, channelId), icon)
            .setDesiredHeight(MAX_HEIGHT_DP)
            .setAutoExpandBubble(isExpanded)
            .setSuppressNotification(isHidden)
            .build()
        val notification = builder.setBubbleMetadata(bubble).build()

        // The builder doesn't replace the ones that a notification has already
        val extras = notification.extras
        extras.putInt(UNREAD_COUNT, unread)
        if (ids != null) {
            extras.putLongArray(MESSAGE_IDS, ids)
            extras.putLong(COUNTED_ID, max(extras.getLong(COUNTED_ID), ids.maxOrNull() ?: 0))
        }
        return notification
    }

    /** Discord only keeps the last few messages, so this adds the new ones to those that were counted before */
    private fun countUnread(extras: Bundle): Int {
        val ids = extras.getLongArray(MESSAGE_IDS) ?: return 1
        val known = extras.getInt(UNREAD_COUNT)
        val added = ids.count { it > extras.getLong(COUNTED_ID) }
        return if (added > 0) known + added else min(known, ids.size)
    }

    private fun setMessages(builder: Notification.Builder, messages: List<MessagingStyle.Message>) {
        val old = builder.style as MessagingStyle
        val style = MessagingStyle(old.user).setConversationTitle(old.conversationTitle).setGroupConversation(old.isGroupConversation)
        messages.forEach(style::addMessage)
        builder.setStyle(style)
    }

    /** Discord removes the notifications of chats that were read. That would also close the bubble, so this only hides them */
    private fun keepBubble(tag: String): Boolean {
        val notification = getActive(tag) ?: return false
        val bubble = notification.bubbleMetadata ?: return false
        if (notification.flags and Notification.FLAG_BUBBLE == 0) return false
        if (bubble.isNotificationSuppressed && notification.extras.getInt(UNREAD_COUNT) == 0) return true

        val builder = Notification.Builder.recoverBuilder(context, notification).setOnlyAlertOnce(true)
        // Discord adds new messages to the ones that are still there
        (builder.style as? MessagingStyle)?.let { setMessages(builder, it.messages.takeLast(1)) }
        val ids = notification.extras.getLongArray(MESSAGE_IDS)?.takeLast(1)?.toLongArray()
        post(notification.shortcutId, prepare(notification.shortcutId, builder, unread = 0, ids))
        return true
    }

    private fun toBitmap(icon: Icon): Bitmap {
        val drawable = icon.loadDrawable(context)!!
        val bitmap = Bitmap.createBitmap(AVATAR_SIZE, AVATAR_SIZE, Bitmap.Config.ARGB_8888)
        drawable.setBounds(0, 0, AVATAR_SIZE, AVATAR_SIZE)
        drawable.draw(Canvas(bitmap))
        return bitmap
    }

    private fun toBubbleIcon(avatar: Bitmap, unread: Int = 0): Icon {
        val bitmap = Bitmap.createBitmap(ICON_SIZE, ICON_SIZE, Bitmap.Config.ARGB_8888)
        val margin = (ICON_SIZE - AVATAR_SIZE) / 2f
        val canvas = Canvas(bitmap)
        canvas.drawBitmap(Bitmap.createScaledBitmap(avatar, AVATAR_SIZE, AVATAR_SIZE, true), margin, margin, null)
        if (unread > 0) drawBadge(canvas, if (unread > 99) "99+" else unread.toString())
        return Icon.createWithAdaptiveBitmap(bitmap)
    }

    private fun drawBadge(canvas: Canvas, text: String) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = BADGE_COLOR }
        canvas.drawCircle(ICON_SIZE / 2f, BADGE_Y, BADGE_RADIUS, paint)

        paint.color = Color.WHITE
        paint.typeface = Typeface.DEFAULT_BOLD
        paint.textAlign = Paint.Align.CENTER
        paint.textSize = BADGE_RADIUS * if (text.length == 1) 1.45f else if (text.length == 2) 1.25f else 0.9f
        canvas.drawText(text, ICON_SIZE / 2f, BADGE_Y - (paint.ascent() + paint.descent()) / 2, paint)
    }
}
