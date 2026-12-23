/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.dmbubbles

import android.app.Activity
import android.app.Application
import android.app.Instrumentation
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowInsets
import de.robv.android.xposed.XposedHelpers
import java.lang.ref.WeakReference
import java.lang.reflect.Field

private const val ACTION_BUBBLE = "privatecord.intent.action.BUBBLE"
private const val MAIN_ACTIVITY = "com.discord.main.MainActivity"
private const val SHARE_ACTIVITY = "com.discord.share.ShareActivity"

/** Android has to be able to open several of the bubbles' activity, Discord's share window only exists once */
private const val DECLARED_ACTIVITY = "com.discord.notifications.renderer.IncomingCallActivity"

/** Has to match `BUBBLE_TEXT` in JS */
private const val BUBBLE_TEXT = "privatecord.dm-bubble"

private val Activity.bubbleChannel
    get() = intent?.takeIf { it.action == ACTION_BUBBLE }?.getStringExtra(Intent.EXTRA_SHORTCUT_ID)

internal fun bubbleIntent(context: Context, channelId: String): PendingIntent {
    val intent = Intent(ACTION_BUBBLE, Uri.fromParts("privatecord-bubble", channelId, null))
        .setClassName(context, DECLARED_ACTIVITY)
        .putExtra(Intent.EXTRA_SHORTCUT_ID, channelId)
        .putExtra(Intent.EXTRA_TEXT, BUBBLE_TEXT)
    return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
}

/** Shows Discord's share window in the bubbles, which runs next to its main window. JS replaces the content */
internal class BubbleWindows(
    private val app: Application,
    /** Holds Discord's windows in static fields */
    private val windowRegistry: Class<*>?,
    private val onActiveChange: (channelId: String?) -> Unit,
    private val onKeyboardChange: (height: Double) -> Unit,
) : Application.ActivityLifecycleCallbacks {
    /** The DM whose bubble is in use, null when that's Discord's main window or none */
    @Volatile
    var activeChannel: String? = null
        private set(value) {
            if (field == value) return
            field = value
            onActiveChange(value)
        }

    /** How much of the active bubble the keyboard covers, in dp */
    private var keyboardHeight = 0.0
        set(value) {
            if (field == value) return
            field = value
            onKeyboardChange(value)
        }

    private var activeBubble: Activity? = null
        set(value) {
            field = value
            updateKeyboardHeight()
        }

    private var resumedMain: Activity? = null

    /** Discord measures "the" share window, which is the one that was created last */
    private var shareWindow: Field? = null

    private val activityThread = XposedHelpers.callStaticMethod(Class.forName("android.app.ActivityThread"), "currentActivityThread")
    private val original = XposedHelpers.getObjectField(activityThread, "mInstrumentation") as Instrumentation
    private val instrumentation = object : Instrumentation() {
        override fun newActivity(loader: ClassLoader, className: String, intent: Intent?): Activity =
            original.newActivity(loader, if (intent?.action == ACTION_BUBBLE) SHARE_ACTIVITY else className, intent)

        override fun callActivityOnCreate(activity: Activity, state: Bundle?) {
            if (activity.bubbleChannel != null) {
                activity.setTheme(app.packageManager.getActivityInfo(ComponentName(app, SHARE_ACTIVITY), 0).themeResource)
            }
            original.callActivityOnCreate(activity, state)
        }
    }

    init {
        XposedHelpers.setObjectField(activityThread, "mInstrumentation", instrumentation)
        app.registerActivityLifecycleCallbacks(this)
    }

    fun stop() {
        app.unregisterActivityLifecycleCallbacks(this)
        if (XposedHelpers.getObjectField(activityThread, "mInstrumentation") === instrumentation) {
            XposedHelpers.setObjectField(activityThread, "mInstrumentation", original)
        }
    }

    /** Without a path this opens what the main window shows already */
    fun openApp(path: String?) {
        val intent = if (path == null) Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        else Intent(Intent.ACTION_VIEW, Uri.parse("https://discord.com$path"))
        app.startActivity(intent.setClassName(app, MAIN_ACTIVITY).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun setActive(activity: Activity) {
        val channelId = activity.bubbleChannel
        activeBubble = activity.takeIf { channelId != null }
        if (channelId != null) shareWindow?.set(null, WeakReference(activity))
        activeChannel = channelId
    }

    private fun updateKeyboardHeight() {
        val view = activeBubble?.window?.decorView
        val pixels = view?.rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom ?: 0
        keyboardHeight = if (view == null) 0.0 else pixels / view.resources.displayMetrics.density.toDouble()
    }

    override fun onActivityPostCreated(activity: Activity, state: Bundle?) {
        if (activity.bubbleChannel != null && shareWindow == null) {
            shareWindow = windowRegistry?.declaredFields
                ?.filter { it.type == WeakReference::class.java }
                ?.onEach { it.isAccessible = true }
                ?.find { (it.get(null) as WeakReference<*>?)?.get() === activity }
        }
        // The main window can stay resumed below a bubble, so resuming doesn't say enough
        val observer = activity.window.decorView.viewTreeObserver
        observer.addOnWindowFocusChangeListener { hasFocus ->
            if (hasFocus) setActive(activity)
        }
        // Bubbles keep their size when the keyboard opens, only their insets change. That causes a layout too
        observer.addOnGlobalLayoutListener {
            if (activity === activeBubble) updateKeyboardHeight()
        }
    }

    override fun onActivityResumed(activity: Activity) {
        if (activity.javaClass.name == MAIN_ACTIVITY) resumedMain = activity
        setActive(activity)
    }

    override fun onActivityPaused(activity: Activity) {
        if (activity === resumedMain) resumedMain = null
        if (activity !== activeBubble) return
        activeBubble = null
        activeChannel = null

        // React Native would go on with the bubble's window as the current one
        Handler(Looper.getMainLooper()).post {
            if (activeBubble == null) resumedMain?.let(original::callActivityOnResume)
        }
    }

    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
