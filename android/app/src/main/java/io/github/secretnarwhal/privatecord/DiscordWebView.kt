/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.net.toUri
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.roundToInt

private const val TAG = "PrivateCord"
private const val ORIGIN = "https://discord.com"

/** Discord's website with PrivateCord injected. It can outlive the activity that shows it, see [host] */
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
class DiscordWebView(context: Context, bubbleChannelId: String? = null) : WebView(MutableContextWrapper(context.applicationContext)) {
    var host: WebActivity? = null
        set(value) {
            field = value
            (context as MutableContextWrapper).baseContext = value ?: context.applicationContext
            value?.setBarColor(barColor)
        }

    /** Color behind the status & navigation bar */
    var barColor = context.getColor(R.color.background)
        set(value) {
            field = value
            host?.setBarColor(value)
        }

    var usesInAppBrowser = true

    var onRendererGone: () -> Unit = {}

    private var isReady = false
    private var pendingTarget: JSONObject? = null

    init {
        setBackgroundColor(barColor)
        // The MobileLayout plugin handles long presses
        isHapticFeedbackEnabled = false

        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mediaPlaybackRequiresUserGesture = false
        setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, false)

        webViewClient = Client()
        webChromeClient = Chrome()

        val origins = setOf(ORIGIN)
        WebViewCompat.addWebMessageListener(this, "PrivateCordAndroid", origins) { _, message, _, isMainFrame, _ ->
            if (isMainFrame) message.data?.let { Bridge.onMessage(this, JSONObject(it)) }
        }
        WebViewCompat.addDocumentStartJavaScript(this, buildScript(bubbleChannelId), origins)
    }

    /** On top of the text size that is set for all of Android */
    fun setZoom(percent: Int) {
        settings.textZoom = (percent.coerceIn(50, 200) * resources.configuration.fontScale).roundToInt()
    }

    fun openHome() = loadUrl("$ORIGIN/channels/@me")

    fun openChannel(channelId: String) = loadUrl("$ORIGIN/channels/@me/$channelId")

    /** Goes somewhere without reloading. See app.js for what [target] can contain */
    fun open(target: JSONObject) {
        if (isReady) evaluateJavascript("__privatecord.open($target)", null)
        else pendingTarget = target
    }

    fun onReady() {
        isReady = true
        pendingTarget?.let(::open)
        pendingTarget = null
    }

    fun handleBack(onUnhandled: () -> Unit) = evaluateJavascript("window.__privatecord?.onBack?.() ?? false") {
        if (it != "true") onUnhandled()
    }

    private fun buildScript(bubbleChannelId: String?): String {
        val info = JSONObject()
            .put("bubble", bubbleChannelId ?: JSONObject.NULL)
            .put("css", readAsset("browser.css"))

        return "window.__privatecord = $info;\n${readAsset("browser.js")}\n${readAsset("app.js")}"
    }

    private fun readAsset(name: String) = context.assets.open(name).bufferedReader().use { it.readText() }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            if (!request.isForMainFrame || url.toString().startsWith("$ORIGIN/")) return false

            if (url.scheme == "https" || url.scheme == "http") openExternally(url)
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            val isPage = request.isForMainFrame && url.toString().startsWith("$ORIGIN/")
            val isGithubTheme = url.host == "raw.githubusercontent.com" && url.path.orEmpty().endsWith(".css")
            if (request.method != "GET" || (!isPage && !isGithubTheme)) return null

            return try {
                fetchPatched(request, if (isGithubTheme) "text/css" else null)
            } catch (e: IOException) {
                Log.w(TAG, "Falling back to an unpatched request for $url", e)
                null
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w(TAG, "Renderer gone, crashed: ${detail.didCrash()}")
            onRendererGone()
            return true
        }
    }

    /**
     * Same header changes as the browser extension: drops the CSP so that plugins & themes can reach
     * their own servers, and fixes the content type of css files hosted on GitHub
     */
    private fun fetchPatched(request: WebResourceRequest, contentType: String?): WebResourceResponse? {
        val url = request.url.toString()
        val cookies = CookieManager.getInstance()

        val conn = URL(url).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = false
        conn.connectTimeout = 15_000
        conn.readTimeout = 15_000
        request.requestHeaders
            .filterKeys { !it.equals("Accept-Encoding", true) }
            .forEach { (name, value) -> conn.setRequestProperty(name, value) }
        cookies.getCookie(url)?.let { conn.setRequestProperty("Cookie", it) }

        // Let the WebView deal with redirects and Cloudflare checks by itself
        if (conn.responseCode != 200) {
            conn.disconnect()
            return null
        }

        val headers = mutableMapOf<String, String>()
        for ((name, values) in conn.headerFields) {
            when (name?.lowercase()) {
                null, "content-security-policy", "content-security-policy-report-only", "content-type" -> {}
                "set-cookie" -> values.forEach { cookies.setCookie(url, it) }
                else -> headers[name] = values.joinToString(", ")
            }
        }

        val mimeType = contentType ?: conn.contentType?.substringBefore(';') ?: "text/html"
        return WebResourceResponse(mimeType, "utf-8", 200, "OK", headers, conn.inputStream)
    }

    private fun openExternally(url: Uri) {
        val intent = Intent(Intent.ACTION_VIEW, url)
        // Browsers open as a part of this app if this is there, see https://developer.chrome.com/docs/android/custom-tabs
        if (usesInAppBrowser && host != null) {
            intent.putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
        } else {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        try {
            context.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams) =
            host?.chooseFiles(callback, params) ?: false

        override fun onPermissionRequest(request: PermissionRequest) {
            val activity = host
            if (activity == null || request.origin.host != ORIGIN.toUri().host) request.deny()
            else activity.requestMedia(request)
        }

        override fun onConsoleMessage(message: ConsoleMessage): Boolean {
            if (BuildConfig.DEBUG) Log.d(TAG, "[js] ${message.message()} (${message.sourceId()}:${message.lineNumber()})")
            return true
        }
    }

    companion object {
        fun isSupported() = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
            && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
    }
}
