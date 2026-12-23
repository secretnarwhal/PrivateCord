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
import android.graphics.drawable.Icon
import android.net.Uri
import android.provider.Settings
import de.robv.android.xposed.XC_MethodHook
import de.robv.android.xposed.XposedBridge
import java.net.URL

// How Discord posts messages: one notification for each chat, whose shortcut is the ID of the channel
private const val TAG_PREFIX = "MESSAGE_CREATE"
private const val DM_CHANNEL = "directMessages"
private const val CONVERSATION = "android.shortcut.conversation"
private const val SHARE_TARGET = "com.discord.intent.category.DIRECT_SHARE_TARGET"

/** Masks can cut off everything around the inner two thirds of an adaptive icon */
private const val ICON_SIZE = 216
private const val AVATAR_SIZE = ICON_SIZE * 2 / 3

/** Android limits this to the space that it has */
private const val MAX_HEIGHT_DP = 10_000

internal class BubbleNotifications(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    // Small methods can be inlined into Discord, so this also hooks what they call
    private val hooks = listOf("notify", "notifyAsUser").flatMap { name ->
        hookAll(name) { param ->
            val index = param.args.indexOfFirst { it is Notification }
            val tag = param.args.firstOrNull() as? String ?: return@hookAll
            param.args[index] = withBubble(tag, param.args[index] as Notification)
        }
    } + listOf("cancel", "cancelAsUser").flatMap { name ->
        hookAll(name) { param ->
            val tag = param.args.firstOrNull() as? String ?: return@hookAll
            if (tag.startsWith(TAG_PREFIX) && markAsRead(tag)) param.result = null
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
    fun open(channelId: String, name: String, avatarUrl: String): Boolean {
        if (!isAllowed(channelId)) return false

        val active = getActive(TAG_PREFIX + channelId)
        val avatar = active?.getLargeIcon()?.let(::toBitmap) ?: URL(avatarUrl).openStream().use(BitmapFactory::decodeStream)
        val icon = toBubbleIcon(avatar)
        val builder = active?.let { Notification.Builder.recoverBuilder(context, it) }
            ?: createConversation(channelId, Person.Builder().setName(name).setIcon(icon).build(), avatar)

        val bubble = createMetadata(channelId, icon).setAutoExpandBubble(true).setSuppressNotification(true).build()
        manager.notify(TAG_PREFIX + channelId, 0, builder.setOnlyAlertOnce(true).setBubbleMetadata(bubble).build())
        return true
    }

    private fun createConversation(channelId: String, person: Person, avatar: Bitmap): Notification.Builder {
        val shortcuts = context.getSystemService(ShortcutManager::class.java)
        val known = shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_DYNAMIC or ShortcutManager.FLAG_MATCH_CACHED)
        if (known.none { it.id == channelId }) {
            shortcuts.pushDynamicShortcut(
                ShortcutInfo.Builder(context, channelId)
                    .setShortLabel(person.name!!)
                    .setIcon(person.icon)
                    .setPerson(person)
                    .setLongLived(true)
                    .setCategories(setOf(CONVERSATION, SHARE_TARGET))
                    .setIntent(
                        Intent(Intent.ACTION_VIEW, Uri.parse("https://discord.com/channels/@me/$channelId"))
                            .setPackage(context.packageName)
                    )
                    .build()
            )
        }
        return Notification.Builder(context, DM_CHANNEL)
            .setSmallIcon(context.applicationInfo.icon)
            .setLargeIcon(avatar)
            .setShortcutId(channelId)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setStyle(MessagingStyle(person).addMessage("Chat bubble", System.currentTimeMillis(), person))
            // Doesn't make a sound
            .setGroup(TAG_PREFIX)
            .setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
    }

    private fun getActive(tag: String) = manager.activeNotifications.find { it.tag == tag }?.notification

    private fun createMetadata(channelId: String, icon: Icon) =
        BubbleMetadata.Builder(bubbleIntent(context, channelId), icon).setDesiredHeight(MAX_HEIGHT_DP)

    private fun withBubble(tag: String, notification: Notification): Notification {
        val channelId = notification.shortcutId
        val isDM = channelId != null && tag == TAG_PREFIX + channelId &&
            !notification.extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION)
        val avatar = notification.getLargeIcon()
        if (!isDM || avatar == null || notification.bubbleMetadata != null) return notification

        return Notification.Builder.recoverBuilder(context, notification)
            .setBubbleMetadata(createMetadata(channelId, toBubbleIcon(toBitmap(avatar))).build())
            .build()
    }

    /** Discord removes the notifications of chats that were read. That would also close the bubble, so this only hides them */
    private fun markAsRead(tag: String): Boolean {
        val notification = getActive(tag) ?: return false
        val bubble = notification.bubbleMetadata ?: return false
        if (notification.flags and Notification.FLAG_BUBBLE == 0) return false
        if (bubble.isNotificationSuppressed) return true

        val builder = Notification.Builder.recoverBuilder(context, notification)
        // Discord adds new messages to the ones that are still there
        (builder.style as? MessagingStyle)?.let { style ->
            val latest = style.messages.lastOrNull()
            builder.setStyle(MessagingStyle(style.user).also { if (latest != null) it.addMessage(latest) })
        }
        manager.notify(
            tag, 0,
            builder.setOnlyAlertOnce(true)
                .setBubbleMetadata(createMetadata(notification.shortcutId, bubble.icon!!).setSuppressNotification(true).build())
                .build()
        )
        return true
    }

    private fun toBitmap(icon: Icon): Bitmap {
        val drawable = icon.loadDrawable(context)!!
        val bitmap = Bitmap.createBitmap(AVATAR_SIZE, AVATAR_SIZE, Bitmap.Config.ARGB_8888)
        drawable.setBounds(0, 0, AVATAR_SIZE, AVATAR_SIZE)
        drawable.draw(Canvas(bitmap))
        return bitmap
    }

    private fun toBubbleIcon(avatar: Bitmap): Icon {
        val bitmap = Bitmap.createBitmap(ICON_SIZE, ICON_SIZE, Bitmap.Config.ARGB_8888)
        val margin = (ICON_SIZE - AVATAR_SIZE) / 2f
        Canvas(bitmap).drawBitmap(Bitmap.createScaledBitmap(avatar, AVATAR_SIZE, AVATAR_SIZE, true), margin, margin, null)
        return Icon.createWithAdaptiveBitmap(bitmap)
    }
}
