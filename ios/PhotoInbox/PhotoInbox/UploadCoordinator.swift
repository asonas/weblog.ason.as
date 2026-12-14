import BackgroundTasks
import Foundation
import Observation
@preconcurrency import Photos
import UIKit

@MainActor
@Observable
final class UploadCoordinator {
  private(set) var pendingCount = 0
  private(set) var isSending = false
  /// 接続情報（トークン）が端末にあるか。無いと送信は始まらない
  private(set) var isPaired = (try? Credentials.loadToken()) != nil
  private(set) var lastError: String?
  /// 「すべて送る」を押した直後の確認。キューが一巡したら消える
  private(set) var queuedNotice: String?
  private(set) var failuresByAssetID: [String: UploadFailure] = [:]
  /// 送信待ちで、タップして送信対象から外せる写真
  private(set) var queuedAssetIDs: Set<String> = []
  /// 送信中、またはサーバーへ渡し始めていて、外せない写真
  private(set) var inFlightAssetIDs: Set<String> = []
  private let store: UploadQueueStore
  private let library: PhotoLibrary
  private let selection: PhotoSelectionStore
  private let preparer = ImagePreparer()
  private let uploader = BackgroundUploader.shared
  private let queueDirectory: URL

  init(library: PhotoLibrary, selection: PhotoSelectionStore) {
    self.library = library
    self.selection = selection
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[
      0]
    queueDirectory = support.appending(path: "PhotoInbox", directoryHint: .isDirectory)
    store = UploadQueueStore(fileURL: queueDirectory.appending(path: "queue.json"))
  }

  func restoreAndRetry() async {
    await refreshState()
    guard (try? Credentials.loadToken()) != nil else { return }
    await processQueue()
  }

  /// 設定で接続できた。接続前から待っていた写真をすぐ送り始める
  func pairingCompleted() async {
    try? await store.retryAllFailed(code: UploadFailure.unauthorizedCode)
    await restoreAndRetry()
  }

  func enqueue(_ photos: [LibraryPhoto]) async {
    lastError = nil
    do {
      let added = try await store.enqueue(
        photos.map {
          UploadItem(
            assetLocalIdentifier: $0.id,
            capturedAt: $0.capturedAt,
            capturedAtSource: $0.capturedAtSource
          )
        })
      if added > 0 { queuedNotice = "\(added)枚を送信キューに追加しました" }
      await refreshState()
      await scheduleRetry()
      await processQueue()
    } catch {
      lastError = "送信待ちの一覧を保存できませんでした。アプリを再起動してもう一度お試しください。"
    }
  }

  func processQueue() async {
    guard !isSending, let token = try? Credentials.loadToken() else { return }
    isSending = true
    lastError = nil
    // 画面を閉じた後も、OSが許す間は次の写真へ進む
    let background = BackgroundTaskLease(name: "weblog.upload-queue")
    defer {
      background.end()
      isSending = false
      queuedNotice = nil
    }
    let api = MobileAPIClient(baseURL: URL(string: "https://weblog.ason.as")!, token: token)
    let items = (try? await store.items()) ?? []
    for listed in items where listed.shouldAttemptAutomatically {
      // 一覧を読んだ後に外された写真は、ここで取り出せず送られない
      guard let item = try? await store.claim(listed.clientUploadID) else { continue }
      await refreshState()
      do {
        try await send(item, api: api)
        try await store.remove(item.clientUploadID)
      } catch {
        let failure = UploadFailure(error: error)
        try? await store.updateFailure(item.clientUploadID, failure: failure)
        lastError = failure.message
        if failure.automaticallyRetryable { await scheduleRetry() }
      }
      await store.release(item.clientUploadID)
      await refreshState()
    }
  }

  /// 送信待ちの写真をタップで外す。送信中の写真は外せないので何もしない
  func dequeue(assetID: String) async {
    let removed = (try? await store.removeIfQueued(assetLocalIdentifier: assetID)) ?? false
    if removed { selection.exclude(assetID) }
    await refreshState()
  }

  func retryFailed(assetID: String) async {
    guard !isSending else { return }
    guard
      let item = try? await store.items().first(where: {
        $0.assetLocalIdentifier == assetID && $0.failure != nil
      })
    else { return }
    try? await store.retry(item.clientUploadID)
    await refreshState()
    await processQueue()
  }

  func retryAllFailed() async {
    guard !isSending else { return }
    try? await store.retryAllFailed()
    await refreshState()
    await processQueue()
  }

  func excludeFailed(assetID: String) async {
    guard !isSending else { return }
    guard
      let item = try? await store.items().first(where: {
        $0.assetLocalIdentifier == assetID && $0.failure != nil
      })
    else { return }
    try? await store.remove(item.clientUploadID)
    selection.exclude(assetID)
    await refreshState()
  }

  private func send(_ original: UploadItem, api: MobileAPIClient) async throws {
    var item = original
    let prepared: PreparedPhoto
    if let path = item.preparedFilePath,
      let type = item.contentType,
      let size = item.size,
      let sha = item.sha256,
      FileManager.default.fileExists(atPath: path)
    {
      prepared = .init(
        fileURL: URL(filePath: path), contentType: type, size: size, sha256: sha,
        width: item.width, height: item.height)
    } else {
      guard let asset = library.asset(identifier: item.assetLocalIdentifier) else {
        throw ImagePreparationError.unavailable
      }
      prepared = try await preparer.prepare(
        asset: asset, directory: queueDirectory.appending(path: "prepared"), id: item.clientUploadID
      )
      item.preparedFilePath = prepared.fileURL.path
      item.contentType = prepared.contentType
      item.size = prepared.size
      item.sha256 = prepared.sha256
      item.width = prepared.width
      item.height = prepared.height
      try await store.update(item)
    }
    let signed = try await api.createUpload(
      .init(
        clientUploadID: item.clientUploadID,
        contentType: prepared.contentType,
        size: prepared.size,
        sha256: prepared.sha256,
        capturedAt: item.capturedAt,
        capturedAtSource: item.capturedAtSource,
        width: prepared.width,
        height: prepared.height
      ))
    try await store.updateStage(item.clientUploadID, stage: .uploading(uploadID: signed.uploadID))
    try await uploader.upload(fileURL: prepared.fileURL, to: signed)
    try await store.updateStage(item.clientUploadID, stage: .completing(uploadID: signed.uploadID))
    try await api.complete(uploadID: signed.uploadID)
    selection.markUploaded([item.assetLocalIdentifier])
    try? FileManager.default.removeItem(at: prepared.fileURL)
  }

  private func refreshState() async {
    isPaired = (try? Credentials.loadToken()) != nil
    let snapshot = (try? await store.snapshot()) ?? QueueSnapshot()
    pendingCount = snapshot.count
    failuresByAssetID = snapshot.failures
    queuedAssetIDs = snapshot.queued
    inFlightAssetIDs = snapshot.inFlight
  }

  private func scheduleRetry() async {
    let request = BGProcessingTaskRequest(identifier: "com.asonas.weblog.PhotoInbox.retry-uploads")
    request.requiresNetworkConnectivity = true
    request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    try? await BGTaskScheduler.shared.submitTaskRequest(request)
  }
}

/// 送信中にアプリが背景へ移っても、OSが打ち切るまで処理を続けるための延長
@MainActor
private final class BackgroundTaskLease {
  private var identifier = UIBackgroundTaskIdentifier.invalid

  init(name: String) {
    identifier = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
      // 時間切れ。ここで終えないとOSがアプリを終了する
      self?.end()
    }
  }

  func end() {
    guard identifier != .invalid else { return }
    UIApplication.shared.endBackgroundTask(identifier)
    identifier = .invalid
  }
}
