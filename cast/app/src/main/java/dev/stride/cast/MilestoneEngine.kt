package dev.stride.cast

import org.json.JSONObject

/** One overlay card to draw. */
data class Card(val kind: String, val title: String, val sub: String, val accent: String)

/**
 * Turns the STRIDE console's live `stride/treadmill/state` frames (published
 * ~5 Hz, retained) into the handful of moments worth interrupting Netflix for:
 * every whole mile/km, a new personal best, entering a hard HR zone, and the
 * finish. Pure logic, no Android — so it is unit-testable and the service stays
 * a thin shell around it.
 *
 * The state machine is driven by `mode` (welcome -> warmup -> running -> paused
 * -> cooldown -> summary), which the console derives from the START/END presses
 * and is the one signal it considers trustworthy.
 */
class MilestoneEngine(private val units: String = "mi") {

    private val metersPerUnit = if (units == "km") 1000.0 else 1609.344
    private val unitLabel = if (units == "km") "KM" else "MILE"

    private var armed = false
    private var lastMark = 0
    private var finishedAnnounced = false
    private var seenAchievements = HashSet<String>()
    private var maxZoneAnnounced = 0
    private var prevMode = "welcome"
    private var prevDistance = 0.0

    fun reset() {
        armed = false
        lastMark = 0
        finishedAnnounced = false
        seenAchievements = HashSet()
        maxZoneAnnounced = 0
    }

    /** Feed one live-state frame; returns any cards to show (usually empty). */
    fun onState(s: JSONObject): List<Card> {
        val out = ArrayList<Card>()
        val mode = s.optString("mode", "welcome")
        val distance = s.optDouble("distance", 0.0)   // meters
        val elapsed = s.optDouble("elapsed", 0.0)      // seconds

        val moving = mode == "warmup" || mode == "running" || mode == "cooldown"
        val wasMoving = prevMode == "warmup" || prevMode == "running" || prevMode == "cooldown"

        when {
            mode == "welcome" -> reset()
            moving && !wasMoving && distance < metersPerUnit * 0.5 -> { reset(); armed = true }
            distance + 50 < prevDistance -> { reset(); armed = true }   // new run, no welcome seen
            moving -> armed = true
        }

        if (armed) {
            // Whole mile / km.
            val marks = (distance / metersPerUnit).toInt()
            if (marks > lastMark && marks >= 1) {
                lastMark = marks
                val plural = if (marks == 1) unitLabel else unitLabel + "S"
                out.add(Card("mile", "$marks $plural DONE", paceLine(distance, elapsed), ACCENT))
            }

            // Personal bests / achievements, as the console announces them.
            val ach = s.optJSONArray("achievements")
            if (ach != null) {
                for (i in 0 until ach.length()) {
                    val a = ach.optString(i, "")
                    if (a.isNotEmpty() && seenAchievements.add(a)) {
                        out.add(Card("pr", "NEW BEST", a.uppercase(), GOOD))
                    }
                }
            }

            // Entering a hard HR zone (4 or 5), once each per run.
            val pulse = s.optInt("pulse", 0)
            val hrMax = s.optInt("hrMax", 0)
            if (pulse > 0 && hrMax > 0) {
                val z = zoneFor(pulse.toDouble() / hrMax)
                if (z >= 4 && z > maxZoneAnnounced) {
                    maxZoneAnnounced = z
                    val (name, col) = zoneNameColor(z)
                    out.add(Card("zone", "ZONE $z \u00b7 ${name.uppercase()}", "$pulse BPM", col))
                }
            }
        }

        // Finish.
        if (mode == "summary" && (wasMoving || prevMode == "paused") && !finishedAnnounced) {
            finishedAnnounced = true
            out.add(Card("finish", "RUN COMPLETE", "${fmtDistance(distance)} \u00b7 ${mmss(elapsed)}", WARM))
        }

        prevMode = mode
        prevDistance = distance
        return out
    }

    private fun paceLine(distanceM: Double, elapsedS: Double): String {
        val u = distanceM / metersPerUnit
        if (u <= 0 || elapsedS <= 0) return fmtDistance(distanceM)
        val secPerUnit = elapsedS / u
        return "${mmss(secPerUnit)} / ${unitLabel.lowercase()} \u00b7 ${mmss(elapsedS)}"
    }

    private fun fmtDistance(distanceM: Double): String =
        String.format("%.2f %s", distanceM / metersPerUnit, unitLabel.lowercase())

    private fun mmss(totalSec: Double): String {
        val t = totalSec.toInt()
        return String.format("%d:%02d", t / 60, t % 60)
    }

    private fun zoneFor(ratio: Double): Int = when {
        ratio >= 0.90 -> 5
        ratio >= 0.80 -> 4
        ratio >= 0.70 -> 3
        ratio >= 0.60 -> 2
        ratio >= 0.50 -> 1
        else -> 0
    }

    private fun zoneNameColor(z: Int): Pair<String, String> = when (z) {
        5 -> "Maximum" to "#d75d5d"
        4 -> "Hard" to "#e08a4a"
        3 -> "Moderate" to "#e0c264"
        2 -> "Light" to "#5fc08a"
        1 -> "Very light" to "#5aa9c8"
        else -> "Resting" to "#3a4348"
    }

    companion object {
        const val ACCENT = "#39e0ff"  // STRIDE cyan
        const val WARM = "#ff9d3c"    // effort / finish
        const val GOOD = "#5dff9b"    // personal best
    }
}
