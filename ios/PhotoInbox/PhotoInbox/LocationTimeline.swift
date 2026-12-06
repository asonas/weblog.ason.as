import CoreLocation
import Foundation

struct TimelineSegment: Identifiable, Equatable, Sendable {
  enum Kind: Equatable, Sendable {
    case stay(confirmed: Bool)
    case move
    case gap
    case off
  }

  var kind: Kind
  var start: Date
  var end: Date
  var coordinates: [CLLocationCoordinate2D]
  /// `coordinates` と同じ順の観測時刻
  var coordinateTimes: [Date]
  var lowPower: Bool
  var id: String { "\(start.timeIntervalSince1970)-\(kind)" }

  init(
    kind: Kind, start: Date, end: Date, coordinates: [CLLocationCoordinate2D] = [],
    coordinateTimes: [Date] = [], lowPower: Bool
  ) {
    self.kind = kind
    self.start = start
    self.end = end
    self.coordinates = coordinates
    self.coordinateTimes = coordinateTimes
    self.lowPower = lowPower
  }

  var center: CLLocationCoordinate2D? {
    guard !coordinates.isEmpty else { return nil }
    let count = Double(coordinates.count)
    return CLLocationCoordinate2D(
      latitude: coordinates.map(\.latitude).reduce(0, +) / count,
      longitude: coordinates.map(\.longitude).reduce(0, +) / count)
  }

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.kind == rhs.kind && lhs.start == rhs.start && lhs.end == rhs.end
      && lhs.lowPower == rhs.lowPower && lhs.coordinateTimes == rhs.coordinateTimes
  }
}

/// 生ログを滞在・移動・記録なし・記録オフに分ける。閾値は1週間の検証で見直す仮の値で、Android と同じ規則にする
enum LocationTimeline {
  static let stayRadius: CLLocationDistance = 100
  static let minimumStay: TimeInterval = 5 * 60
  static let maximumGap: TimeInterval = 15 * 60
  static let maximumAccuracy: CLLocationAccuracy = 200

  private struct Point {
    var observation: LocationObservation
    var location: CLLocation
    var time: Date
  }

  /// 監視の始まりと終わりを示す event
  private enum Signal {
    case monitoring
    case moving
    /// 位置の権限を失うなどして、監視も測位もできなくなった
    case lost
  }

  private static func signal(of observation: LocationObservation) -> Signal? {
    switch observation.event {
    case "tracking_mode_changed":
      switch observation.trackingMode {
      case .monitoring: return .monitoring
      case .moving: return .moving
      case nil: return nil
      }
    case "resume_blocked":
      return .lost
    case "recorder_error":
      // Android は測位の登録に失敗すると、監視も測位もできない
      return observation.detail?.hasPrefix("location_request") == true ? .lost : nil
    case "authorization_changed":
      // iOS は denied・restricted、Android は location=denied を含む権限の一覧を detail に書く
      let detail = observation.detail ?? ""
      return detail == "denied" || detail == "restricted" || detail.contains("location=denied")
        ? .lost : nil
    default:
      return observation.source == "visit_departure" ? .moving : nil
    }
  }

  /// 前の日の観測も解釈して、日付をまたいで続く記録オフや滞在を表示日の始まりから示す。`earlier` には表示日より前で最後に記録がある日の観測を渡す
  static func segments(
    from observations: [LocationObservation], earlier: [LocationObservation], dayStart: Date,
    until: Date
  ) -> [TimelineSegment] {
    segments(from: earlier + observations, until: until).compactMap { segment in
      guard segment.end > dayStart else { return nil }
      var clipped = segment
      clipped.start = max(segment.start, dayStart)
      let kept = segment.coordinateTimes.indices.filter { segment.coordinateTimes[$0] >= dayStart }
      clipped.coordinates = kept.map { segment.coordinates[$0] }
      clipped.coordinateTimes = kept.map { segment.coordinateTimes[$0] }
      return clipped
    }
  }

  /// `until` は表示する範囲の終わり。当日なら現在時刻、過去の日ならその日の終わりを渡す
  static func segments(from observations: [LocationObservation], until: Date) -> [TimelineSegment] {
    let sorted = observations.sorted { $0.recordedAt < $1.recordedAt }
    var segments: [TimelineSegment] = []
    var session: [LocationObservation] = []
    var sessionStart: Date?
    var offStart: Date?
    for observation in sorted {
      switch observation.event {
      case "recording_started":
        if let offStart {
          segments.append(
            TimelineSegment(
              kind: .off, start: offStart, end: observation.recordedAt, lowPower: false))
        }
        offStart = nil
        if sessionStart == nil { sessionStart = observation.recordedAt }
      case "recording_stopped":
        if offStart == nil {
          segments += interpret(session, start: sessionStart, end: observation.recordedAt)
          session = []
          sessionStart = nil
          offStart = observation.recordedAt
        }
      default:
        if offStart == nil { session.append(observation) }
      }
    }
    if let offStart {
      segments.append(
        TimelineSegment(kind: .off, start: offStart, end: max(offStart, until), lowPower: false))
    } else {
      segments += interpret(session, start: sessionStart, end: until)
    }
    return segments.sorted { $0.start < $1.start }
  }

  private static func interpret(_ observations: [LocationObservation], start: Date?, end: Date)
    -> [TimelineSegment]
  {
    let points = observations.compactMap { observation -> Point? in
      guard observation.kind == .location, let latitude = observation.latitude,
        let longitude = observation.longitude,
        (observation.horizontalAccuracyM ?? 0) <= maximumAccuracy
      else { return nil }
      return Point(
        observation: observation, location: CLLocation(latitude: latitude, longitude: longitude),
        time: observation.recordedAt)
    }
    let signals = observations.compactMap { observation in
      signal(of: observation).map { (observation.recordedAt, $0) }
    }
    var segments: [TimelineSegment] = []
    guard let first = points.first else {
      if let start, end.timeIntervalSince(start) > maximumGap {
        segments.append(TimelineSegment(kind: .gap, start: start, end: end, lowPower: false))
      }
      return segments
    }
    if let start, first.time.timeIntervalSince(start) > maximumGap {
      segments.append(
        TimelineSegment(
          kind: .gap, start: start, end: first.time, lowPower: first.observation.lowPowerMode))
    }

    // 低消費電力の監視中は更新が来ないので、監視が続いた間は同じ場所に居たとみなす。監視が続いた終わりの時刻を返す
    func monitoringUntil(after point: Point, limit: Date) -> Date? {
      var monitoring =
        point.observation.trackingMode == .monitoring || point.observation.source == "visit_arrival"
      for (time, signal) in signals where time > point.time && time <= limit {
        switch signal {
        case .monitoring: monitoring = true
        case .moving, .lost: if monitoring { return time }
        }
      }
      return monitoring ? limit : nil
    }

    func monitoringEnded(after point: Point, before time: Date) -> Bool {
      guard let until = monitoringUntil(after: point, limit: time) else { return false }
      return until < time
    }

    func continuesStay(_ a: Point, _ b: Point) -> Bool {
      guard a.location.distance(from: b.location) <= stayRadius else { return false }
      return b.observation.source == "visit_departure" && !monitoringEnded(after: a, before: b.time)
        || monitoringUntil(after: a, limit: b.time) == b.time
    }

    var clusters: [[Point]] = []
    for point in points {
      if var cluster = clusters.last, let previous = cluster.last {
        let centroid = CLLocation(
          latitude: cluster.map(\.location.coordinate.latitude).reduce(0, +)
            / Double(cluster.count),
          longitude: cluster.map(\.location.coordinate.longitude).reduce(0, +)
            / Double(cluster.count))
        let near = point.location.distance(from: centroid) <= stayRadius
        let connected =
          (point.time.timeIntervalSince(previous.time) <= maximumGap
            && !monitoringEnded(after: previous, before: point.time))
          || continuesStay(previous, point)
        if near && connected {
          cluster.append(point)
          clusters[clusters.count - 1] = cluster
          continue
        }
      }
      clusters.append([point])
    }

    var moving: [Point] = []
    var previousStayEnd: Point?
    func flushMove(until next: Point?) {
      guard !moving.isEmpty || (previousStayEnd != nil && next != nil) else { return }
      var path = moving
      if let previousStayEnd { path.insert(previousStayEnd, at: 0) }
      if let next { path.append(next) }
      if path.count >= 2, let head = path.first, let tail = path.last, head.time < tail.time {
        segments.append(
          TimelineSegment(
            kind: .move, start: head.time, end: tail.time,
            coordinates: path.map(\.location.coordinate),
            coordinateTimes: path.map(\.observation.recordedAt),
            lowPower: path.contains { $0.observation.lowPowerMode }))
      }
      moving = []
    }

    var covered = first.time
    var coveredBy = first
    for (index, cluster) in clusters.enumerated() {
      guard let head = cluster.first, var tail = cluster.last else { continue }
      if index > 0, head.time.timeIntervalSince(covered) > maximumGap {
        flushMove(until: nil)
        previousStayEnd = nil
        segments.append(
          TimelineSegment(
            kind: .gap, start: covered, end: head.time,
            lowPower: coveredBy.observation.lowPowerMode || head.observation.lowPowerMode))
      }
      let limit = index + 1 < clusters.count ? clusters[index + 1][0].time : end
      let stayEnd = max(tail.time, monitoringUntil(after: tail, limit: limit) ?? tail.time)
      if stayEnd.timeIntervalSince(head.time) >= minimumStay {
        flushMove(until: head)
        let arrived = cluster.contains { $0.observation.source == "visit_arrival" }
        let departed = cluster.contains { $0.observation.source == "visit_departure" }
        segments.append(
          TimelineSegment(
            kind: .stay(confirmed: !(arrived && !departed)), start: head.time, end: stayEnd,
            coordinates: cluster.map(\.location.coordinate), coordinateTimes: cluster.map(\.time),
            lowPower: cluster.contains { $0.observation.lowPowerMode }))
        tail.time = stayEnd
        previousStayEnd = tail
        covered = stayEnd
      } else {
        moving += cluster
        covered = tail.time
      }
      coveredBy = tail
    }
    flushMove(until: nil)
    if end.timeIntervalSince(covered) > maximumGap {
      segments.append(
        TimelineSegment(
          kind: .gap, start: covered, end: end, lowPower: coveredBy.observation.lowPowerMode))
    }
    return segments
  }
}

/// 移動中の高精度測位を、低消費電力の監視に切り替えてよいかの判定
enum TrackingDecision {
  static let stationaryDuration: TimeInterval = 5 * 60
  static let stationaryRadius: CLLocationDistance = 50

  /// `recent` は直近の観測（古い順）。最新の地点から半径内に `stationaryDuration` 以上居て、モーションが移動を示していなければ true
  /// `since` は移動へ切り替えた時刻。それより前の観測（キャッシュされた古い地点を含む）は判定に使わない
  static func shouldEnterMonitoring(
    recent: [CLLocation], now: Date, isMoving: Bool?, since: Date
  ) -> Bool {
    let recent = recent.filter { $0.timestamp >= since }
    guard isMoving != true, let latest = recent.last else { return false }
    var stayedSince = latest.timestamp
    for location in recent.reversed() {
      guard location.distance(from: latest) <= stationaryRadius else { break }
      stayedSince = location.timestamp
    }
    // 距離フィルタにより、静止中は新しい観測が来ない。最後の観測からの経過時間も滞在に含める
    return now.timeIntervalSince(stayedSince) >= stationaryDuration
  }

  /// 監視中に届いた観測が、監視を始めた地点から離れていれば true
  static func shouldResumeMoving(anchor: CLLocation?, latest: CLLocation) -> Bool {
    guard let anchor else { return true }
    return latest.distance(from: anchor) > max(stationaryRadius * 3, latest.horizontalAccuracy)
  }
}
