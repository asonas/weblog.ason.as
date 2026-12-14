import BackgroundTasks
import SwiftUI
import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
  /// 位置の監視でバックグラウンド起動された時も delegate を用意できるよう、画面より先に作る
  let recorder = LocationRecorder()

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    recorder.resume()
    return true
  }
}

@main
struct PhotoInboxApp: App {
  @UIApplicationDelegateAdaptor private var appDelegate: AppDelegate
  @Environment(\.scenePhase) private var scenePhase
  @State private var library: PhotoLibrary
  @State private var uploads: UploadCoordinator
  @State private var selection: PhotoSelectionStore

  init() {
    let library = PhotoLibrary()
    let selection = PhotoSelectionStore()
    let coordinator = UploadCoordinator(library: library, selection: selection)
    _library = State(initialValue: library)
    _uploads = State(initialValue: coordinator)
    _selection = State(initialValue: selection)
    BGTaskScheduler.shared.register(
      forTaskWithIdentifier: "com.asonas.weblog.PhotoInbox.retry-uploads",
      // The launch handler inherits MainActor isolation from App.init.
      using: .main
    ) { task in
      guard let processingTask = task as? BGProcessingTask else { return }
      let operation = Task { @MainActor in
        await coordinator.processQueue()
        processingTask.setTaskCompleted(success: true)
      }
      let expire: @MainActor @Sendable () -> Void = {
        processingTask.setTaskCompleted(success: false)
      }
      processingTask.expirationHandler = { @Sendable in
        operation.cancel()
        Task { @MainActor in expire() }
      }
    }
  }

  var body: some Scene {
    WindowGroup {
      TabView {
        PhotoGridView(library: library, uploads: uploads, selection: selection)
          .tabItem { Label("写真", systemImage: "photo") }
          .badge(uploads.failuresByAssetID.count)
        MemoListView()
          .tabItem { Label("メモ", systemImage: "note.text") }
        RecordView(recorder: appDelegate.recorder)
          .tabItem { Label("記録", systemImage: "location") }
          .badge(
            appDelegate.recorder.warnings.contains(where: \.canBeFixedInSettings)
              ? Text("!") : nil)
      }
      .environment(uploads)
      .task { await uploads.restoreAndRetry() }
      .onChange(of: scenePhase) { _, phase in
        // 電波の戻った前面復帰で、失敗して待っている写真を送り直す
        if phase == .active { Task { await uploads.restoreAndRetry() } }
      }
    }
  }
}
