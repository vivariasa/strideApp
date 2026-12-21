package dev.stride.cast

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Tiny status/launcher screen. The real work is the background service; this is
 * here so the app has a Fire TV home-screen tile, shows whether the overlay
 * permission is granted, and offers a test card.
 */
class MainActivity : Activity() {

    @SuppressLint("SetTextI18n")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#050b1f"))
            setPadding(96, 72, 96, 72)
            gravity = Gravity.CENTER
        }

        fun label(text: String, size: Float, color: String) = TextView(this).apply {
            this.text = text
            textSize = size
            setTextColor(Color.parseColor(color))
            setPadding(0, 14, 0, 14)
            gravity = Gravity.CENTER
        }

        fun button(text: String, onClick: () -> Unit) = Button(this).apply {
            this.text = text
            isFocusable = true
            setOnClickListener { onClick() }
        }

        root.addView(label("STRIDE CAST", 36f, "#39e0ff"))

        val overlayOk = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this)
        root.addView(label(
            if (overlayOk) "Overlay permission: granted" else "Overlay permission: NOT granted",
            18f, if (overlayOk) "#5dff9b" else "#ff5c7a"))

        if (!overlayOk) {
            root.addView(button("Grant overlay permission") {
                try {
                    startActivity(Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:$packageName")))
                } catch (_: Exception) {}
            })
        }

        root.addView(button("Show test card") {
            startService(Intent(this, OverlayService::class.java)
                .putExtra(OverlayService.EXTRA_TEST, true))
        })
        root.addView(button("Start milestone service") {
            OverlayService.start(this)
        })
        root.addView(label("Milestones appear automatically while you run.", 14f, "#44548a"))

        setContentView(root, ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        if (overlayOk) OverlayService.start(this)
    }
}
