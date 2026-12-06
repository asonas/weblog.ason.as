import CoreLocation
import XCTest

@testable import PhotoInbox

final class LocationLogTests: XCTestCase {
  private var directory: URL!

  override func setUp() {
    directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  }

  override func tearDown() {
    try? FileManager.default.removeItem(at: directory)
  }

  @MainActor
  func testObservationsAreFiledByTheLocalDateWhereTheyWereRecorded() throws {
    let store = LocationLogStore(directory: directory)
    let instant = try Date("2026-12-06T16:00:00Z", strategy: .iso8601)
    try store.append(observation(at: instant, timeZone: "Asia/Tokyo"))
    try store.append(observation(at: instant, timeZone: "America/Los_Angeles"))
    XCTAssertEqual(store.observations(on: "2026-12-07").map(\.timeZone), ["Asia/Tokyo"])
    XCTAssertEqual(store.observations(on: "2026-12-06").map(\.timeZone), ["America/Los_Angeles"])
  }

  @MainActor
  func testRestartKeepsObservationsAroundALineCutOffByTermination() throws {
    let start = try Date("2026-12-06T00:00:00Z", strategy: .iso8601)
    let store = LocationLogStore(directory: directory)
    try store.append(observation(at: start))
    let file = store.fileURL(for: "2026-12-06")
    let handle = try FileHandle(forWritingTo: file)
    try handle.seekToEnd()
    try handle.write(contentsOf: Data(#"{"schema_version":1,"id":"cut"#.utf8))
    try handle.close()
    let restarted = LocationLogStore(directory: directory)
    try restarted.append(observation(at: start.addingTimeInterval(60)))
    XCTAssertEqual(restarted.observations(on: "2026-12-06").count, 2)
    let decoded = try XCTUnwrap(restarted.observations(on: "2026-12-06").first)
    XCTAssertEqual(decoded.latitude, 35)
    XCTAssertEqual(decoded.recordedAt, start)
  }

  @MainActor
  func testDeletingADayKeepsOtherDays() throws {
    let store = LocationLogStore(directory: directory)
    let day = try Date("2026-12-06T00:00:00Z", strategy: .iso8601)
    try store.append(observation(at: day))
    try store.append(observation(at: day.addingTimeInterval(86_400)))
    try store.delete(day: "2026-12-06")
    XCTAssertTrue(store.observations(on: "2026-12-06").isEmpty)
    XCTAssertEqual(store.observations(on: "2026-12-07").count, 1)
  }

  func testTimelineSplitsStaysMovesAndGapsWithoutTreatingMonitoringSilenceAsAGap() throws {
    let t = try Date("2026-12-06T00:00:00Z", strategy: .iso8601)
    func at(_ minutes: Double) -> Date { t.addingTimeInterval(minutes * 60) }
    var log = [
      observation(at: at(0)), observation(at: at(5)), observation(at: at(10)),
      event("tracking_mode_changed", at: at(11), mode: .monitoring),
      observation(at: at(40), mode: .monitoring),
    ]
    for (index, minute) in [41.0, 44, 47, 50].enumerated() {
      var point = observation(at: at(minute), latitude: 35 + 0.003 * Double(index + 1))
      point.lowPowerMode = index == 1
      log.append(point)
    }
    log += [
      observation(at: at(52), latitude: 35.015), observation(at: at(58), latitude: 35.015),
      observation(at: at(120), latitude: 35.05), observation(at: at(121), latitude: 35.053),
    ]
    let segments = LocationTimeline.segments(from: log, until: at(125))
    XCTAssertEqual(
      segments.map(\.kind), [.stay(confirmed: true), .move, .stay(confirmed: true), .gap, .move])
    XCTAssertEqual(segments.map(\.start), [at(0), at(41), at(52), at(58), at(120)])
    XCTAssertEqual(segments.map(\.lowPower), [false, true, false, false, false])
  }

  func testArrivalWithoutDepartureIsAnUnconfirmedStayAndStoppedTimeIsOff() throws {
    let t = try Date("2026-12-06T00:00:00Z", strategy: .iso8601)
    func at(_ minutes: Double) -> Date { t.addingTimeInterval(minutes * 60) }
    var arrival = observation(at: at(60), latitude: 35.1)
    arrival.source = "visit_arrival"
    let log = [
      event("recording_started", at: at(0)), observation(at: at(1)), observation(at: at(2)),
      event("recording_stopped", at: at(10)), event("recording_started", at: at(50)),
      observation(at: at(55), latitude: 35.1), arrival,
    ]
    let segments = LocationTimeline.segments(from: log, until: at(180))
    XCTAssertEqual(segments.map(\.kind), [.move, .off, .stay(confirmed: false)])
    XCTAssertEqual(segments.map(\.end), [at(2), at(50), at(180)])
  }

  func testAStayEndsWhenMonitoringEndsEvenIfTheNextPointComesLater() throws {
    let t = try Date("2026-12-06T09:00:00Z", strategy: .iso8601)
    func at(_ minutes: Double) -> Date { t.addingTimeInterval(minutes * 60) }
    let monitored = [
      observation(at: at(0)), event("tracking_mode_changed", at: at(5), mode: .monitoring),
      event("tracking_mode_changed", at: at(540), mode: .moving),
    ]
    let away = LocationTimeline.segments(
      from: monitored + [observation(at: at(541), latitude: 35.002)], until: at(545))
    XCTAssertEqual(away.map(\.kind), [.stay(confirmed: true), .move])
    XCTAssertEqual(away.map(\.start), [at(0), at(540)])
    let backHome = LocationTimeline.segments(
      from: monitored + [observation(at: at(570))], until: at(575))
    XCTAssertEqual(backHome.map(\.kind), [.stay(confirmed: true), .gap])
    XCTAssertEqual(backHome.map(\.end), [at(540), at(570)])
    // 15分以内に戻っても、監視を終えた時刻で滞在を区切る
    let quickReturn = LocationTimeline.segments(
      from: [
        observation(at: at(0), mode: .monitoring), observation(at: at(6), mode: .monitoring),
        event("tracking_mode_changed", at: at(7), mode: .moving), observation(at: at(15)),
      ], until: at(16))
    XCTAssertEqual(quickReturn.map(\.kind), [.stay(confirmed: true), .move])
    XCTAssertEqual(quickReturn.map(\.end), [at(7), at(15)])
    var denied = event("authorization_changed", at: at(60))
    denied.detail = "denied"
    let lost = LocationTimeline.segments(
      from: [monitored[0], monitored[1], denied], until: at(120))
    XCTAssertEqual(lost.map(\.kind), [.stay(confirmed: true), .gap])
    XCTAssertEqual(lost.map(\.end), [at(60), at(120)])
  }

  func testModeChangesAfterTheLastPointDecideWhetherTheStayContinues() throws {
    let t = try Date("2026-12-06T00:00:00Z", strategy: .iso8601)
    func at(_ minutes: Double) -> Date { t.addingTimeInterval(minutes * 60) }
    let settled = [
      observation(at: at(0)), observation(at: at(6)),
      event("tracking_mode_changed", at: at(7), mode: .monitoring),
    ]
    XCTAssertEqual(
      LocationTimeline.segments(from: settled, until: at(60)).map(\.kind), [.stay(confirmed: true)])
    let left = [
      observation(at: at(0), mode: .monitoring), observation(at: at(6), mode: .monitoring),
      event("tracking_mode_changed", at: at(10), mode: .moving),
    ]
    let segments = LocationTimeline.segments(from: left, until: at(60))
    XCTAssertEqual(segments.map(\.kind), [.stay(confirmed: true), .gap])
    XCTAssertEqual(segments.map(\.end), [at(10), at(60)])
  }

  func testTheDayStartsWithWhatWasGoingOnAtMidnight() throws {
    let midnight = try Date("2026-12-06T00:00:00Z", strategy: .iso8601)
    let previousDay = [
      observation(at: midnight.addingTimeInterval(-3_600)),
      observation(at: midnight.addingTimeInterval(-3_000)),
      event("tracking_mode_changed", at: midnight.addingTimeInterval(-2_900), mode: .monitoring),
    ]
    let morning = [observation(at: midnight.addingTimeInterval(8 * 3_600), mode: .monitoring)]
    let segments = LocationTimeline.segments(
      from: morning, earlier: previousDay, dayStart: midnight,
      until: midnight.addingTimeInterval(9 * 3_600))
    XCTAssertEqual(segments.map(\.kind), [.stay(confirmed: true)])
    XCTAssertEqual(segments.first?.start, midnight)
    XCTAssertEqual(segments.first?.coordinateTimes, [midnight.addingTimeInterval(8 * 3_600)])
    let leftInTheMorning = LocationTimeline.segments(
      from: [
        event("tracking_mode_changed", at: midnight.addingTimeInterval(7 * 3_600), mode: .moving),
        observation(at: midnight.addingTimeInterval(7 * 3_600 + 300), latitude: 35.01),
      ], earlier: previousDay, dayStart: midnight, until: midnight.addingTimeInterval(8 * 3_600))
    // 前日に観測した滞在の座標から線を引かない
    XCTAssertEqual(
      leftInTheMorning.first { $0.kind == .move }?.coordinateTimes,
      [midnight.addingTimeInterval(7 * 3_600 + 300)])
    let stopped = LocationTimeline.segments(
      from: [], earlier: [event("recording_stopped", at: midnight.addingTimeInterval(-60))],
      dayStart: midnight, until: midnight.addingTimeInterval(3_600))
    XCTAssertEqual(stopped.map(\.kind), [.off])
    XCTAssertEqual(stopped.first?.start, midnight)
  }

  func testMonitoringStartsOnlyAfterStayingPutWithoutMotion() {
    let now = Date()
    let movedAt = now.addingTimeInterval(-7 * 60)
    let still = [location(minutesAgo: 6), location(minutesAgo: 6, offset: 0.0001)]
    XCTAssertTrue(
      TrackingDecision.shouldEnterMonitoring(recent: still, now: now, isMoving: nil, since: movedAt)
    )
    XCTAssertFalse(
      TrackingDecision.shouldEnterMonitoring(
        recent: still, now: now, isMoving: true, since: movedAt))
    let arrived = [location(minutesAgo: 6, offset: 0.01), location(minutesAgo: 3)]
    XCTAssertFalse(
      TrackingDecision.shouldEnterMonitoring(
        recent: arrived, now: now, isMoving: false, since: movedAt))
    // 移動へ切り替えた直後に届いた古いキャッシュの地点では、監視へ戻らない
    XCTAssertFalse(
      TrackingDecision.shouldEnterMonitoring(
        recent: still, now: now, isMoving: nil, since: now.addingTimeInterval(-60)))
  }

  @MainActor
  func testTheLogDirectoryIsExcludedFromBackup() throws {
    let store = LocationLogStore(directory: directory)
    try store.append(observation(at: Date()))
    let values = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertEqual(values.isExcludedFromBackup, true)
  }

  private func location(minutesAgo: Double, offset: Double = 0) -> CLLocation {
    CLLocation(
      coordinate: CLLocationCoordinate2D(latitude: 35 + offset, longitude: 139), altitude: 0,
      horizontalAccuracy: 10, verticalAccuracy: -1,
      timestamp: Date().addingTimeInterval(-minutesAgo * 60))
  }

  private func observation(
    at date: Date, timeZone: String = "UTC", latitude: Double = 35, mode: TrackingMode = .moving
  ) -> LocationObservation {
    var value = LocationObservation(
      deviceID: "device", kind: .location, recordedAt: date,
      timeZone: TimeZone(identifier: timeZone)!,
      lowPowerMode: false)
    value.latitude = latitude
    value.longitude = 139
    value.horizontalAccuracyM = 10
    value.trackingMode = mode
    value.source = "standard"
    return value
  }

  private func event(_ name: String, at date: Date, mode: TrackingMode? = nil)
    -> LocationObservation
  {
    var value = LocationObservation(
      deviceID: "device", kind: .event, recordedAt: date, timeZone: TimeZone(identifier: "UTC")!,
      lowPowerMode: false)
    value.event = name
    value.trackingMode = mode
    return value
  }
}
