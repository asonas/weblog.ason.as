import CoreLocation
import CoreMotion
import Foundation
import Observation
import UIKit

/// 位置の記録。滞在中は visit・significant change・CLMonitor の監視だけにし、移動を検知したら標準の位置更新で軌跡を取る
@MainActor @Observable
final class LocationRecorder: NSObject {
  private(set) var isRecording: Bool
  private(set) var trackingMode: TrackingMode = .monitoring
  private(set) var authorization: CLAuthorizationStatus
  private(set) var accuracyAuthorization: CLAccuracyAuthorization
  private(set) var lastObservationAt: Date?
  private(set) var error = ""
  /// 観測を書くたびに増える。画面の再読み込みのきっかけに使う
  private(set) var revision = 0

  @ObservationIgnored let store: LocationLogStore
  @ObservationIgnored private let defaults: UserDefaults
  @ObservationIgnored private let manager = CLLocationManager()
  @ObservationIgnored private let motionManager = CMMotionActivityManager()
  @ObservationIgnored private var motion: CMMotionActivity?
  @ObservationIgnored private var recent: [CLLocation] = []
  @ObservationIgnored private var anchor: CLLocation?
  @ObservationIgnored private var movingSince = Date.distantPast
  @ObservationIgnored private var monitoringSince = Date.distantPast
  /// 同じ名前の CLMonitor は同時に1つしか開けないので、開いた物をアプリの終了まで使い続ける
  @ObservationIgnored private var monitor: Task<CLMonitor, Never>?
  @ObservationIgnored private var monitorEvents: Task<Void, Never>?
  /// 滞在点の条件の追加と削除を、呼んだ順に適用する
  @ObservationIgnored private var monitorUpdate: Task<Void, Never>?
  @ObservationIgnored private var stationaryCheck: Timer?
  @ObservationIgnored private var observers: [NSObjectProtocol] = []

  private static let recordingKey = "location-recording"
  private static let deviceKey = "location-device-id"
  private static let recordingSinceKey = "location-recording-since"
  // CLMonitor の名前は英数字に限る
  private static let monitorName = "weblogLocationStay"
  private static let stayCondition = "stay"

  let deviceID: String

  init(store: LocationLogStore = LocationLogStore(), defaults: UserDefaults = .standard) {
    self.store = store
    self.defaults = defaults
    if let id = defaults.string(forKey: Self.deviceKey) {
      deviceID = id
    } else {
      deviceID = UUID().uuidString.lowercased()
      defaults.set(deviceID, forKey: Self.deviceKey)
    }
    isRecording = defaults.bool(forKey: Self.recordingKey)
    authorization = manager.authorizationStatus
    accuracyAuthorization = manager.accuracyAuthorization
    let today = Date()
    let days = [today, today.addingTimeInterval(-86_400)].map {
      LocationObservation.dayKey(for: $0, in: .current)
    }
    lastObservationAt =
      days.lazy.compactMap { store.observations(on: $0).last { $0.kind == .location }?.recordedAt }
      .first
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyBest
    manager.distanceFilter = 20
    manager.pausesLocationUpdatesAutomatically = false
    manager.activityType = .other
    UIDevice.current.isBatteryMonitoringEnabled = true
    observers.append(
      NotificationCenter.default.addObserver(
        forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, self.isRecording else { return }
          self.writeEvent(
            "low_power_changed",
            detail: ProcessInfo.processInfo.isLowPowerModeEnabled ? "on" : "off")
        }
      })
    observers.append(
      NotificationCenter.default.addObserver(
        forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil,
        queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.flushPending() }
      })
  }

  /// アプリの起動時に呼ぶ。記録中なら監視を再開し、起動の理由を残す
  func resume() {
    guard isRecording else { return }
    // 位置の監視による再起動では background になる
    writeEvent(
      "app_launched",
      detail: UIApplication.shared.applicationState == .background ? "background" : "foreground")
    if authorization == .denied || authorization == .restricted {
      writeEvent("authorization_changed", detail: authorizationName(authorization))
    }
    if authorization == .notDetermined { manager.requestWhenInUseAuthorization() }
    startServices()
  }

  func start() {
    guard !isRecording else { return }
    isRecording = true
    defaults.set(true, forKey: Self.recordingKey)
    defaults.set(Date().timeIntervalSince1970, forKey: Self.recordingSinceKey)
    writeEvent("recording_started", detail: authorizationName(authorization))
    switch authorization {
    case .notDetermined: manager.requestWhenInUseAuthorization()
    case .authorizedWhenInUse: manager.requestAlwaysAuthorization()
    default: break
    }
    startServices()
  }

  func stop() {
    guard isRecording else { return }
    writeEvent("recording_stopped", detail: nil)
    isRecording = false
    defaults.set(false, forKey: Self.recordingKey)
    manager.stopUpdatingLocation()
    manager.stopMonitoringVisits()
    manager.stopMonitoringSignificantLocationChanges()
    manager.allowsBackgroundLocationUpdates = false
    motionManager.stopActivityUpdates()
    stationaryCheck?.invalidate()
    stationaryCheck = nil
    updateStayCondition(nil)
    recent = []
    anchor = nil
  }

  /// 削除した日の観測を画面から消すために呼ぶ
  func deleteLog(day: String) {
    do {
      try store.delete(day: day)
      revision += 1
    } catch {
      self.error = "記録を削除できませんでした。\(error.localizedDescription)"
    }
  }

  private func startServices() {
    guard isRecording, authorization == .authorizedAlways || authorization == .authorizedWhenInUse
    else { return }
    manager.allowsBackgroundLocationUpdates = true
    manager.startMonitoringVisits()
    manager.startMonitoringSignificantLocationChanges()
    if CMMotionActivityManager.isActivityAvailable() {
      motionManager.startActivityUpdates(to: .main) { [weak self] activity in
        MainActor.assumeIsolated { self?.motionChanged(activity) }
      }
    }
    startMonitorEvents()
    // 起動直後は居場所が分からないので、まず移動中として測位する
    setMode(.moving, reason: "start")
  }

  private func openMonitor() -> Task<CLMonitor, Never> {
    if let monitor { return monitor }
    let opening = Task { await CLMonitor(Self.monitorName) }
    monitor = opening
    return opening
  }

  private func startMonitorEvents() {
    guard monitorEvents == nil else { return }
    let opening = openMonitor()
    monitorEvents = Task { [weak self] in
      let monitor = await opening.value
      do {
        for try await event in await monitor.events {
          let state = event.state
          await MainActor.run { self?.monitorEvent(unsatisfied: state == .unsatisfied) }
        }
      } catch {
        await MainActor.run {
          self?.writeEvent("recorder_error", detail: "monitor: \(error.localizedDescription)")
        }
      }
      // 購読が終わったら、次の startServices で購読し直す
      await MainActor.run { self?.monitorEvents = nil }
    }
  }

  private func updateStayCondition(_ center: CLLocationCoordinate2D?) {
    guard let opening = monitor else { return }
    let previous = monitorUpdate
    monitorUpdate = Task {
      await previous?.value
      let monitor = await opening.value
      if let center {
        await monitor.add(
          CLMonitor.CircularGeographicCondition(center: center, radius: 150),
          identifier: Self.stayCondition, assuming: .satisfied)
      } else {
        await monitor.remove(Self.stayCondition)
      }
    }
  }

  private func monitorEvent(unsatisfied: Bool) {
    guard isRecording, unsatisfied, trackingMode == .monitoring, hasLocationAuthorization else {
      return
    }
    setMode(.moving, reason: "geofence_exit")
  }

  private func motionChanged(_ activity: CMMotionActivity?) {
    motion = activity
    guard let activity, isRecording, trackingMode == .monitoring, activity.confidence != .low,
      hasLocationAuthorization
    else {
      return
    }
    if activity.walking || activity.running || activity.cycling || activity.automotive {
      setMode(.moving, reason: "motion_\(motionName(activity))")
    }
  }

  private func setMode(_ mode: TrackingMode, reason: String) {
    let changed = trackingMode != mode
    trackingMode = mode
    switch mode {
    case .moving:
      manager.startUpdatingLocation()
      if changed || reason == "start" { movingSince = Date() }
      anchor = nil
      updateStayCondition(nil)
      if stationaryCheck == nil {
        stationaryCheck = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) {
          [weak self] _ in
          MainActor.assumeIsolated { self?.checkStationary() }
        }
      }
    case .monitoring:
      if changed { monitoringSince = Date() }
      manager.stopUpdatingLocation()
      stationaryCheck?.invalidate()
      stationaryCheck = nil
      anchor = recent.last
      if let center = anchor?.coordinate { updateStayCondition(center) }
    }
    if changed || reason == "start" {
      writeEvent("tracking_mode_changed", detail: reason, mode: mode)
    }
  }

  private var hasLocationAuthorization: Bool {
    authorization == .authorizedAlways || authorization == .authorizedWhenInUse
  }

  private func checkStationary() {
    guard isRecording, trackingMode == .moving, hasLocationAuthorization else { return }
    let isMoving = motion.map {
      !$0.stationary && ($0.walking || $0.running || $0.cycling || $0.automotive)
    }
    if TrackingDecision.shouldEnterMonitoring(
      recent: recent, now: Date(), isMoving: isMoving, since: movingSince)
    {
      setMode(.monitoring, reason: "stationary")
    }
  }

  /// 記録を始めた時刻。それより前に取得した位置（キャッシュや開始前の visit）は保存しない
  private var recordingSince: Date {
    Date(timeIntervalSince1970: defaults.double(forKey: Self.recordingSinceKey))
  }

  private func received(_ location: CLLocation, source: String) {
    guard isRecording, location.timestamp >= recordingSince else { return }
    recent.append(location)
    recent.removeAll { location.timestamp.timeIntervalSince($0.timestamp) > 15 * 60 }
    var observation = baseObservation(kind: .location, at: location.timestamp)
    observation.latitude = location.coordinate.latitude
    observation.longitude = location.coordinate.longitude
    observation.horizontalAccuracyM = location.horizontalAccuracy
    if location.verticalAccuracy >= 0 { observation.altitudeM = location.altitude }
    if location.speed >= 0 { observation.speedMps = location.speed }
    if location.course >= 0 { observation.courseDeg = location.course }
    observation.source = source
    write(observation)
    if trackingMode == .monitoring,
      TrackingDecision.shouldResumeMoving(anchor: anchor, latest: location)
    {
      setMode(.moving, reason: source)
    } else {
      checkStationary()
    }
  }

  private func receivedVisit(
    latitude: Double, longitude: Double, accuracy: Double, arrival: Date, departure: Date
  ) {
    guard isRecording else { return }
    func visitObservation(source: String, at date: Date) -> LocationObservation {
      var observation = baseObservation(kind: .location, at: date)
      observation.latitude = latitude
      observation.longitude = longitude
      observation.horizontalAccuracyM = accuracy
      observation.source = source
      return observation
    }
    if arrival != .distantPast, arrival >= recordingSince {
      write(visitObservation(source: "visit_arrival", at: arrival))
    }
    if departure != .distantFuture, departure >= recordingSince {
      // 出発の通知は遅れて届く。出発の時点で監視を終えたことを、受け取った時のモードより優先して残す
      var observation = visitObservation(source: "visit_departure", at: departure)
      observation.trackingMode = .moving
      write(observation)
      let visited = CLLocation(latitude: latitude, longitude: longitude)
      if trackingMode == .monitoring, departure >= monitoringSince,
        anchor.map({
          $0.distance(from: visited) <= TrackingDecision.stationaryRadius * 3 + accuracy
        }) ?? true
      {
        setMode(.moving, reason: "visit_departure")
      }
    }
  }

  private func baseObservation(kind: LocationObservation.Kind, at date: Date) -> LocationObservation
  {
    var observation = LocationObservation(
      deviceID: deviceID, kind: kind, recordedAt: date,
      lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled)
    observation.receivedAt = Date()
    observation.trackingMode = trackingMode
    observation.motion = motion.map(motionName) ?? "unknown"
    let battery = UIDevice.current.batteryLevel
    if battery >= 0 { observation.batteryLevel = Double(battery) }
    return observation
  }

  private func writeEvent(_ name: String, detail: String?, mode: TrackingMode? = nil) {
    var observation = baseObservation(kind: .event, at: Date())
    observation.event = name
    observation.detail = detail
    if let mode { observation.trackingMode = mode }
    write(observation)
  }

  private func write(_ observation: LocationObservation) {
    let waiting = store.pending + [observation]
    defer { saved(waiting.dropLast(store.pending.count)) }
    do {
      try store.append(observation)
      error = ""
    } catch {
      self.error = "記録を端末に書き込めません。書き込めるようになるまで保持します。"
    }
    revision += 1
  }

  /// 保存できた位置だけで最終観測時刻を進める
  private func saved(_ observations: ArraySlice<LocationObservation>) {
    let latest = observations.filter { $0.kind == .location }.map(\.recordedAt).max()
    if let latest { lastObservationAt = max(lastObservationAt ?? latest, latest) }
  }

  private func flushPending() {
    guard !store.pending.isEmpty else { return }
    let waiting = store.pending
    defer { saved(waiting.dropLast(store.pending.count)) }
    do {
      try store.flush()
      error = ""
      revision += 1
    } catch {
      self.error = "記録を端末に書き込めません。書き込めるようになるまで保持します。"
    }
  }

  /// 記録がONのまま、作者が設定を直さない限り続かない状態
  var warnings: [RecordingWarning] {
    RecordingWarning.current(
      isRecording: isRecording, authorization: authorization, accuracy: accuracyAuthorization)
  }

  private func authorizationChanged(
    _ status: CLAuthorizationStatus, accuracy: CLAccuracyAuthorization
  ) {
    accuracyAuthorization = accuracy
    let previous = authorization
    authorization = status
    guard previous != status else { return }
    if isRecording {
      writeEvent("authorization_changed", detail: authorizationName(status))
      if status == .denied || status == .restricted { recent = [] }
      if status == .notDetermined { manager.requestWhenInUseAuthorization() }
      if status == .authorizedWhenInUse { manager.requestAlwaysAuthorization() }
      if status == .authorizedAlways || status == .authorizedWhenInUse { startServices() }
    }
  }

  private func motionName(_ activity: CMMotionActivity) -> String {
    if activity.automotive { return "automotive" }
    if activity.cycling { return "cycling" }
    if activity.running { return "running" }
    if activity.walking { return "walking" }
    if activity.stationary { return "stationary" }
    return "unknown"
  }

  func authorizationName(_ status: CLAuthorizationStatus) -> String {
    switch status {
    case .authorizedAlways: "always"
    case .authorizedWhenInUse: "when_in_use"
    case .denied: "denied"
    case .restricted: "restricted"
    case .notDetermined: "not_determined"
    @unknown default: "unknown"
    }
  }
}

extension LocationRecorder: CLLocationManagerDelegate {
  nonisolated func locationManager(
    _ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]
  ) {
    // 標準の位置更新と significant change は同じ delegate に届く。監視中に届いた物は significant change
    MainActor.assumeIsolated {
      let source = trackingMode == .moving ? "standard" : "significant_change"
      for location in locations { received(location, source: source) }
    }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didVisit visit: CLVisit) {
    let latitude = visit.coordinate.latitude
    let longitude = visit.coordinate.longitude
    let accuracy = visit.horizontalAccuracy
    let arrival = visit.arrivalDate
    let departure = visit.departureDate
    MainActor.assumeIsolated {
      receivedVisit(
        latitude: latitude, longitude: longitude, accuracy: accuracy, arrival: arrival,
        departure: departure)
    }
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let status = manager.authorizationStatus
    let accuracy = manager.accuracyAuthorization
    MainActor.assumeIsolated { authorizationChanged(status, accuracy: accuracy) }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error)
  {
    let message = error.localizedDescription
    MainActor.assumeIsolated { writeEvent("recorder_error", detail: message) }
  }
}
