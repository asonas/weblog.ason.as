import Foundation

/// 観測を取得時の現地日付ごとの JSONL に追記する。加工結果は保存しない
@MainActor
final class LocationLogStore {
  let directory: URL
  /// ファイルに書けなかった観測。再起動後の初回ロック解除前はファイル保護で書けない
  private(set) var pending: [LocationObservation] = []
  private var directoryPrepared = false

  init(directory: URL? = nil) {
    self.directory =
      directory
      ?? URL.applicationSupportDirectory.appending(
        path: "location-log", directoryHint: .isDirectory)
    // 記録を止めたままでも、以前の記録をバックアップの対象から外す
    if FileManager.default.fileExists(atPath: self.directory.path) { try? prepareDirectory() }
  }

  private func prepareDirectory() throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    // 位置の履歴を iCloud バックアップで端末の外へ出さない
    var excluded = directory
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try excluded.setResourceValues(values)
    directoryPrepared = true
  }

  func fileURL(for day: String) -> URL {
    directory.appending(path: "\(day).jsonl")
  }

  /// 書けなかった観測は `pending` に残して例外を投げる。次の追記か `flush()` で書き出す
  func append(_ observation: LocationObservation) throws {
    pending.append(observation)
    try flush()
  }

  func flush() throws {
    while let observation = pending.first {
      try write(observation)
      pending.removeFirst()
    }
  }

  private func write(_ observation: LocationObservation) throws {
    var line = try LocationObservation.encoder.encode(observation)
    line.append(0x0A)
    let file = fileURL(for: observation.dayKey)
    let manager = FileManager.default
    if !directoryPrepared { try prepareDirectory() }
    if !manager.fileExists(atPath: file.path) {
      try line.write(
        to: file,
        options: [.withoutOverwriting, .completeFileProtectionUntilFirstUserAuthentication])
      return
    }
    let handle = try FileHandle(forUpdating: file)
    defer { try? handle.close() }
    let end = try handle.seekToEnd()
    if end > 0 {
      try handle.seek(toOffset: end - 1)
      // 追記の途中で終了した行に続けて書くと、次の行も読めなくなる
      if try handle.read(upToCount: 1) != Data([0x0A]) { line.insert(0x0A, at: 0) }
      try handle.seekToEnd()
    }
    try handle.write(contentsOf: line)
  }

  /// 指定日の観測を時刻順に返す。読めない行は読み飛ばす
  func observations(on day: String) -> [LocationObservation] {
    var result: [LocationObservation] = []
    if let data = try? Data(contentsOf: fileURL(for: day)) {
      for line in data.split(separator: 0x0A) {
        if let observation = try? LocationObservation.decoder.decode(
          LocationObservation.self, from: line)
        {
          result.append(observation)
        }
      }
    }
    result.append(contentsOf: pending.filter { $0.dayKey == day })
    return result.sorted { $0.recordedAt < $1.recordedAt }
  }

  /// `day` より前の観測を、位置か記録の開始・停止がある日まで遡って返す。日付をまたいで続く記録オフや滞在を知るために使う
  func observationsBefore(_ day: String, limit: Int = 14) -> [LocationObservation] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    let days = Set(
      names.filter { $0.hasSuffix(".jsonl") }.map { String($0.dropLast(".jsonl".count)) }
        + pending.map(\.dayKey))
    var result: [LocationObservation] = []
    for earlier in days.filter({ $0 < day }).sorted(by: >).prefix(limit) {
      let observations = observations(on: earlier)
      result = observations + result
      if observations.contains(where: {
        $0.kind == .location || $0.event == "recording_started" || $0.event == "recording_stopped"
      }) {
        break
      }
    }
    return result
  }

  func hasFile(for day: String) -> Bool {
    FileManager.default.fileExists(atPath: fileURL(for: day).path)
  }

  func delete(day: String) throws {
    pending.removeAll { $0.dayKey == day }
    if hasFile(for: day) { try FileManager.default.removeItem(at: fileURL(for: day)) }
  }
}
