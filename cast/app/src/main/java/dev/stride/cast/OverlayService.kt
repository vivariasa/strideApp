package dev.stride.cast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.util.Log
import org.eclipse.paho.client.mqttv3.IMqttDeliveryToken
import org.eclipse.paho.client.mqttv3.MqttAsyncClient
import org.eclipse.paho.client.mqttv3.MqttCallbackExtended
import org.eclipse.paho.client.mqttv3.MqttConnectOptions
import org.eclipse.paho.client.mqttv3.MqttMessage
import org.eclipse.paho.client.mqttv3.persist.MemoryPersistence
import org.json.JSONObject

/**
 * Foreground service: holds the overlay window and an MQTT subscription to the
 * console's retained live-state topic, feeds each frame through
 * [MilestoneEngine], and draws any resulting cards.
 */
class OverlayService : Service() {

    private lateinit var overlay: OverlayWindow
    private val engine = MilestoneEngine(BuildConfig.UNITS)
    private var client: MqttAsyncClient? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startForeground(NOTIF_ID, buildNotification())
        overlay = OverlayWindow(this)
        overlay.attach()
        connect()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.getBooleanExtra(EXTRA_TEST, false) == true) {
            overlay.show(Card("mile", "1 MILE DONE", "7:41 / mile \u00b7 7:41", MilestoneEngine.ACCENT))
        }
        return START_STICKY
    }

    private fun connect() {
        val uri = BuildConfig.MQTT_BROKER_URI
        if (uri.isEmpty()) {
            Log.w(TAG, "no broker configured (set mqtt.broker in local.properties)")
            return
        }
        try {
            val c = MqttAsyncClient(uri, "stride-cast-" + System.currentTimeMillis(), MemoryPersistence())
            c.setCallback(object : MqttCallbackExtended {
                override fun connectComplete(reconnect: Boolean, serverURI: String?) {
                    try {
                        c.subscribe(BuildConfig.MQTT_PREFIX + "/treadmill/state", 0)
                        // Cards pushed on demand from the console (e.g. a family
                        // leaderboard from a button in the in-run deck). Separate
                        // from the live-state feed above: these are pre-composed
                        // and shown as-is, never run through the milestone engine.
                        c.subscribe(BuildConfig.MQTT_PREFIX + "/cast/card", 0)
                        Log.i(TAG, "subscribed to ${BuildConfig.MQTT_PREFIX}/treadmill/state and /cast/card")
                    } catch (e: Exception) {
                        Log.w(TAG, "subscribe failed: ${e.message}")
                    }
                }
                override fun connectionLost(cause: Throwable?) {
                    Log.w(TAG, "connection lost: ${cause?.message}")
                }
                override fun messageArrived(topic: String?, message: MqttMessage?) {
                    val payload = message?.toString() ?: return
                    try {
                        if (topic != null && topic.endsWith("/cast/card")) {
                            overlay.showRaw(payload)
                        } else {
                            for (card in engine.onState(JSONObject(payload))) overlay.show(card)
                        }
                    } catch (e: Exception) {
                        Log.w(TAG, "bad message on $topic: ${e.message}")
                    }
                }
                override fun deliveryComplete(token: IMqttDeliveryToken?) {}
            })
            val opts = MqttConnectOptions().apply {
                isAutomaticReconnect = true
                isCleanSession = true
                connectionTimeout = 10
                keepAliveInterval = 30
                if (BuildConfig.MQTT_USER.isNotEmpty()) {
                    userName = BuildConfig.MQTT_USER
                    password = BuildConfig.MQTT_PASS.toCharArray()
                }
            }
            c.connect(opts)
            client = c
        } catch (e: Exception) {
            Log.w(TAG, "connect failed: ${e.message}")
        }
    }

    override fun onDestroy() {
        try { client?.disconnectForcibly(500) } catch (_: Exception) {}
        try { client?.close() } catch (_: Exception) {}
        if (::overlay.isInitialized) overlay.detach()
        super.onDestroy()
    }

    private fun buildNotification(): Notification {
        val channelId = "stride_cast"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(channelId, "STRIDE Cast", NotificationManager.IMPORTANCE_MIN)
            ch.setShowBadge(false)
            mgr.createNotificationChannel(ch)
        }
        val b = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            Notification.Builder(this, channelId)
        else
            @Suppress("DEPRECATION") Notification.Builder(this)
        return b.setContentTitle("STRIDE Cast")
            .setContentText("Showing run milestones on screen")
            .setSmallIcon(R.drawable.ic_stride)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val TAG = "StrideCast"
        private const val NOTIF_ID = 42
        const val EXTRA_TEST = "test"

        fun start(ctx: Context) {
            val i = Intent(ctx, OverlayService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i)
            else ctx.startService(i)
        }
    }
}
