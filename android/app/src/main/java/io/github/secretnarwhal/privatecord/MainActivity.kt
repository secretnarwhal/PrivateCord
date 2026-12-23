/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.core.content.edit
import androidx.core.net.toUri
import org.json.JSONObject

class MainActivity : WebActivity() {
    private val notificationLauncher = registerForActivityResult(RequestPermission()) { askForBubbles() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (!DiscordWebView.isSupported()) {
            Toast.makeText(this, R.string.webview_outdated, Toast.LENGTH_LONG).show()
            finish()
            return
        }

        current = this
        show(intent)
        startForegroundService(Intent(this, ConnectionService::class.java))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        show(intent)
    }

    private fun show(intent: Intent) {
        val channelId = intent.getStringExtra(EXTRA_CHANNEL)
        val view = Session.view ?: Session.start(this, channelId)
        if (webView !== view) attach(view)

        val target = intent.getStringExtra(EXTRA_TARGET)?.let(::JSONObject)
            ?: channelId?.let { JSONObject().put("path", "/channels/@me/$it") }
        if (target != null) view.open(target)

        // Don't go there again if the activity gets recreated
        intent.removeExtra(EXTRA_CHANNEL)
        intent.removeExtra(EXTRA_TARGET)
    }

    override fun onResume() {
        super.onResume()
        isInForeground = true
        // The renderer may have died in the background
        if (Session.view != null && webView !== Session.view) attach(Session.view!!)
    }

    override fun onPause() {
        isInForeground = false
        super.onPause()
    }

    override fun onDestroy() {
        // The view itself stays alive in Session, it is what receives new messages
        detach()
        if (current === this) current = null
        super.onDestroy()
    }

    override fun onUnhandledBack() {
        moveTaskToBack(true)
    }

    fun onLoggedIn() {
        val prefs = getSharedPreferences("setup", Context.MODE_PRIVATE)
        if (prefs.getBoolean("done", false)) return
        prefs.edit { putBoolean("done", true) }

        if (Build.VERSION.SDK_INT >= 33) notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        else askForBubbles()
    }

    private fun askForBubbles() {
        if (Bubbles.canEveryoneBubble(this)) return askForBackground()

        AlertDialog.Builder(this)
            .setTitle(R.string.setup_title)
            .setMessage(R.string.setup_message)
            .setPositiveButton(R.string.setup_open) { _, _ ->
                askForBackground()
                openBubbleSettings()
            }
            .setNegativeButton(R.string.setup_later) { _, _ -> askForBackground() }
            .setCancelable(false)
            .show()
    }

    fun openBubbleSettings() {
        startActivity(
            Intent(Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        )
    }

    fun openNotificationSettings() {
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }

    // Without this, Android cuts the connection shortly after the screen turns off
    @SuppressLint("BatteryLife")
    private fun askForBackground() {
        if (getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)) return
        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, "package:$packageName".toUri()))
    }

    companion object {
        const val EXTRA_CHANNEL = "channel"
        const val EXTRA_TARGET = "target"

        @SuppressLint("StaticFieldLeak") // cleared in onDestroy
        var current: MainActivity? = null
            private set

        var isInForeground = false
            private set
    }
}
