import Foundation

struct UploadFailure: Codable, Equatable, Sendable {
  let code: String?
  let field: String?
  let message: String
  let requestID: String?
  let automaticallyRetryable: Bool

  /// 端末の接続が解除されている。再接続すれば送り直せる
  static let unauthorizedCode = "unauthorized"

  var requiresRepreparation: Bool {
    code == "invalid_upload_size" || code == "invalid_sha256"
  }

  init(
    code: String? = nil,
    field: String? = nil,
    message: String,
    requestID: String? = nil,
    automaticallyRetryable: Bool
  ) {
    self.code = code
    self.field = field
    self.message = message
    self.requestID = requestID
    self.automaticallyRetryable = automaticallyRetryable
  }

  init(error: Error) {
    if let apiError = error as? MobileAPIError {
      switch apiError {
      case .invalidResponse:
        self.init(message: apiError.localizedDescription, automaticallyRetryable: true)
      case .server(let status, let problem):
        self.init(
          code: problem?.code ?? (status == 401 ? Self.unauthorizedCode : nil),
          field: problem?.field,
          message: apiError.localizedDescription,
          requestID: problem?.requestID,
          automaticallyRetryable: apiError.automaticallyRetryable
        )
      }
    } else if let uploadError = error as? BackgroundUploadError {
      let retryable =
        switch uploadError {
        case .invalidResponse: true
        case .status(let status): status == 408 || status == 429 || status >= 500
        }
      self.init(message: error.localizedDescription, automaticallyRetryable: retryable)
    } else {
      self.init(
        message: error.localizedDescription,
        automaticallyRetryable: error is URLError
      )
    }
  }
}

struct UploadItem: Codable, Equatable, Identifiable, Sendable {
  enum Stage: Codable, Equatable, Sendable {
    case pending
    case uploading(uploadID: String)
    case completing(uploadID: String)
    case failed(message: String)
  }

  var id: UUID { clientUploadID }
  var clientUploadID: UUID
  let assetLocalIdentifier: String
  let capturedAt: Date
  let capturedAtSource: String
  var stage: Stage
  var preparedFilePath: String?
  var contentType: String?
  var size: Int?
  var sha256: String?
  var width: Int?
  var height: Int?
  var failure: UploadFailure?

  var shouldAttemptAutomatically: Bool {
    failure?.automaticallyRetryable ?? true
  }

  /// サーバーが受け付けた後の段階。写真がすでに届いている可能性がある
  var isHandedToServer: Bool {
    switch stage {
    case .uploading, .completing: true
    case .pending, .failed: false
    }
  }

  init(
    clientUploadID: UUID = UUID(),
    assetLocalIdentifier: String,
    capturedAt: Date,
    capturedAtSource: String = "photos",
    stage: Stage = .pending,
    preparedFilePath: String? = nil,
    contentType: String? = nil,
    size: Int? = nil,
    sha256: String? = nil,
    width: Int? = nil,
    height: Int? = nil,
    failure: UploadFailure? = nil
  ) {
    self.clientUploadID = clientUploadID
    self.assetLocalIdentifier = assetLocalIdentifier
    self.capturedAt = capturedAt
    self.capturedAtSource = capturedAtSource
    self.stage = stage
    self.preparedFilePath = preparedFilePath
    self.contentType = contentType
    self.size = size
    self.sha256 = sha256
    self.width = width
    self.height = height
    self.failure = failure
  }
}

/// 写真ごとの送信状態。画面のセルが「送信待ち」「送信中」を区別するために使う
struct QueueSnapshot: Equatable, Sendable {
  /// まだ送り始めておらず、タップで送信対象から外せる写真
  var queued: Set<String> = []
  /// 送信中、またはすでにサーバーへ渡し始めていて、外せない写真
  var inFlight: Set<String> = []
  var failures: [String: UploadFailure] = [:]
  var count = 0
}

actor UploadQueueStore {
  private let fileURL: URL
  private var values: [UploadItem]?
  /// 送信中の項目。保存しないので、再起動で空に戻り、中断した送信は次の processQueue でやり直す
  private var claimed: Set<UUID> = []

  init(fileURL: URL) {
    self.fileURL = fileURL
  }

  func items() throws -> [UploadItem] {
    try load()
  }

  func snapshot() throws -> QueueSnapshot {
    let current = try load()
    var snapshot = QueueSnapshot(count: current.count)
    for item in current {
      if let failure = item.failure {
        snapshot.failures[item.assetLocalIdentifier] = failure
      } else if claimed.contains(item.clientUploadID) || item.isHandedToServer {
        snapshot.inFlight.insert(item.assetLocalIdentifier)
      } else {
        snapshot.queued.insert(item.assetLocalIdentifier)
      }
    }
    return snapshot
  }

  /// 送信を始める前に呼ぶ。キューから外された項目や、すでに送信中の項目は nil を返す。
  /// 取り出しと取り外しは同じ actor で順に処理されるので、外した写真が後から送られることはない
  func claim(_ id: UUID) throws -> UploadItem? {
    guard !claimed.contains(id), let item = try load().first(where: { $0.clientUploadID == id })
    else { return nil }
    claimed.insert(id)
    return item
  }

  func release(_ id: UUID) {
    claimed.remove(id)
  }

  /// まだ送り始めていない写真だけをキューから外す。失敗した写真は失敗の操作に任せる
  func removeIfQueued(assetLocalIdentifier: String) throws -> Bool {
    let current = try load()
    guard
      let item = current.first(where: { $0.assetLocalIdentifier == assetLocalIdentifier }),
      item.failure == nil, item.stage == .pending, !claimed.contains(item.clientUploadID)
    else { return false }
    try save(current.filter { $0.clientUploadID != item.clientUploadID })
    if let path = item.preparedFilePath { try? FileManager.default.removeItem(atPath: path) }
    return true
  }

  /// 新しく送信待ちに加わった枚数を返す。すでに待っている写真は数えない
  @discardableResult
  func enqueue(_ newItems: [UploadItem]) throws -> Int {
    var current = try load()
    let before = current.count
    var existing = Set(current.map(\.assetLocalIdentifier))
    for item in newItems where existing.insert(item.assetLocalIdentifier).inserted {
      current.append(item)
    }
    try save(current)
    return current.count - before
  }

  func update(_ item: UploadItem) throws {
    var current = try load()
    guard let index = current.firstIndex(where: { $0.clientUploadID == item.clientUploadID }) else {
      return
    }
    current[index] = item
    try save(current)
  }

  func updateStage(_ id: UUID, stage: UploadItem.Stage) throws {
    var current = try load()
    guard let index = current.firstIndex(where: { $0.clientUploadID == id }) else { return }
    current[index].stage = stage
    try save(current)
  }

  func updateFailure(_ id: UUID, failure: UploadFailure) throws {
    var current = try load()
    guard let index = current.firstIndex(where: { $0.clientUploadID == id }) else { return }
    current[index].stage = .failed(message: failure.message)
    current[index].failure = failure
    try save(current)
  }

  func retry(_ id: UUID) throws {
    var current = try load()
    guard let index = current.firstIndex(where: { $0.clientUploadID == id }) else { return }
    if current[index].failure?.requiresRepreparation == true {
      if let path = current[index].preparedFilePath,
        FileManager.default.fileExists(atPath: path)
      {
        try FileManager.default.removeItem(atPath: path)
      }
      current[index].preparedFilePath = nil
      current[index].contentType = nil
      current[index].size = nil
      current[index].sha256 = nil
      current[index].width = nil
      current[index].height = nil
      current[index].clientUploadID = UUID()
    }
    current[index].stage = .pending
    current[index].failure = nil
    try save(current)
  }

  /// code を渡すと、その失敗だけをやり直す
  func retryAllFailed(code: String? = nil) throws {
    for item in try load() {
      guard let failure = item.failure, code == nil || failure.code == code else { continue }
      try retry(item.clientUploadID)
    }
  }

  func remove(_ id: UUID) throws {
    claimed.remove(id)
    try save(try load().filter { $0.clientUploadID != id })
  }

  private func load() throws -> [UploadItem] {
    if let values { return values }
    guard FileManager.default.fileExists(atPath: fileURL.path) else {
      values = []
      return []
    }
    let decoded = try JSONDecoder().decode([UploadItem].self, from: Data(contentsOf: fileURL))
    values = decoded
    return decoded
  }

  private func save(_ items: [UploadItem]) throws {
    try FileManager.default.createDirectory(
      at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true
    )
    try JSONEncoder().encode(items).write(to: fileURL, options: .atomic)
    values = items
  }
}
