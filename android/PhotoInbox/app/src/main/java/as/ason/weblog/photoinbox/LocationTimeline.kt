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
    val coordinates: List<Coordinate> = emptyList(),
    /** `coordinates` と同じ順の観測時刻 */
    val coordinateTimes: List<Instant> = emptyList(),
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

    private class Point(val observation: LocationObservation, val coordinate: Coordinate, val time: Instant = observation.recordedAt)

    /** 監視の始まりと終わりを示す event */
    private enum class Signal { MONITORING, MOVING, LOST }

    private fun signal(observation: LocationObservation): Signal? = when (observation.event) {
        "tracking_mode_changed" -> when (observation.trackingMode) {
            TrackingMode.MONITORING -> Signal.MONITORING
            TrackingMode.MOVING -> Signal.MOVING
            null -> null
        }
        "resume_blocked" -> Signal.LOST
        // 測位の登録に失敗すると、監視も測位もできない
        "recorder_error" -> if (observation.detail.orEmpty().startsWith("location_request")) Signal.LOST else null
        // iOS は denied・restricted、Android は location=denied を含む権限の一覧を detail に書く
        "authorization_changed" -> observation.detail.orEmpty().let {
            if (it == "denied" || it == "restricted" || it.contains("location=denied")) Signal.LOST else null
        }
        // 出発の通知は精度が低くても、その時刻で監視を終えたことを示す
        else -> if (observation.source == "visit_departure") Signal.MOVING else null
    }

    /** 前の日の観測も解釈して、日付をまたいで続く記録オフや滞在を表示日の始まりから示す。`earlier` には表示日より前で最後に記録がある日の観測を渡す */
    fun segments(observations: List<LocationObservation>, earlier: List<LocationObservation>, dayStart: Instant, until: Instant) =
        segments(earlier + observations, until)
            .filter { it.end > dayStart }
            .map { segment ->
                val kept = segment.coordinateTimes.indices.filter { segment.coordinateTimes[it] >= dayStart }
                segment.copy(
                    start = maxOf(segment.start, dayStart),
                    coordinates = kept.map { segment.coordinates[it] },
                    coordinateTimes = kept.map { segment.coordinateTimes[it] },
                )
            }

    /** `until` は表示する範囲の終わり。当日なら現在時刻、過去の日ならその日の終わりを渡す */
    fun segments(observations: List<LocationObservation>, until: Instant): List<TimelineSegment> {
        val segments = mutableListOf<TimelineSegment>()
        var session = mutableListOf<LocationObservation>()
        var sessionStart: Instant? = null
        var offStart: Instant? = null
        for (observation in observations.sortedBy { it.recordedAt }) {
            when (observation.event) {
                "recording_started" -> {
                    offStart?.let { segments += TimelineSegment(SegmentKind.Off, it, observation.recordedAt, lowPower = false) }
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
        if (off != null) segments += TimelineSegment(SegmentKind.Off, off, maxOf(off, until), lowPower = false)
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
        val signals = observations.mapNotNull { observation -> signal(observation)?.let { observation.recordedAt to it } }
        val segments = mutableListOf<TimelineSegment>()
        val first = points.firstOrNull()
        if (first == null) {
            if (start != null && longer(start, end, MAXIMUM_GAP)) segments += TimelineSegment(SegmentKind.Gap, start, end, lowPower = false)
            return segments
        }
        if (start != null && longer(start, first.time, MAXIMUM_GAP)) {
            segments += TimelineSegment(SegmentKind.Gap, start, first.time, lowPower = first.observation.lowPowerMode)
        }

        // 低消費電力の監視中は更新が来ないので、監視が続いた間は同じ場所に居たとみなす。監視が続いた終わりの時刻を返す
        fun monitoringUntil(point: Point, limit: Instant): Instant? {
            var monitoring = point.observation.trackingMode == TrackingMode.MONITORING || point.observation.source == "visit_arrival"
            for ((time, signal) in signals) {
                if (time <= point.time || time > limit) continue
                when (signal) {
                    Signal.MONITORING -> monitoring = true
                    Signal.MOVING, Signal.LOST -> if (monitoring) return time
                }
            }
            return if (monitoring) limit else null
        }

        fun monitoringEnded(point: Point, time: Instant): Boolean {
            val until = monitoringUntil(point, time) ?: return false
            return until < time
        }

        fun continuesStay(a: Point, b: Point): Boolean {
            if (a.coordinate.distanceTo(b.coordinate) > STAY_RADIUS_M) return false
            return (b.observation.source == "visit_departure" && !monitoringEnded(a, b.time)) || monitoringUntil(a, b.time) == b.time
        }

        val clusters = mutableListOf<MutableList<Point>>()
        for (point in points) {
            val cluster = clusters.lastOrNull()
            val previous = cluster?.lastOrNull()
            if (cluster != null && previous != null) {
                val centroid = Coordinate(cluster.map { it.coordinate.latitude }.average(), cluster.map { it.coordinate.longitude }.average())
                val near = point.coordinate.distanceTo(centroid) <= STAY_RADIUS_M
                // 15分以内の間隔でも、監視を終えた後なら同じ滞在につなげない
                val connected = (!longer(previous.time, point.time, MAXIMUM_GAP) && !monitoringEnded(previous, point.time)) || continuesStay(previous, point)
                if (near && connected) {
                    cluster += point
                    continue
                }
            }
            clusters += mutableListOf(point)
        }

        var moving = mutableListOf<Point>()
        var previousStayEnd: Point? = null
        fun flushMove(next: Point?) {
            if (moving.isEmpty() && (previousStayEnd == null || next == null)) return
            val path = buildList {
                previousStayEnd?.let { add(it) }
                addAll(moving)
                next?.let { add(it) }
            }
            val head = path.firstOrNull()
            val tail = path.lastOrNull()
            if (path.size >= 2 && head != null && tail != null && head.time < tail.time) {
                segments += TimelineSegment(SegmentKind.Move, head.time, tail.time, path.map { it.coordinate }, path.map { it.observation.recordedAt }, path.any { it.observation.lowPowerMode })
            }
            moving = mutableListOf()
        }

        var covered = first.time
        var coveredBy: Point = first
        clusters.forEachIndexed { index, cluster ->
            val head = cluster.first()
            val tail = cluster.last()
            if (index > 0 && longer(covered, head.time, MAXIMUM_GAP)) {
                flushMove(null)
                previousStayEnd = null
                segments += TimelineSegment(SegmentKind.Gap, covered, head.time, lowPower = coveredBy.observation.lowPowerMode || head.observation.lowPowerMode)
            }
            val limit = clusters.getOrNull(index + 1)?.first()?.time ?: end
            val stayEnd = maxOf(tail.time, monitoringUntil(tail, limit) ?: tail.time)
            if (Duration.between(head.time, stayEnd) >= MINIMUM_STAY) {
                flushMove(head)
                val arrived = cluster.any { it.observation.source == "visit_arrival" }
                val departed = cluster.any { it.observation.source == "visit_departure" }
                segments += TimelineSegment(
                    SegmentKind.Stay(confirmed = !(arrived && !departed)), head.time, stayEnd,
                    cluster.map { it.coordinate }, cluster.map { it.time }, cluster.any { it.observation.lowPowerMode },
                )
                previousStayEnd = Point(tail.observation, tail.coordinate, stayEnd)
                covered = stayEnd
            } else {
                moving.addAll(cluster)
                covered = tail.time
            }
            coveredBy = tail
        }
        flushMove(null)
        if (longer(covered, end, MAXIMUM_GAP)) {
            segments += TimelineSegment(SegmentKind.Gap, covered, end, lowPower = coveredBy.observation.lowPowerMode)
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
