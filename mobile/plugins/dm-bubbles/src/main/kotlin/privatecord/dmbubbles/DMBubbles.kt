/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

@file:JvmName("DMBubbles")

package privatecord.dmbubbles

import android.app.Application
import android.content.Context
import android.os.Build
import app.valenced.plugins.plugin
import app.valenced.xposed.api.callJSMethod
import app.valenced.xposed.api.registerNativeAsyncMethod
import app.valenced.xposed.api.registerNativeMethod
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

@Suppress("unused")
val dmBubbles = plugin {
    var stop: (() -> Unit)? = null

    start {
        registerNativeMethod("privatecord.dm-bubbles.is-supported") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.S }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return@start

        val windowRegistry = dexFinder.findMethod {
            matcher {
                paramTypes("java.lang.String")
                returnType("android.app.Activity")
                usingEqStrings("main", "share")
            }
        }?.declaringClass

        var isJSReady = false
        fun callJS(name: String, value: Any?) {
            if (isJSReady) suspend { callJSMethod("privatecord.dm-bubbles.$name", listOf(value)) }
                .startCoroutine(Continuation(EmptyCoroutineContext) {})
        }
        withAppContext { context: Context ->
            val windows = BubbleWindows(
                context as Application,
                windowRegistry,
                onChange = { callJS("windows-changed", null) },
                onKeyboardChange = { callJS("keyboard-changed", it) },
            )
            val notifications = BubbleNotifications(context)
            stop = {
                notifications.stop()
                windows.stop()
            }

            registerNativeMethod("privatecord.dm-bubbles.get-active") {
                isJSReady = true
                windows.activeChannel
            }
            registerNativeMethod("privatecord.dm-bubbles.get-focused") { windows.focusedChannel }
            registerNativeMethod("privatecord.dm-bubbles.is-app-visible") { windows.isAppVisible }
            registerNativeMethod("privatecord.dm-bubbles.was-touched") { windows.wasTouched() }
            registerNativeMethod("privatecord.dm-bubbles.are-allowed") { notifications.areAllowed() }
            registerNativeMethod("privatecord.dm-bubbles.open-settings") { notifications.openSettings() }
            registerNativeMethod("privatecord.dm-bubbles.open-app") { (path) -> windows.openApp(path as String?) }
            registerNativeAsyncMethod("privatecord.dm-bubbles.open") { (channelId, name, avatarUrl) ->
                notifications.open(channelId as String, name as String, avatarUrl as String)
            }
            registerNativeAsyncMethod("privatecord.dm-bubbles.receive") { (channelId, name, avatarUrl, messageId, text) ->
                notifications.receive(channelId as String, name as String, avatarUrl as String, (messageId as String).toLong(), text as String)
            }
            registerNativeAsyncMethod("privatecord.dm-bubbles.mark-as-read") { (channelId, messageId) ->
                notifications.markAsRead(channelId as String, (messageId as String).toLong())
            }
        }
    }

    stop { stop?.invoke() }
}
