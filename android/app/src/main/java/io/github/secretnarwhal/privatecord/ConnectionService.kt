/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/** Stops Android from killing the app, and with it [Session], while it is in the background */
class ConnectionService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_QUIT) {
            stopSelf()
            MainActivity.current?.finishAndRemoveTask()
            Session.stop()
            return START_NOT_STICKY
        }

        try {
            val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
            ServiceCompat.startForeground(this, 1, createNotification(), type)
        } catch (e: IllegalStateException) {
            // Android doesn't always allow restarting in the background. It starts again once the app is opened
            Log.w("PrivateCord", "Not allowed to run in the background", e)
            stopSelf()
            return START_NOT_STICKY
        }

        if (Session.view == null && DiscordWebView.isSupported()) Session.start(this)
        return START_STICKY
    }

    private fun createNotification() = run {
        val channel = NotificationChannel(CHANNEL, getString(R.string.channel_connection), NotificationManager.IMPORTANCE_MIN)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)

        val quit = Intent(this, ConnectionService::class.java).setAction(ACTION_QUIT)
        val open = Intent(this, MainActivity::class.java)
        NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.connection_title))
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .addAction(0, getString(R.string.quit), PendingIntent.getService(this, 0, quit, PendingIntent.FLAG_IMMUTABLE))
            .build()
    }

    private companion object {
        const val CHANNEL = "connection"
        const val ACTION_QUIT = "quit"
    }
}
