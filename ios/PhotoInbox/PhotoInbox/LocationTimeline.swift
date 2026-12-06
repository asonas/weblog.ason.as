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
  var lowPower: Bool
  var id: String { "\(start.timeIntervalSince1970)-\(kind)" }

  var center: CLLocationCoordinate2D? {
    guard !coordinates.isEmpty else { return nil }
    let count = Double(coordinates.count)
    return CLLocationCoordinate2D(
      latitude: coordinates.map(\.latitude).reduce(0, +) / count,
      longitude: coordinates.map(\.longitude).reduce(0, +) / count)
  }

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.kind == rhs.kind && lhs.start == rhs.start && lhs.end == rhs.end
      && lhs.lowPower == rhs.lowPower
      && lhs.coordinates.count == rhs.coordinates.count
  }
}

/// 生ログを滞在・移動・記録なし・記録オフに分ける。閾値は1週間の検証で見直す仮の値
enum LocationTimeline {
  static let stayRadius: CLLocationDistance = 100
  static let minimumStay: TimeInterval = 5 * 60
  static let maximumGap: TimeInterval = 15 * 60
  static let maximumAccuracy: CLLocationAccuracy = 200

  private struct Point {
    var observation: LocationObservation
    var location: CLLocation
    var time: Date { observation.recordedAt }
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
              kind: .off, start: offStart, end: observation.recordedAt, coordinates: [],
              lowPower: false))
        }
        offStart = nil
        if sessionStart == nil { sessionStart = observation.recordedAt }
      case "recording_stopped":
        if offStart == nil {
          segments += interpret(
            session, start: sessionStart, end: observation.recordedAt)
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
        TimelineSegment(
          kind: .off, start: offStart, end: max(offStart, until), coordinates: [], lowPower: false))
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
        observation: observation, location: CLLocation(latitude: latitude, longitude: longitude))
    }
    let monitoringSwitches = observations.filter {
      $0.event == "tracking_mode_changed" && $0.trackingMode == .monitoring
    }.map(\.recordedAt)
    var segments: [TimelineSegment] = []
    guard let first = points.first, let last = points.last else {
      if let start, end.timeIntervalSince(start) > maximumGap {
        segments.append(
          TimelineSegment(kind: .gap, start: start, end: end, coordinates: [], lowPower: false))
      }
      return segments
    }
    if let start, first.time.timeIntervalSince(start) > maximumGap {
      segments.append(
        TimelineSegment(
          kind: .gap, start: start, end: first.time, coordinates: [],
          lowPower: first.observation.lowPowerMode))
    }

    // 更新が来ない間隔のうち、低消費電力の監視に切り替えた後や visit の到着・出発の間は、同じ場所に居続けたとみなす
    func continuesStay(_ a: Point, _ b: Point) -> Bool {
      guard a.location.distance(from: b.location) <= stayRadius else { return false }
      if a.observation.trackingMode == .monitoring || a.observation.source == "visit_arrival"
        || b.observation.source == "visit_departure"
      {
        return true
      }
      return monitoringSwitches.contains { $0 >= a.time && $0 <= b.time }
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
          point.time.timeIntervalSince(previous.time) <= maximumGap
          || continuesStay(previous, point)
        if near && connected {
          cluster.append(point)
          clusters[clusters.count - 1] = cluster
          continue
        }
      }
      clusters.append([point])
    }

    let isLastClusterOngoing = { (cluster: [Point]) -> Bool in
      guard let tail = cluster.last else { return false }
      return tail.observation.trackingMode == .monitoring
        || tail.observation.source == "visit_arrival"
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
            lowPower: path.contains { $0.observation.lowPowerMode }))
      }
      moving = []
    }

    for (index, cluster) in clusters.enumerated() {
      guard let head = cluster.first, var tail = cluster.last else { continue }
      if index > 0, let previous = clusters[index - 1].last,
        head.time.timeIntervalSince(previous.time) > maximumGap
      {
        flushMove(until: nil)
        previousStayEnd = nil
        segments.append(
          TimelineSegment(
            kind: .gap, start: previous.time, end: head.time, coordinates: [],
            lowPower: previous.observation.lowPowerMode || head.observation.lowPowerMode))
      }
      let isLast = index == clusters.count - 1
      var stayEnd = tail.time
      if isLast && isLastClusterOngoing(cluster) { stayEnd = max(stayEnd, end) }
      if stayEnd.timeIntervalSince(head.time) >= minimumStay {
        flushMove(until: head)
        let arrived = cluster.contains { $0.observation.source == "visit_arrival" }
        let departed = cluster.contains { $0.observation.source == "visit_departure" }
        segments.append(
          TimelineSegment(
            kind: .stay(confirmed: !(arrived && !departed)), start: head.time, end: stayEnd,
            coordinates: cluster.map(\.location.coordinate),
            lowPower: cluster.contains { $0.observation.lowPowerMode }))
        tail.observation.recordedAt = stayEnd
        previousStayEnd = tail
      } else {
        moving += cluster
      }
    }
    flushMove(until: nil)
    let lastCovered = max(last.time, segments.map(\.end).max() ?? last.time)
    if end.timeIntervalSince(lastCovered) > maximumGap {
      segments.append(
        TimelineSegment(
          kind: .gap, start: lastCovered, end: end, coordinates: [],
          lowPower: last.observation.lowPowerMode))
    }
    return segments
  }
}

/// 移動中の高精度測位を、低消費電力の監視に切り替えてよいかの判定
enum TrackingDecision {
  static let stationaryDuration: TimeInterval = 5 * 60
  static let stationaryRadius: CLLocationDistance = 50

  /// `recent` は直近の観測（古い順）。最新の地点から半径内に `stationaryDuration` 以上居て、モーションが移動を示していなければ true
  static func shouldEnterMonitoring(recent: [CLLocation], now: Date, isMoving: Bool?) -> Bool {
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
