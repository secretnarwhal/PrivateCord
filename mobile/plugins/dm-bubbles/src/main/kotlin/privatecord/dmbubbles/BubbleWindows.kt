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
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import de.robv.android.xposed.XC_MethodHook
import de.robv.android.xposed.XposedBridge
import de.robv.android.xposed.XposedHelpers
import java.lang.ref.WeakReference
import java.lang.reflect.Field

private const val ACTION_BUBBLE = "privatecord.intent.action.BUBBLE"
private const val MAIN_ACTIVITY = "com.discord.main.MainActivity"
private const val SHARE_ACTIVITY = "com.discord.share.ShareActivity"

/**
 * Android has to be able to open several of the bubbles' activity, Discord's share window only exists once.
 * This can't be a `singleTop` one either, as the bubble in front would get the chat of the next one then. Its window
 * would close itself and open that chat outside of the bubbles
 */
private const val DECLARED_ACTIVITY = "com.discord.samsung.SamsungConnectActivity"

/** Has to match `BUBBLE_TEXT` in JS */
private const val BUBBLE_TEXT = "privatecord.dm-bubble"

/** Discord can have to load something after a tap, before it opens it */
private const val TAP_EFFECT_MS = 5000

private val Activity.bubbleChannel
    get() = intent?.takeIf { it.action == ACTION_BUBBLE }?.getStringExtra(Intent.EXTRA_SHORTCUT_ID)

private val Activity.isMain get() = javaClass.name == MAIN_ACTIVITY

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
    private val onChange: () -> Unit,
    private val onKeyboardChange: (height: Double) -> Unit,
) : Application.ActivityLifecycleCallbacks {
    /** The chat whose bubble is in use, null when that's Discord's main window or none */
    @Volatile
    var activeChannel: String? = null
        private set(value) {
            if (field == value) return
            field = value
            onChange()
        }

    /** The same one, but only while its window has the focus. A collapsed bubble can stay active, but nobody reads it */
    @Volatile
    var focusedChannel: String? = null
        private set(value) {
            if (field == value) return
            field = value
            onChange()
        }

    @Volatile
    private var isAppPaused = false

    /** Discord takes a bubble for its main window, so it would see the chat that is open there as visible */
    val isAppVisible get() = activeChannel == null && !isAppPaused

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
            updateFocus()
        }

    private val resumed = mutableSetOf<Activity>()

    /** The window that was resumed last, which is the one that React Native closes to go back */
    private var current: Activity? = null

    @Volatile
    private var lastTouch = -TAP_EFFECT_MS.toLong()

    private val handler = Handler(Looper.getMainLooper())

    /** Discord measures "the" share window, which is the one that was created last */
    private var shareWindow: Field? = null

    private val activityThread = XposedHelpers.callStaticMethod(Class.forName("android.app.ActivityThread"), "currentActivityThread")
    private val original = XposedHelpers.getObjectField(activityThread, "mInstrumentation") as Instrumentation
    private val instrumentation = object : Instrumentation() {
        override fun newActivity(loader: ClassLoader, className: String, intent: Intent?): Activity =
            original.newActivity(loader, if (intent?.action == ACTION_BUBBLE) SHARE_ACTIVITY else className, intent)

        override fun callActivityOnCreate(activity: Activity, state: Bundle?) {
            if (activity.bubbleChannel != null) {
                activity.window.setSoftInputMode(app.packageManager.getActivityInfo(ComponentName(app, SHARE_ACTIVITY), 0).softInputMode)
            }
            original.callActivityOnCreate(activity, state)
        }
    }

    private val touchHooks = XposedBridge.hookAllMethods(Activity::class.java, "dispatchTouchEvent", object : XC_MethodHook() {
        override fun beforeHookedMethod(param: MethodHookParam) {
            if ((param.args[0] as MotionEvent).actionMasked != MotionEvent.ACTION_DOWN) return
            val activity = param.thisObject as Activity
            // The window can get the touch before it gets the focus
            setActive(activity)
            if (activity === activeBubble) lastTouch = SystemClock.uptimeMillis()
        }
    })

    /**
     * Discord adds the keyboard listener of a window that opens to React Native's current window. That can still be another one,
     * which would then hear that its keyboard closed whenever it opens
     */
    private val keyboardHooks = XposedBridge.hookAllMethods(
        XposedHelpers.findClass("com.reactnativekeyboardcontroller.KeyboardControllerViewManager", app.classLoader),
        "setEnabled",
        object : XC_MethodHook() {
            override fun beforeHookedMethod(param: MethodHookParam) {
                val context = (param.args[0] as View).context
                val activity = generateSequence(context) { (it as? ContextWrapper)?.baseContext }.find { it is Activity } ?: return
                param.setObjectExtra("previous", setReactActivity(context, WeakReference(activity)))
            }

            override fun afterHookedMethod(param: MethodHookParam) {
                param.getObjectExtra("previous")?.let { setReactActivity((param.args[0] as View).context, it) }
            }
        }
    )

    init {
        XposedHelpers.setObjectField(activityThread, "mInstrumentation", instrumentation)
        app.registerActivityLifecycleCallbacks(this)
    }

    fun stop() {
        (touchHooks + keyboardHooks).forEach { it.unhook() }
        app.unregisterActivityLifecycleCallbacks(this)
        if (XposedHelpers.getObjectField(activityThread, "mInstrumentation") === instrumentation) {
            XposedHelpers.setObjectField(activityThread, "mInstrumentation", original)
        }
    }

    /** Whether what happens now can be the effect of a tap in a bubble. Discord also opens things by itself, mostly when it starts */
    fun wasTouched() = SystemClock.uptimeMillis() - lastTouch < TAP_EFFECT_MS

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
        if (activity !== current && activity in resumed) original.callActivityOnResume(activity)
        setReactActivity(activity)
    }

    /**
     * Discord watches for drags, which cancel a long press, in React Native's current window only.
     * React Native doesn't change that when a window opens or closes while another one is resumed
     */
    private fun setReactActivity(activity: Activity) {
        val contextClass = XposedHelpers.findClass("com.facebook.react.bridge.ReactContext", app.classLoader)
        generateSequence(activity.findViewById<View>(android.R.id.content)) { (it as? ViewGroup)?.getChildAt(0) }
            .map { it.context }
            .find(contextClass::isInstance)
            ?.let { setReactActivity(it, WeakReference(activity)) }
    }

    /** Returns the reference from before */
    private fun setReactActivity(viewContext: Context, reference: Any): Any? {
        val appContextClass = XposedHelpers.findClass("com.facebook.react.bridge.ReactApplicationContext", app.classLoader)
        val appContext = XposedHelpers.findFirstFieldByExactType(viewContext.javaClass, appContextClass).get(viewContext)
        val previous = XposedHelpers.getObjectField(appContext, "mCurrentActivity")
        XposedHelpers.setObjectField(appContext, "mCurrentActivity", reference)
        return previous
    }

    private fun updateFocus() {
        focusedChannel = activeBubble?.takeIf { it.hasWindowFocus() }?.bubbleChannel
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
            if (hasFocus) setActive(activity) else updateFocus()
        }
        // Bubbles keep their size when the keyboard opens, only their insets change. That causes a layout too
        observer.addOnGlobalLayoutListener {
            if (activity === activeBubble) updateKeyboardHeight()
        }
    }

    override fun onActivityResumed(activity: Activity) {
        resumed += activity
        current = activity
        if (activity.isMain) isAppPaused = false

        val usedBubble = activeBubble?.takeIf { it !== activity && it.hasWindowFocus() }
        if (usedBubble == null) return setActive(activity)
        // The main window can also resume below a bubble that stays in use
        handler.post {
            if (activeBubble === usedBubble) setActive(usedBubble)
        }
    }

    override fun onActivityPaused(activity: Activity) {
        resumed -= activity
        if (activity.isMain) isAppPaused = true
        if (activity !== activeBubble) return
        activeBubble = null
        activeChannel = null

        // React Native would go on with the bubble's window as the current one
        handler.post {
            if (activeBubble == null) resumed.find { it.isMain }?.let(::setActive)
        }
    }

    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
