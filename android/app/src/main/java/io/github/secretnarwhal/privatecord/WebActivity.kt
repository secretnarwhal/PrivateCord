/*
 * PrivateCord for Android
 * Copyright (c) 2026 secretnarwhal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package io.github.secretnarwhal.privatecord

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageAndVideo
import androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.core.content.FileProvider
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File

/** Shows a [DiscordWebView] and gives it access to things that need an activity */
abstract class WebActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    protected var webView: DiscordWebView? = null

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val fileLauncher = registerForActivityResult(StartActivityForResult()) { result ->
        val clip = result.data?.clipData
        val files = when {
            clip != null -> Array(clip.itemCount) { clip.getItemAt(it).uri }
            else -> FileChooserParams.parseResult(result.resultCode, result.data)
        }
        finishChoosing(files)
    }

    private lateinit var photo: Uri
    private val photoLauncher = registerForActivityResult(TakePicture()) { isTaken ->
        finishChoosing(if (isTaken) arrayOf(photo) else null)
    }
    private val cameraLauncher = registerForActivityResult(RequestPermission()) { isGranted ->
        if (isGranted) takePhoto() else finishChoosing(null)
    }

    private var mediaRequest: PermissionRequest? = null
    private val mediaLauncher = registerForActivityResult(RequestMultiplePermissions()) {
        mediaRequest?.let(::answerMediaRequest)
        mediaRequest = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        enableEdgeToEdge()
        root = FrameLayout(this)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)

        onBackPressedDispatcher.addCallback(this) {
            val view = webView
            if (view == null) onUnhandledBack() else view.handleBack(::onUnhandledBack)
        }
    }

    abstract fun onUnhandledBack()

    fun setBarColor(color: Int) {
        root.setBackgroundColor(color)
        val isLight = ColorUtils.calculateLuminance(color) > 0.5
        WindowCompat.getInsetsController(window, root).run {
            isAppearanceLightStatusBars = isLight
            isAppearanceLightNavigationBars = isLight
        }
    }

    fun vibrateForLongPress() {
        root.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    }

    protected fun attach(view: DiscordWebView) {
        detach()
        (view.parent as? ViewGroup)?.removeView(view)
        view.host = this
        webView = view
        root.addView(view, FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
    }

    protected fun detach() {
        val view = webView ?: return
        webView = null
        // A newer activity may have taken over the view already
        if (view.host === this) {
            root.removeView(view)
            view.host = null
        }
    }

    override fun onDestroy() {
        fileCallback?.onReceiveValue(null)
        mediaRequest?.deny()
        super.onDestroy()
    }

    fun chooseFiles(callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback

        return try {
            val isMedia = params.acceptTypes.run {
                isNotEmpty() && all { it.startsWith("image/") || it.startsWith("video/") }
            }
            val isMultiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
            when {
                params.isCaptureEnabled -> takePhoto()
                isMedia && isMultiple ->
                    fileLauncher.launch(PickMultipleVisualMedia().createIntent(this, PickVisualMediaRequest(ImageAndVideo)))
                else -> fileLauncher.launch(params.createIntent())
            }
            true
        } catch (_: ActivityNotFoundException) {
            fileCallback = null
            false
        }
    }

    private fun finishChoosing(files: Array<Uri>?) {
        fileCallback?.onReceiveValue(files)
        fileCallback = null
    }

    private fun takePhoto() {
        // Since the app asks for the permission, Android wants it to be granted for this as well
        if (!isGranted(Manifest.permission.CAMERA)) return cameraLauncher.launch(Manifest.permission.CAMERA)

        val folder = File(cacheDir, "photos").apply { mkdirs() }
        // Only needed until it is uploaded
        folder.listFiles { it.lastModified() < System.currentTimeMillis() - DAY_MS }?.forEach(File::delete)
        val file = File(folder, "photo-${System.currentTimeMillis()}.jpg")
        photo = FileProvider.getUriForFile(this, "$packageName.photos", file)
        photoLauncher.launch(photo)
    }

    fun requestMedia(request: PermissionRequest) {
        val missing = request.resources.mapNotNull(MEDIA_PERMISSIONS::get).filterNot(::isGranted)
        if (missing.isEmpty()) return answerMediaRequest(request)

        mediaRequest?.deny()
        mediaRequest = request
        mediaLauncher.launch(missing.toTypedArray())
    }

    private fun answerMediaRequest(request: PermissionRequest) {
        val granted = request.resources.filter { MEDIA_PERMISSIONS[it]?.let(::isGranted) == true }
        if (granted.isEmpty()) request.deny() else request.grant(granted.toTypedArray())
    }

    private fun isGranted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private companion object {
        const val DAY_MS = 24 * 60 * 60 * 1000L

        val MEDIA_PERMISSIONS = mapOf(
            PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
            PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA
        )
    }
}
