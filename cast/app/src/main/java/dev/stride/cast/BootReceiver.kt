package dev.stride.cast

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Start the milestone service on boot, so the TV is ready without opening the app. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        OverlayService.start(context)
    }
}
