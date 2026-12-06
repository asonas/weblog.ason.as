package com.asonas.weblog.photoinbox

import java.time.Duration
import java.time.Instant
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

data class Coordinate(val latitude: Double, val longitude: Double) {
    fun distanceTo(other: Coordinate): Double {
        val lat1 = Math.toRadians(latitude)
        val lat2 = Math.toRadians(other.latitude)
        val dLat = lat2 - lat1
        val dLon = Math.toRadians(other.longitude - longitude)
        val h = sin(dLat / 2).pow(2) + cos(lat1) * cos(lat2) * sin(dLon / 2).pow(2)
        return 2 * 6_371_000.0 * asin(sqrt(h))
    }
}

sealed interface SegmentKind {
    data class Stay(val confirmed: Boolean) : SegmentKind
    data object Move : SegmentKind
    data object Gap : SegmentKind
    data object Off : SegmentKind
}

data class TimelineSegment(
    val kind: SegmentKind,
    val start: Instant,
    val end: Instant,
    val coordinates: List<Coordinate>,
    val lowPower: Boolean,
) {
    val id get() = "${start.toEpochMilli()}-$kind"
    val center: Coordinate?
        get() = if (coordinates.isEmpty()) null else Coordinate(coordinates.map { it.latitude }.average(), coordinates.map { it.longitude }.average())
}

/** 生ログを滞在・移動・記録なし・記録オフに分ける。閾値は1週間の検証で見直す仮の値で、iOS と同じ規則にする */
object LocationTimeline {
    const val STAY_RADIUS_M = 100.0
    val MINIMUM_STAY: Duration = Duration.ofMinutes(5)
    val MAXIMUM_GAP: Duration = Duration.ofMinutes(15)
    const val MAXIMUM_ACCURACY_M = 200.0

    private class Point(val observation: LocationObservation, val coordinate: Coordinate) {
        val time: Instant get() = observation.recordedAt
    }

    /** 前日の観測も解釈して、日付をまたいで続く記録オフや滞在を表示日の始まりから示す */
    fun segments(observations: List<LocationObservation>, previousDay: List<LocationObservation>, dayStart: Instant, until: Instant) =
        segments(previousDay + observations, until)
            .filter { it.end > dayStart }
            .map { if (it.start < dayStart) it.copy(start = dayStart) else it }

    /** `until` は表示する範囲の終わり。当日なら現在時刻、過去の日ならその日の終わりを渡す */
    fun segments(observations: List<LocationObservation>, until: Instant): List<TimelineSegment> {
        val segments = mutableListOf<TimelineSegment>()
        var session = mutableListOf<LocationObservation>()
        var sessionStart: Instant? = null
        var offStart: Instant? = null
        for (observation in observations.sortedBy { it.recordedAt }) {
            when (observation.event) {
                "recording_started" -> {
                    offStart?.let { segments += TimelineSegment(SegmentKind.Off, it, observation.recordedAt, emptyList(), false) }
                    offStart = null
                    if (sessionStart == null) sessionStart = observation.recordedAt
                }
                "recording_stopped" -> if (offStart == null) {
                    segments += interpret(session, sessionStart, observation.recordedAt)
                    session = mutableListOf()
                    sessionStart = null
                    offStart = observation.recordedAt
                }
                else -> if (offStart == null) session += observation
            }
        }
        val off = offStart
        if (off != null) segments += TimelineSegment(SegmentKind.Off, off, maxOf(off, until), emptyList(), false)
        else segments += interpret(session, sessionStart, until)
        return segments.sortedBy { it.start }
    }

    private fun longer(a: Instant, b: Instant, limit: Duration) = Duration.between(a, b) > limit

    private fun interpret(observations: List<LocationObservation>, start: Instant?, end: Instant): List<TimelineSegment> {
        val points = observations.mapNotNull { observation ->
            val latitude = observation.latitude ?: return@mapNotNull null
            val longitude = observation.longitude ?: return@mapNotNull null
            if (observation.kind != ObservationKind.LOCATION || (observation.horizontalAccuracyM ?: 0.0) > MAXIMUM_ACCURACY_M) return@mapNotNull null
            Point(observation, Coordinate(latitude, longitude))
        }
        val modeChanges = observations.mapNotNull { observation ->
            observation.trackingMode?.takeIf { observation.event == "tracking_mode_changed" }?.let { observation.recordedAt to it }
        }
        val monitoringSwitches = observations
            .filter { it.event == "tracking_mode_changed" && it.trackingMode == TrackingMode.MONITORING }
            .map { it.recordedAt }
        val segments = mutableListOf<TimelineSegment>()
        val first = points.firstOrNull()
        val last = points.lastOrNull()
        if (first == null || last == null) {
            if (start != null && longer(start, end, MAXIMUM_GAP)) segments += TimelineSegment(SegmentKind.Gap, start, end, emptyList(), false)
            return segments
        }
        if (start != null && longer(start, first.time, MAXIMUM_GAP)) {
            segments += TimelineSegment(SegmentKind.Gap, start, first.time, emptyList(), first.observation.lowPowerMode)
        }

        // 更新が来ない間隔のうち、低消費電力の監視に切り替えた後や visit の到着・出発の間は、同じ場所に居続けたとみなす
        fun continuesStay(a: Point, b: Point): Boolean {
            if (a.coordinate.distanceTo(b.coordinate) > STAY_RADIUS_M) return false
            if (a.observation.trackingMode == TrackingMode.MONITORING || a.observation.source == "visit_arrival" || b.observation.source == "visit_departure") return true
            return monitoringSwitches.any { it >= a.time && it <= b.time }
        }

        // 最後の観測の後も監視中なら滞在が続いている。監視中に移動へ切り替えた時刻で滞在を打ち切る
        fun ongoingEnd(tail: Point): Instant? {
            var monitoring = tail.observation.trackingMode == TrackingMode.MONITORING || tail.observation.source == "visit_arrival"
            for ((time, mode) in modeChanges) {
                if (time <= tail.time) continue
                if (mode == TrackingMode.MONITORING) monitoring = true else if (monitoring) return time
            }
            return if (monitoring) end else null
        }

        val clusters = mutableListOf<MutableList<Point>>()
        for (point in points) {
            val cluster = clusters.lastOrNull()
            val previous = cluster?.lastOrNull()
            if (cluster != null && previous != null) {
                val centroid = Coordinate(cluster.map { it.coordinate.latitude }.average(), cluster.map { it.coordinate.longitude }.average())
                val near = point.coordinate.distanceTo(centroid) <= STAY_RADIUS_M
                val connected = !longer(previous.time, point.time, MAXIMUM_GAP) || continuesStay(previous, point)
                if (near && connected) {
                    cluster += point
                    continue
                }
            }
            clusters += mutableListOf(point)
        }

        var moving = mutableListOf<Pair<Instant, Point>>()
        var previousStayEnd: Pair<Instant, Point>? = null
        fun flushMove(next: Point?) {
            if (moving.isEmpty() && (previousStayEnd == null || next == null)) return
            val path = buildList {
                previousStayEnd?.let { add(it) }
                addAll(moving)
                next?.let { add(it.time to it) }
            }
            val head = path.firstOrNull()
            val tail = path.lastOrNull()
            if (path.size >= 2 && head != null && tail != null && head.first < tail.first) {
                segments += TimelineSegment(SegmentKind.Move, head.first, tail.first, path.map { it.second.coordinate }, path.any { it.second.observation.lowPowerMode })
            }
            moving = mutableListOf()
        }

        clusters.forEachIndexed { index, cluster ->
            val head = cluster.first()
            val tail = cluster.last()
            val previous = clusters.getOrNull(index - 1)?.last()
            if (previous != null && longer(previous.time, head.time, MAXIMUM_GAP)) {
                flushMove(null)
                previousStayEnd = null
                segments += TimelineSegment(SegmentKind.Gap, previous.time, head.time, emptyList(), previous.observation.lowPowerMode || head.observation.lowPowerMode)
            }
            val ongoing = if (index == clusters.lastIndex) ongoingEnd(tail) else null
            val stayEnd = if (ongoing != null) maxOf(tail.time, ongoing) else tail.time
            if (Duration.between(head.time, stayEnd) >= MINIMUM_STAY) {
                flushMove(head)
                val arrived = cluster.any { it.observation.source == "visit_arrival" }
                val departed = cluster.any { it.observation.source == "visit_departure" }
                segments += TimelineSegment(
                    SegmentKind.Stay(confirmed = !(arrived && !departed)), head.time, stayEnd,
                    cluster.map { it.coordinate }, cluster.any { it.observation.lowPowerMode },
                )
                previousStayEnd = stayEnd to tail
            } else {
                moving.addAll(cluster.map { it.time to it })
            }
        }
        flushMove(null)
        val lastCovered = (segments.map { it.end } + last.time).max()
        if (longer(lastCovered, end, MAXIMUM_GAP)) {
            segments += TimelineSegment(SegmentKind.Gap, lastCovered, end, emptyList(), last.observation.lowPowerMode)
        }
        return segments
    }
}

/** 移動中の高精度測位を、低消費電力の監視に切り替えてよいかの判定 */
object TrackingDecision {
    val STATIONARY_DURATION: Duration = Duration.ofMinutes(5)
    const val STATIONARY_RADIUS_M = 50.0

    data class Fix(val coordinate: Coordinate, val time: Instant, val accuracyM: Double = 0.0)

    /** `recent` は直近の観測（古い順）。最新の地点から半径内に `STATIONARY_DURATION` 以上居て、モーションが移動を示していなければ true */
    /** `since` は移動へ切り替えた時刻。それより前の観測（キャッシュされた古い地点を含む）は判定に使わない */
    fun shouldEnterMonitoring(recent: List<Fix>, now: Instant, isMoving: Boolean?, since: Instant): Boolean {
        if (isMoving == true) return false
        val fixes = recent.filter { it.time >= since }
        val latest = fixes.lastOrNull() ?: return false
        var stayedSince = latest.time
        for (fix in fixes.asReversed()) {
            if (fix.coordinate.distanceTo(latest.coordinate) > STATIONARY_RADIUS_M) break
            stayedSince = fix.time
        }
        // 距離による間引きで、静止中は新しい観測が来ない。最後の観測からの経過時間も滞在に含める
        return Duration.between(stayedSince, now) >= STATIONARY_DURATION
    }

    /** 監視中に届いた観測が、監視を始めた地点から離れていれば true */
    fun shouldResumeMoving(anchor: Fix?, latest: Fix): Boolean {
        anchor ?: return true
        return latest.coordinate.distanceTo(anchor.coordinate) > max(STATIONARY_RADIUS_M * 3, latest.accuracyM)
    }
}
