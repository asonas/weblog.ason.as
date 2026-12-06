package com.asonas.weblog.photoinbox

import android.Manifest
import android.app.Application
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class LocationLogTest {
    private val t0: Instant = Instant.parse("2026-12-06T00:00:00Z")
    private fun at(minutes: Long): Instant = t0.plusSeconds(minutes * 60)

    private fun observation(
        at: Instant,
        zone: String = "UTC",
        latitude: Double = 35.0,
        mode: TrackingMode = TrackingMode.MOVING,
        lowPower: Boolean = false,
        source: String = "fused",
    ) = LocationObservation.create("device", ObservationKind.LOCATION, at, ZoneId.of(zone), lowPower)
        .copy(latitude = latitude, longitude = 139.0, horizontalAccuracyM = 10.0, trackingMode = mode, source = source)

    private fun event(name: String, at: Instant, mode: TrackingMode? = null) =
        LocationObservation.create("device", ObservationKind.EVENT, at, ZoneId.of("UTC"), false).copy(event = name, trackingMode = mode)

    private fun <T> withDirectory(block: (File) -> T): T {
        val directory = java.nio.file.Files.createTempDirectory("location-log").toFile()
        try { return block(directory) } finally { directory.deleteRecursively() }
    }

    @Test
    fun observationsAreFiledByTheLocalDateWhereTheyWereRecorded() = withDirectory { directory ->
        val store = LocationLogStore(directory)
        val instant = Instant.parse("2026-12-06T16:00:00Z")
        store.append(observation(instant, zone = "Asia/Tokyo"))
        store.append(observation(instant, zone = "America/Los_Angeles"))
        assertEquals(listOf("Asia/Tokyo"), store.observations("2026-12-07").map { it.timeZone })
        assertEquals(listOf("America/Los_Angeles"), store.observations("2026-12-06").map { it.timeZone })
    }

    @Test
    fun restartKeepsObservationsAroundALineCutOffByTermination() = withDirectory { directory ->
        LocationLogStore(directory).append(observation(t0))
        File(directory, "2026-12-06.jsonl").appendText("""{"schema_version":1,"id":"cut""")
        val restarted = LocationLogStore(directory)
        restarted.append(observation(at(1)))
        val read = restarted.observations("2026-12-06")
        assertEquals(listOf(t0, at(1)), read.map { it.recordedAt })
        assertEquals(1, read.first().schemaVersion)
        assertEquals("android", read.first().platform)
    }

    @Test
    fun readsTheLinesTheIosAppWrites() {
        val line = """{"battery_level":0.5,"device_id":"phone","horizontal_accuracy_m":12,"id":"a","kind":"location","latitude":35,"longitude":139,"low_power_mode":true,"platform":"ios","recorded_at":"2026-12-06T01:02:03.456Z","schema_version":1,"source":"visit_arrival","time_zone":"Asia/Tokyo","tracking_mode":"monitoring","utc_offset_seconds":32400}"""
        val decoded = LocationObservation.json.decodeFromString(LocationObservation.serializer(), line)
        assertEquals(Instant.parse("2026-12-06T01:02:03.456Z"), decoded.recordedAt)
        assertEquals(TrackingMode.MONITORING, decoded.trackingMode)
        assertEquals("2026-12-06", decoded.dayKey)
    }

    @Test
    fun deletingADayKeepsOtherDays() = withDirectory { directory ->
        val store = LocationLogStore(directory)
        store.append(observation(t0))
        store.append(observation(t0.plusSeconds(86_400)))
        store.delete("2026-12-06")
        assertTrue(store.observations("2026-12-06").isEmpty())
        assertEquals(1, store.observations("2026-12-07").size)
    }

    @Test
    fun timelineSplitsStaysMovesAndGapsWithoutTreatingMonitoringSilenceAsAGap() {
        val log = mutableListOf(
            observation(at(0)), observation(at(5)), observation(at(10)),
            event("tracking_mode_changed", at(11), TrackingMode.MONITORING),
            observation(at(40), mode = TrackingMode.MONITORING),
        )
        listOf(41L, 44, 47, 50).forEachIndexed { index, minute ->
            log += observation(at(minute), latitude = 35 + 0.003 * (index + 1), lowPower = index == 1)
        }
        log += listOf(
            observation(at(52), latitude = 35.015), observation(at(58), latitude = 35.015),
            observation(at(120), latitude = 35.05), observation(at(121), latitude = 35.053),
        )
        val segments = LocationTimeline.segments(log, at(125))
        assertEquals(
            listOf(SegmentKind.Stay(true), SegmentKind.Move, SegmentKind.Stay(true), SegmentKind.Gap, SegmentKind.Move),
            segments.map { it.kind },
        )
        assertEquals(listOf(at(0), at(41), at(52), at(58), at(120)), segments.map { it.start })
        assertEquals(listOf(false, true, false, false, false), segments.map { it.lowPower })
    }

    @Test
    fun arrivalWithoutDepartureIsAnUnconfirmedStayAndStoppedTimeIsOff() {
        val log = listOf(
            event("recording_started", at(0)), observation(at(1)), observation(at(2)),
            event("recording_stopped", at(10)), event("recording_started", at(50)),
            observation(at(55), latitude = 35.1), observation(at(60), latitude = 35.1, source = "visit_arrival"),
        )
        val segments = LocationTimeline.segments(log, at(180))
        assertEquals(listOf(SegmentKind.Move, SegmentKind.Off, SegmentKind.Stay(false)), segments.map { it.kind })
        assertEquals(listOf(at(2), at(50), at(180)), segments.map { it.end })
    }

    @Test
    fun monitoringStartsOnlyAfterStayingPutWithoutMotion() {
        val now = Instant.now()
        fun fix(minutesAgo: Long, offset: Double = 0.0) = TrackingDecision.Fix(Coordinate(35 + offset, 139.0), now.minusSeconds(minutesAgo * 60))
        val movedAt = now.minusSeconds(7 * 60)
        val still = listOf(fix(6), fix(6, 0.0001))
        assertTrue(TrackingDecision.shouldEnterMonitoring(still, now, null, movedAt))
        assertFalse(TrackingDecision.shouldEnterMonitoring(still, now, true, movedAt))
        assertFalse(TrackingDecision.shouldEnterMonitoring(listOf(fix(6, 0.01), fix(3)), now, false, movedAt))
        // 移動へ切り替えた直後に届いた古いキャッシュの地点では、監視へ戻らない
        assertFalse(TrackingDecision.shouldEnterMonitoring(still, now, null, now.minusSeconds(60)))
    }

    @Test
    fun aStayEndsWhenMonitoringEndsEvenIfTheNextPointComesLater() {
        val monitored = listOf(
            observation(at(0)), event("tracking_mode_changed", at(5), TrackingMode.MONITORING),
            event("tracking_mode_changed", at(540), TrackingMode.MOVING),
        )
        val away = LocationTimeline.segments(monitored + observation(at(541), latitude = 35.002), at(545))
        assertEquals(listOf(SegmentKind.Stay(true), SegmentKind.Move), away.map { it.kind })
        assertEquals(listOf(at(0), at(540)), away.map { it.start })
        val backHome = LocationTimeline.segments(monitored + observation(at(570)), at(575))
        assertEquals(listOf(SegmentKind.Stay(true), SegmentKind.Gap), backHome.map { it.kind })
        assertEquals(listOf(at(540), at(570)), backHome.map { it.end })
        // 15分以内に戻っても、監視を終えた時刻で滞在を区切る
        val quickReturn = LocationTimeline.segments(
            listOf(
                observation(at(0), mode = TrackingMode.MONITORING), observation(at(6), mode = TrackingMode.MONITORING),
                event("tracking_mode_changed", at(7), TrackingMode.MOVING), observation(at(15)),
            ),
            at(16),
        )
        assertEquals(listOf(SegmentKind.Stay(true), SegmentKind.Move), quickReturn.map { it.kind })
        assertEquals(listOf(at(7), at(15)), quickReturn.map { it.end })
        val denied = event("authorization_changed", at(60)).copy(detail = "location=denied,activity=granted,notifications=granted")
        val lost = LocationTimeline.segments(listOf(monitored[0], monitored[1], denied), at(120))
        assertEquals(listOf(SegmentKind.Stay(true), SegmentKind.Gap), lost.map { it.kind })
        assertEquals(listOf(at(60), at(120)), lost.map { it.end })
    }

    @Test
    fun modeChangesAfterTheLastPointDecideWhetherTheStayContinues() {
        val settled = listOf(observation(at(0)), observation(at(6)), event("tracking_mode_changed", at(7), TrackingMode.MONITORING))
        assertEquals(listOf(SegmentKind.Stay(true)), LocationTimeline.segments(settled, at(60)).map { it.kind })
        val left = listOf(
            observation(at(0), mode = TrackingMode.MONITORING), observation(at(6), mode = TrackingMode.MONITORING),
            event("tracking_mode_changed", at(10), TrackingMode.MOVING),
        )
        val segments = LocationTimeline.segments(left, at(60))
        assertEquals(listOf(SegmentKind.Stay(true), SegmentKind.Gap), segments.map { it.kind })
        assertEquals(listOf(at(10), at(60)), segments.map { it.end })
    }

    @Test
    fun theDayStartsWithWhatWasGoingOnAtMidnight() {
        val previousDay = listOf(observation(at(-60)), observation(at(-50)), event("tracking_mode_changed", at(-48), TrackingMode.MONITORING))
        val segments = LocationTimeline.segments(listOf(observation(at(480), mode = TrackingMode.MONITORING)), previousDay, t0, at(540))
        assertEquals(listOf(SegmentKind.Stay(true)), segments.map { it.kind })
        assertEquals(t0, segments.first().start)
        assertEquals(listOf(at(480)), segments.first().coordinateTimes)
        val leftInTheMorning = LocationTimeline.segments(
            listOf(event("tracking_mode_changed", at(420), TrackingMode.MOVING), observation(at(425), latitude = 35.01)),
            previousDay, t0, at(480),
        )
        // 前日に観測した滞在の座標から線を引かない
        assertEquals(listOf(at(425)), leftInTheMorning.single { it.kind == SegmentKind.Move }.coordinateTimes)
        val stopped = LocationTimeline.segments(emptyList(), listOf(event("recording_stopped", at(-1))), t0, at(60))
        assertEquals(listOf(SegmentKind.Off), stopped.map { it.kind })
        assertEquals(t0, stopped.first().start)
    }

    @Test
    @Config(sdk = [34])
    fun bootResumesRecordingOnlyWithBackgroundLocation() {
        val application = ApplicationProvider.getApplicationContext<Application>()
        application.getSharedPreferences("location-recording", 0).edit().putBoolean("recording", true).commit()
        shadowOf(application).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
        LocationBootReceiver().onReceive(application, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertNull(shadowOf(application).nextStartedService)
        shadowOf(application).grantPermissions(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        LocationBootReceiver().onReceive(application, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertEquals(LocationRecordingService::class.java.name, shadowOf(application).nextStartedService?.component?.className)
    }
}
