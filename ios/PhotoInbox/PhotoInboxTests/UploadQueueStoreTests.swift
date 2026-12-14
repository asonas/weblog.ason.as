import XCTest

@testable import PhotoInbox

final class UploadQueueStoreTests: XCTestCase {
  func testQueueRestoresClientIDAndProgressAfterRelaunch() async throws {
    let directory = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let fileURL = directory.appending(path: "queue.json")
    let clientID = UUID()
    let item = UploadItem(
      clientUploadID: clientID,
      assetLocalIdentifier: "asset-1",
      capturedAt: Date(timeIntervalSince1970: 1_700_000_000)
    )

    let firstStore = UploadQueueStore(fileURL: fileURL)
    try await firstStore.enqueue([item])
    try await firstStore.updateStage(clientID, stage: .uploading(uploadID: "server-upload"))

    let restored = try await UploadQueueStore(fileURL: fileURL).items()

    XCTAssertEqual(restored.count, 1)
    XCTAssertEqual(restored[0].clientUploadID, clientID)
    XCTAssertEqual(restored[0].stage, .uploading(uploadID: "server-upload"))
  }

  func testEnqueueKeepsTheFirstUploadForAnAsset() async throws {
    let fileURL = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString)
    let firstID = UUID()
    let first = UploadItem(
      clientUploadID: firstID,
      assetLocalIdentifier: "asset-1",
      capturedAt: .now
    )
    let duplicate = UploadItem(
      clientUploadID: UUID(),
      assetLocalIdentifier: "asset-1",
      capturedAt: .now
    )
    let store = UploadQueueStore(fileURL: fileURL)

    let added = try await store.enqueue([first])
    let addedAgain = try await store.enqueue([duplicate])
    XCTAssertEqual(added, 1)
    XCTAssertEqual(addedAgain, 0, "a photo that is already waiting is not counted again")

    let stored = try await store.items()
    XCTAssertEqual(stored.count, 1)
    XCTAssertEqual(stored[0].clientUploadID, firstID)
  }

  func testRejectedPhotoRestoresDiagnosticAndRequiresExplicitRetry() async throws {
    let fileURL = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString)
    let preparedFileURL = FileManager.default.temporaryDirectory
      .appending(path: "\(UUID().uuidString).png")
    try Data("oversized png".utf8).write(to: preparedFileURL)
    let clientID = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(
        clientUploadID: clientID,
        assetLocalIdentifier: "asset-1",
        capturedAt: .now,
        preparedFilePath: preparedFileURL.path,
        contentType: "image/png",
        size: 27_516_528,
        sha256: String(repeating: "a", count: 64)
      )
    ])
    let failure = UploadFailure(
      code: "invalid_upload_size",
      field: "size",
      message: "写真のサイズ情報が不正です。もう一度選び直してください。",
      requestID: "request-1",
      automaticallyRetryable: false
    )

    try await store.updateFailure(clientID, failure: failure)

    let restoredStore = UploadQueueStore(fileURL: fileURL)
    let restoredItems = try await restoredStore.items()
    let rejected = try XCTUnwrap(restoredItems.first)
    XCTAssertEqual(rejected.failure, failure)
    XCTAssertFalse(rejected.shouldAttemptAutomatically)

    try await restoredStore.retry(clientID)

    let retriedItems = try await restoredStore.items()
    let retried = try XCTUnwrap(retriedItems.first)
    XCTAssertNotEqual(retried.clientUploadID, clientID)
    XCTAssertEqual(retried.stage, .pending)
    XCTAssertNil(retried.failure)
    XCTAssertNil(retried.preparedFilePath)
    XCTAssertNil(retried.contentType)
    XCTAssertNil(retried.size)
    XCTAssertNil(retried.sha256)
    XCTAssertFalse(FileManager.default.fileExists(atPath: preparedFileURL.path))
    XCTAssertTrue(retried.shouldAttemptAutomatically)
  }

  func testChecksumRejectionRepreparesWithANewClientID() async throws {
    let fileURL = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString)
    let preparedFileURL = FileManager.default.temporaryDirectory
      .appending(path: "\(UUID().uuidString).webp")
    try Data("invalid webp".utf8).write(to: preparedFileURL)
    let clientID = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(
        clientUploadID: clientID,
        assetLocalIdentifier: "asset-1",
        capturedAt: .now,
        preparedFilePath: preparedFileURL.path,
        contentType: "image/webp",
        size: 12,
        sha256: String(repeating: "a", count: 64)
      )
    ])
    try await store.updateFailure(
      clientID,
      failure: UploadFailure(
        code: "invalid_sha256",
        field: "sha256",
        message: "写真データの確認に失敗しました。",
        automaticallyRetryable: false
      )
    )

    try await store.retry(clientID)

    let items = try await store.items()
    let retried = try XCTUnwrap(items.first)
    XCTAssertNotEqual(retried.clientUploadID, clientID)
    XCTAssertNil(retried.preparedFilePath)
    XCTAssertNil(retried.contentType)
    XCTAssertNil(retried.size)
    XCTAssertNil(retried.sha256)
    XCTAssertFalse(FileManager.default.fileExists(atPath: preparedFileURL.path))
  }

  func testRetryKeepsPreparedWebPAfterUnrelatedPermanentFailure() async throws {
    let fileURL = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString)
    let preparedFileURL = FileManager.default.temporaryDirectory
      .appending(path: "\(UUID().uuidString).webp")
    try Data("prepared webp".utf8).write(to: preparedFileURL)
    let clientID = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(
        clientUploadID: clientID,
        assetLocalIdentifier: "asset-1",
        capturedAt: .now,
        preparedFilePath: preparedFileURL.path,
        contentType: "image/webp",
        size: 13,
        sha256: String(repeating: "b", count: 64)
      )
    ])
    try await store.updateFailure(
      clientID,
      failure: UploadFailure(
        code: "invalid_captured_at_source",
        field: "captured_at_source",
        message: "写真の撮影日時情報が不正です。",
        automaticallyRetryable: false
      )
    )

    try await store.retry(clientID)

    let items = try await store.items()
    let retried = try XCTUnwrap(items.first)
    XCTAssertEqual(retried.clientUploadID, clientID)
    XCTAssertEqual(retried.preparedFilePath, preparedFileURL.path)
    XCTAssertTrue(FileManager.default.fileExists(atPath: preparedFileURL.path))
  }

  func testRetryKeepsPreparedWebPAfterTransientFailure() async throws {
    let fileURL = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString)
    let preparedFileURL = FileManager.default.temporaryDirectory
      .appending(path: "\(UUID().uuidString).webp")
    try Data("prepared webp".utf8).write(to: preparedFileURL)
    let clientID = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(
        clientUploadID: clientID,
        assetLocalIdentifier: "asset-1",
        capturedAt: .now,
        preparedFilePath: preparedFileURL.path,
        contentType: "image/webp",
        size: 13,
        sha256: String(repeating: "b", count: 64)
      )
    ])
    try await store.updateFailure(
      clientID,
      failure: UploadFailure(
        message: "一時的に送信できませんでした。",
        automaticallyRetryable: true
      )
    )

    try await store.retry(clientID)

    let items = try await store.items()
    let retried = try XCTUnwrap(items.first)
    XCTAssertEqual(retried.preparedFilePath, preparedFileURL.path)
    XCTAssertEqual(retried.contentType, "image/webp")
    XCTAssertEqual(retried.size, 13)
    XCTAssertEqual(retried.sha256, String(repeating: "b", count: 64))
    XCTAssertTrue(FileManager.default.fileExists(atPath: preparedFileURL.path))
  }

  func testTakingAQueuedPhotoOutMeansItIsNeverSent() async throws {
    let fileURL = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let keptID = UUID()
    let droppedID = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(clientUploadID: keptID, assetLocalIdentifier: "kept", capturedAt: .now),
      UploadItem(clientUploadID: droppedID, assetLocalIdentifier: "dropped", capturedAt: .now),
    ])
    // processQueue works through a list it read before the tap
    let staleList = try await store.items()

    let removed = try await store.removeIfQueued(assetLocalIdentifier: "dropped")

    XCTAssertTrue(removed)
    for item in staleList where item.assetLocalIdentifier == "dropped" {
      let claimed = try await store.claim(item.clientUploadID)
      XCTAssertNil(claimed, "a photo taken out of the queue must not be claimed for sending")
    }
    let remaining = try await UploadQueueStore(fileURL: fileURL).items()
    XCTAssertEqual(remaining.map(\.assetLocalIdentifier), ["kept"])
  }

  func testAPhotoBeingSentCannotBeTakenOutAndIsReportedAsInFlight() async throws {
    let fileURL = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let id = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(clientUploadID: id, assetLocalIdentifier: "sending", capturedAt: .now)
    ])
    let waiting = try await store.snapshot()
    XCTAssertEqual(waiting.queued, ["sending"])
    XCTAssertEqual(waiting.inFlight, [])

    let claimed = try await store.claim(id)
    XCTAssertNotNil(claimed)
    let claimedAgain = try await store.claim(id)
    XCTAssertNil(claimedAgain, "the same photo must not be sent twice at once")
    let removedWhileSending = try await store.removeIfQueued(assetLocalIdentifier: "sending")
    XCTAssertFalse(removedWhileSending)
    let sending = try await store.snapshot()
    XCTAssertEqual(sending.queued, [])
    XCTAssertEqual(sending.inFlight, ["sending"])
    XCTAssertEqual(sending.count, 1)

    await store.release(id)

    let released = try await store.snapshot()
    XCTAssertEqual(released.queued, ["sending"])
    let removedAfterRelease = try await store.removeIfQueued(assetLocalIdentifier: "sending")
    XCTAssertTrue(removedAfterRelease)
  }

  func testAPhotoAlreadyHandedToTheServerStaysInFlightAfterRelaunch() async throws {
    let fileURL = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let id = UUID()
    let first = UploadQueueStore(fileURL: fileURL)
    try await first.enqueue([
      UploadItem(clientUploadID: id, assetLocalIdentifier: "handed-over", capturedAt: .now)
    ])
    try await first.updateStage(id, stage: .uploading(uploadID: "server-upload"))

    let relaunched = UploadQueueStore(fileURL: fileURL)
    let snapshot = try await relaunched.snapshot()
    let removed = try await relaunched.removeIfQueued(assetLocalIdentifier: "handed-over")

    XCTAssertEqual(snapshot.inFlight, ["handed-over"])
    XCTAssertEqual(snapshot.queued, [])
    XCTAssertFalse(
      removed, "the bytes may already be at the server, so it cannot be shown as excluded")
  }

  func testAFailedPhotoIsNotQueuedAndIsLeftToTheFailureActions() async throws {
    let fileURL = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let id = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(clientUploadID: id, assetLocalIdentifier: "failed", capturedAt: .now)
    ])
    let failure = UploadFailure(message: "失敗", automaticallyRetryable: false)
    try await store.updateFailure(id, failure: failure)

    let snapshot = try await store.snapshot()
    let removed = try await store.removeIfQueued(assetLocalIdentifier: "failed")

    XCTAssertEqual(snapshot.failures["failed"], failure)
    XCTAssertEqual(snapshot.queued, [])
    XCTAssertEqual(snapshot.inFlight, [])
    XCTAssertFalse(removed)
  }

  func testRetryAllRequeuesEveryFailedPhotoAndKeepsTheOrder() async throws {
    let fileURL = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let transientID = UUID()
    let rejectedID = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(clientUploadID: transientID, assetLocalIdentifier: "transient", capturedAt: .now),
      UploadItem(clientUploadID: rejectedID, assetLocalIdentifier: "rejected", capturedAt: .now),
      UploadItem(assetLocalIdentifier: "waiting", capturedAt: .now),
    ])
    try await store.updateFailure(
      transientID, failure: UploadFailure(message: "圏外", automaticallyRetryable: true))
    try await store.updateFailure(
      rejectedID,
      failure: UploadFailure(
        code: "invalid_sha256", message: "確認に失敗", automaticallyRetryable: false))

    try await store.retryAllFailed()

    let snapshot = try await store.snapshot()
    XCTAssertEqual(snapshot.failures, [:])
    XCTAssertEqual(snapshot.queued, ["transient", "rejected", "waiting"])
    let items = try await store.items()
    XCTAssertEqual(items.map(\.assetLocalIdentifier), ["transient", "rejected", "waiting"])
    XCTAssertTrue(items.allSatisfy(\.shouldAttemptAutomatically))
  }

  func testReconnectingRetriesOnlyThePhotosRejectedForALostConnection() async throws {
    let fileURL = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let disconnectedID = UUID()
    let rejectedID = UUID()
    let store = UploadQueueStore(fileURL: fileURL)
    try await store.enqueue([
      UploadItem(
        clientUploadID: disconnectedID, assetLocalIdentifier: "disconnected", capturedAt: .now),
      UploadItem(clientUploadID: rejectedID, assetLocalIdentifier: "rejected", capturedAt: .now),
    ])
    try await store.updateFailure(
      disconnectedID,
      failure: UploadFailure(
        code: UploadFailure.unauthorizedCode, message: "接続が解除されています。",
        automaticallyRetryable: false))
    let rejection = UploadFailure(
      code: "unsupported_content_type", message: "この写真形式には対応していません。",
      automaticallyRetryable: false)
    try await store.updateFailure(rejectedID, failure: rejection)

    try await store.retryAllFailed(code: UploadFailure.unauthorizedCode)

    let snapshot = try await store.snapshot()
    XCTAssertEqual(snapshot.queued, ["disconnected"])
    XCTAssertEqual(snapshot.failures, ["rejected": rejection])
  }

  func testTransientBackgroundUploadFailuresRemainAutomaticallyRetryable() {
    XCTAssertTrue(
      UploadFailure(error: BackgroundUploadError.invalidResponse).automaticallyRetryable)
    XCTAssertTrue(UploadFailure(error: BackgroundUploadError.status(503)).automaticallyRetryable)
    XCTAssertFalse(UploadFailure(error: BackgroundUploadError.status(403)).automaticallyRetryable)
  }
}
