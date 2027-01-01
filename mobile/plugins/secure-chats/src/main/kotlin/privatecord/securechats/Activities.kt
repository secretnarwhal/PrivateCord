/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.securechats

import android.app.Activity
import android.content.Intent
import android.os.Handler
import android.os.Looper
import de.robv.android.xposed.XC_MethodHook
import de.robv.android.xposed.XposedBridge
import de.robv.android.xposed.XposedHelpers
import privatecord.encryption.readUpTo

private const val PICK_FILE = 0x5643

/** The one on the screen */
fun getActivity(): Activity? {
    val thread = XposedHelpers.callStaticMethod(Class.forName("android.app.ActivityThread"), "currentActivityThread")
    return (XposedHelpers.getObjectField(thread, "mActivities") as Map<*, *>).values.filterNotNull()
        .filter { !XposedHelpers.getBooleanField(it, "paused") }
        .firstNotNullOfOrNull { XposedHelpers.getObjectField(it, "activity") as? Activity }
}

/** Android's file picker. [onPicked] gets null if nothing was picked, and nothing in it if the file can't be read */
class FilePicker(private val maxBytes: Int, private val onPicked: (ByteArray?) -> Unit) {
    private var hooks: Set<XC_MethodHook.Unhook> = emptySet()

    fun open() {
        Handler(Looper.getMainLooper()).post {
            val activity = getActivity() ?: return@post onPicked(null)
            stop()
            hooks = XposedBridge.hookAllMethods(Activity::class.java, "dispatchActivityResult", object : XC_MethodHook() {
                override fun beforeHookedMethod(param: MethodHookParam) {
                    if (PICK_FILE !in param.args) return
                    param.result = null
                    stop()
                    onPicked(param.args.filterIsInstance<Intent>().firstOrNull()?.data?.let { uri ->
                        runCatching { activity.contentResolver.openInputStream(uri)!!.use { it.readUpTo(maxBytes) } }.getOrDefault(ByteArray(0))
                    })
                }
            })
            activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK_FILE)
        }
    }

    private fun stop() {
        hooks.forEach { it.unhook() }
        hooks = emptySet()
    }
}
