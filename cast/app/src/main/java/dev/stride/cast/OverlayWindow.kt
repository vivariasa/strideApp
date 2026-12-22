package dev.stride.cast

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.WindowManager
import android.webkit.WebView
import org.json.JSONObject

/**
 * A single always-present, transparent, click-through WebView added to the
 * WindowManager as a system overlay. It sits above whatever app is foreground
 * (Netflix included) and is invisible until [show] drives a card into it, so
 * there is no add/remove churn per milestone.
 */
@SuppressLint("SetJavaScriptEnabled")
class OverlayWindow(private val ctx: Context) {

    private val main = Handler(Looper.getMainLooper())
    private var web: WebView? = null
    private var added = false

    fun attach() {
        main.post {
            if (added) return@post
            val w = WebView(ctx)
            w.setBackgroundColor(Color.TRANSPARENT)
            w.settings.javaScriptEnabled = true
            w.isVerticalScrollBarEnabled = false
            w.isHorizontalScrollBarEnabled = false
            w.loadUrl("file:///android_asset/card.html")

            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else
                @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_SYSTEM_ALERT

            val lp = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                    WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                PixelFormat.TRANSLUCENT
            )
            lp.gravity = Gravity.TOP or Gravity.START

            try {
                manager().addView(w, lp)
                web = w
                added = true
            } catch (_: Exception) {
                // Overlay permission not yet granted; MainActivity / adb grants it.
            }
        }
    }

    fun show(card: Card) {
        main.post {
            val w = web ?: return@post
            val o = JSONObject().apply {
                put("kind", card.kind)
                put("title", card.title)
                put("sub", card.sub)
                put("accent", card.accent)
            }
            w.evaluateJavascript("window.showCard($o);", null)
        }
    }

    /**
     * Show a card composed elsewhere (the console, over MQTT) and handed to us
     * as JSON — a family leaderboard, say, whose shape the Kotlin [Card] does
     * not model. Parsed and re-serialised through [JSONObject] before it meets
     * the WebView, so whatever arrives on the wire is injected as one validated
     * object literal rather than as raw script. A payload that doesn't parse is
     * dropped.
     */
    fun showRaw(json: String) {
        main.post {
            val w = web ?: return@post
            val o = try { JSONObject(json) } catch (e: Exception) { return@post }
            w.evaluateJavascript("window.showCard($o);", null)
        }
    }

    fun detach() {
        main.post {
            try { manager().removeView(web) } catch (_: Exception) {}
            web?.destroy()
            web = null
            added = false
        }
    }

    private fun manager() =
        ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
}
