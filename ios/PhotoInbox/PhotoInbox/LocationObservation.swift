import Foundation

enum TrackingMode: String, Codable, Sendable {
  case moving
  case monitoring
}

/// 端末に追記する生ログの1行。Android と同じ JSON キーを使う
struct LocationObservation: Codable, Equatable, Sendable {
  enum Kind: String, Codable, Sendable {
    case location
    case event
  }

  static let schemaVersion = 1

  var schemaVersion = LocationObservation.schemaVersion
  var id = UUID().uuidString.lowercased()
  var deviceID: String
  var platform = "ios"
  var kind: Kind
  var recordedAt: Date
  /// 端末が観測を受け取った時刻。visit などは取得から遅れて届く
  var receivedAt: Date?
  var timeZone: String
  var utcOffsetSeconds: Int
  var latitude: Double?
  var longitude: Double?
  var horizontalAccuracyM: Double?
  var altitudeM: Double?
  var speedMps: Double?
  var courseDeg: Double?
  var source: String?
  var trackingMode: TrackingMode?
  var motion: String?
  var lowPowerMode: Bool
  var batteryLevel: Double?
  var event: String?
  var detail: String?

  enum CodingKeys: String, CodingKey {
    case schemaVersion = "schema_version"
    case id
    case deviceID = "device_id"
    case platform, kind
    case recordedAt = "recorded_at"
    case receivedAt = "received_at"
    case timeZone = "time_zone"
    case utcOffsetSeconds = "utc_offset_seconds"
    case latitude, longitude
    case horizontalAccuracyM = "horizontal_accuracy_m"
    case altitudeM = "altitude_m"
    case speedMps = "speed_mps"
    case courseDeg = "course_deg"
    case source
    case trackingMode = "tracking_mode"
    case motion
    case lowPowerMode = "low_power_mode"
    case batteryLevel = "battery_level"
    case event, detail
  }

  init(
    deviceID: String, kind: Kind, recordedAt: Date, timeZone: TimeZone = .current,
    lowPowerMode: Bool
  ) {
    self.deviceID = deviceID
    self.kind = kind
    self.recordedAt = recordedAt
    self.timeZone = timeZone.identifier
    self.utcOffsetSeconds = timeZone.secondsFromGMT(for: recordedAt)
    self.lowPowerMode = lowPowerMode
  }

  /// 取得時の現地日付。`2026-12-06` という形式を返す
  var dayKey: String {
    Self.dayKey(
      for: recordedAt,
      in: TimeZone(identifier: timeZone) ?? TimeZone(secondsFromGMT: utcOffsetSeconds) ?? .current)
  }

  static func dayKey(for date: Date, in timeZone: TimeZone) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  var hasCoordinate: Bool { latitude != nil && longitude != nil }

  static let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    // 2026-12-06T01:02:03.456Z という形式で書く
    encoder.dateEncodingStrategy = .custom { date, encoder in
      var container = encoder.singleValueContainer()
      try container.encode(
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
    }
    return encoder
  }()

  static let decoder: JSONDecoder = {
    let decoder = JSONDecoder()
    // Android は小数秒が0の時に省略するので、小数秒の有無の両方を読む
    decoder.dateDecodingStrategy = .custom { decoder in
      let text = try decoder.singleValueContainer().decode(String.self)
      if let date = try? Date(
        text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
      {
        return date
      }
      if let date = try? Date(text, strategy: .iso8601) { return date }
      throw DecodingError.dataCorrupted(
        .init(codingPath: decoder.codingPath, debugDescription: "Invalid date \(text)"))
    }
    return decoder
  }()
}
