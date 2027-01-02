/*
 * Vencord, a Discord client mod
 * Copyright (c) 2027 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package privatecord.securechats

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.hardware.Camera
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

private const val PREVIEW_PIXELS = 1280 * 720
private const val PADDING_DP = 24
private const val TEXT_SP = 18f

/** Discord's own scanner only knows login codes. The codes hold private keys, so they don't go to another app and nothing is saved */
@Suppress("DEPRECATION")
class QrScanner(context: Context, private val callJS: (name: String, value: String) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val density = context.resources.displayMetrics.density
    private var dialog: Dialog? = null
    private var label: TextView? = null

    fun open(text: String) {
        main.post {
            if (dialog != null) return@post
            val activity = getActivity() ?: return@post callJS("scan-closed", "There is no window to show the camera in")
            show(activity, text)
        }
    }

    fun update(text: String) {
        main.post { label?.text = text }
    }

    fun close() {
        main.post { dialog?.dismiss() }
    }

    private fun show(activity: Activity, text: String) {
        var error = ""
        val preview = Preview(activity) { error = it; dialog?.dismiss() }
        val padding = (PADDING_DP * density).toInt()
        label = TextView(activity).apply {
            this.text = text
            textSize = TEXT_SP
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setBackgroundColor(0xCC000000.toInt())
            setPadding(padding, padding, padding, padding * 2)
        }
        dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen).apply {
            window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            setContentView(FrameLayout(activity).apply {
                addView(preview.view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT, Gravity.CENTER))
                addView(label, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.BOTTOM))
            })
            setOnDismissListener {
                preview.stop()
                dialog = null
                label = null
                callJS("scan-closed", error)
            }
            show()
        }
    }

    private inner class Preview(private val activity: Activity, private val onError: (String) -> Unit) : SurfaceHolder.Callback {
        val view = SurfaceView(activity).also { it.holder.addCallback(this) }
        private val worker = Executors.newSingleThreadExecutor()
        private val reader = QRCodeReader()
        private var camera: Camera? = null
        private var lastText = ""

        override fun surfaceCreated(holder: SurfaceHolder) {
            try {
                start(holder)
            } catch (_: RuntimeException) {
                stop()
                main.post { onError("The camera couldn't be opened") }
            }
        }

        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

        override fun surfaceDestroyed(holder: SurfaceHolder) = stopCamera()

        fun stop() {
            stopCamera()
            worker.shutdownNow()
        }

        private fun start(holder: SurfaceHolder) {
            val cameraId = (0 until Camera.getNumberOfCameras()).firstOrNull { getInfo(it).facing == Camera.CameraInfo.CAMERA_FACING_BACK } ?: 0
            val opened = Camera.open(cameraId).also { camera = it }
            val parameters = opened.parameters
            val size = parameters.supportedPreviewSizes.minBy { kotlin.math.abs(it.width * it.height - PREVIEW_PIXELS) }
            parameters.setPreviewSize(size.width, size.height)
            listOf(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE, Camera.Parameters.FOCUS_MODE_AUTO)
                .firstOrNull { it in parameters.supportedFocusModes }?.let { parameters.focusMode = it }
            opened.parameters = parameters

            val rotation = getRotation(cameraId)
            opened.setDisplayOrientation(rotation)
            val (width, height) = if (rotation % 180 == 0) size.width to size.height else size.height to size.width
            fit(width, height)

            opened.setPreviewDisplay(holder)
            opened.setOneShotPreviewCallback { bytes, _ -> scan(bytes, size.width, size.height) }
            opened.startPreview()
        }

        private fun stopCamera() {
            camera?.setPreviewCallback(null)
            camera?.release()
            camera = null
        }

        private fun scan(bytes: ByteArray, width: Int, height: Int) {
            try {
                worker.execute {
                    val text = decode(bytes, width, height)
                    main.post {
                        if (text != null && text != lastText) {
                            lastText = text
                            callJS("scanned", text)
                        }
                        camera?.setOneShotPreviewCallback { next, _ -> scan(next, width, height) }
                    }
                }
            } catch (_: RejectedExecutionException) {
                // It was closed
            }
        }

        private fun decode(bytes: ByteArray, width: Int, height: Int): String? {
            val source = PlanarYUVLuminanceSource(bytes, width, height, 0, 0, width, height, false)
            return try {
                reader.decode(BinaryBitmap(HybridBinarizer(source)), mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE))).text
            } catch (_: Exception) {
                // Usually there just is no code in the picture, but some also lead to other errors
                null
            }
        }

        private fun getInfo(cameraId: Int) = Camera.CameraInfo().also { Camera.getCameraInfo(cameraId, it) }

        private fun getRotation(cameraId: Int): Int {
            val degrees = when (activity.windowManager.defaultDisplay.rotation) {
                Surface.ROTATION_90 -> 90
                Surface.ROTATION_180 -> 180
                Surface.ROTATION_270 -> 270
                else -> 0
            }
            val info = getInfo(cameraId)
            return if (info.facing == Camera.CameraInfo.CAMERA_FACING_FRONT) (720 - info.orientation - degrees) % 360 else (info.orientation - degrees + 360) % 360
        }

        /** The picture would be stretched otherwise */
        private fun fit(width: Int, height: Int) {
            val parent = view.parent as FrameLayout
            val scale = minOf(parent.width / width.toFloat(), parent.height / height.toFloat())
            view.layoutParams = FrameLayout.LayoutParams((width * scale).toInt(), (height * scale).toInt(), Gravity.CENTER)
        }
    }
}
