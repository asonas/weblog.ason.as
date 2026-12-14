import SwiftUI

struct PhotoGridView: View {
  @Environment(\.scenePhase) private var scenePhase
  @Bindable var library: PhotoLibrary
  @Bindable var uploads: UploadCoordinator
  @Bindable var selection: PhotoSelectionStore
  @State private var showingSettings = false
  @State private var presentedFailure: PresentedUploadFailure?

  private let columns = [GridItem(.adaptive(minimum: 112, maximum: 180), spacing: 2)]

  var body: some View {
    ZStack {
      Color.black.ignoresSafeArea()
      content
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      HStack {
        Text("直近7日分の写真").font(.headline)
        Spacer()
        Button {
          showingSettings = true
        } label: {
          Image(systemName: "gearshape")
            .frame(width: 44, height: 44)
        }
        .accessibilityLabel("設定")
      }
      .padding(.horizontal)
      .background(.regularMaterial)
      .environment(\.colorScheme, .dark)
    }
    .safeAreaInset(edge: .bottom) { sendBar }
    .sheet(isPresented: $showingSettings) { SettingsView() }
    .alert(
      "写真を送信できませんでした",
      isPresented: Binding(
        get: { presentedFailure != nil },
        set: { if !$0 { presentedFailure = nil } }
      ),
      presenting: presentedFailure
    ) { presented in
      Button("再送") {
        Task { await uploads.retryFailed(assetID: presented.assetID) }
      }
      Button("送信対象から外す", role: .destructive) {
        Task { await uploads.excludeFailed(assetID: presented.assetID) }
      }
      Button("キャンセル", role: .cancel) {}
    } message: { presented in
      Text(presented.message)
    }
    .task {
      library.refreshAuthorizationAndPhotos()
    }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active {
        library.refreshAuthorizationAndPhotos()
      }
    }
    .onChange(of: library.photos.map(\.id)) { _, identifiers in
      selection.updatePhotos(identifiers)
    }
  }

  @ViewBuilder private var content: some View {
    if library.canRead {
      VStack(spacing: 0) {
        if library.authorizationStatus == .limited { limitedAccessNotice }
        photoGrid
      }
    } else {
      accessPrompt
    }
  }

  private var limitedAccessNotice: some View {
    HStack {
      Text("一部の写真だけを表示しています。").font(.caption).foregroundStyle(.white)
      Spacer()
      Button("写真を選び直す") { library.presentLimitedLibraryPicker() }.font(.caption)
    }
    .padding(.horizontal)
    .padding(.vertical, 8)
    .background(Color(white: 0.2))
  }

  @ViewBuilder private var accessPrompt: some View {
    switch library.authorizationStatus {
    case .denied:
      VStack(spacing: 12) {
        Text("写真へのアクセスが許可されていません。設定で「写真」を許可してください。")
          .multilineTextAlignment(.center)
          .foregroundStyle(.white)
        OpenAppSettingsButton().buttonStyle(.borderedProminent)
      }
      .padding()
    case .restricted:
      Text("この端末では写真へのアクセスが制限されています。")
        .multilineTextAlignment(.center)
        .foregroundStyle(.white)
        .padding()
    default:
      Button("写真へのアクセスを許可") { Task { await library.requestAccess() } }
        .buttonStyle(.borderedProminent)
    }
  }

  @ViewBuilder private var photoGrid: some View {
    if library.photos.isEmpty {
      ContentUnavailableView("直近7日分の写真はありません", systemImage: "photo")
        .environment(\.colorScheme, .dark)
    } else {
      photoScroll
    }
  }

  private var photoScroll: some View {
    ScrollView {
      LazyVStack(spacing: 0, pinnedViews: [.sectionHeaders]) {
        ForEach(PhotoDay.sections(for: library.photos)) { day in
          Section {
            LazyVGrid(columns: columns, spacing: 2) {
              ForEach(day.photos) { photo in
                PhotoCell(
                  photo: photo,
                  library: library,
                  status: selection.status(of: photo.id),
                  queue: queueState(of: photo.id),
                  failure: uploads.failuresByAssetID[photo.id],
                  failureActionsDisabled: uploads.isSending
                ) {
                  if let failure = uploads.failuresByAssetID[photo.id] {
                    presentedFailure = PresentedUploadFailure(assetID: photo.id, failure: failure)
                  } else if uploads.queuedAssetIDs.contains(photo.id) {
                    Task { await uploads.dequeue(assetID: photo.id) }
                  } else {
                    selection.toggle(photo.id)
                  }
                }
              }
            }
          } header: {
            Text(day.id, format: .dateTime.year().month().day())
              .font(.headline)
              .foregroundStyle(.white)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 16)
              .padding(.vertical, 12)
              .background(Color(white: 0.12))
              .accessibilityAddTraits(.isHeader)
          }
        }
      }
    }
  }

  private var sendBar: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let lastError = uploads.lastError {
        Text(lastError).font(.caption).foregroundStyle(.red)
      } else if let queuedNotice = uploads.queuedNotice {
        Text(queuedNotice).font(.caption)
      }
      if !uploads.isPaired {
        HStack {
          Text("未接続です。接続すると写真を送れます。").foregroundStyle(.orange)
          Button("接続する") { showingSettings = true }
        }
        .font(.caption)
      }
      HStack {
        Text("送信済み \(visibleUploadedCount)件・待機 \(waitingCount)件")
        if !uploads.failuresByAssetID.isEmpty {
          Menu {
            Button("失敗をすべて再送") { Task { await uploads.retryAllFailed() } }
            ForEach(presentedFailures) { presented in
              Button("\(presented.title): \(presented.failure.message)") {
                presentedFailure = presented
              }
            }
          } label: {
            Label(
              "失敗 \(uploads.failuresByAssetID.count)件", systemImage: "exclamationmark.triangle.fill"
            )
            .frame(minHeight: 44)
          }
          .tint(.orange)
          .disabled(uploads.isSending)
        } else {
          Text("失敗 0件")
        }
      }
      .font(.caption.monospacedDigit())
      .foregroundStyle(.secondary)
      HStack {
        Text("\(selection.selectedIDs.count)枚")
          .font(.headline.monospacedDigit())
        Spacer()
        Button(uploads.isSending ? "送信中" : "選択中を送る") {
          let selected = library.photos.filter { selection.selectedIDs.contains($0.id) }
          Task { await uploads.enqueue(selected) }
        }
        .buttonStyle(.borderedProminent)
        .disabled(selection.selectedIDs.isEmpty || uploads.isSending)
      }
    }
    .padding()
    .background(.ultraThinMaterial)
    .environment(\.colorScheme, .dark)
  }

  private func queueState(of assetID: String) -> PhotoQueueState {
    if uploads.inFlightAssetIDs.contains(assetID) { return .sending }
    if uploads.queuedAssetIDs.contains(assetID) { return .queued }
    return .idle
  }

  private var waitingCount: Int {
    max(uploads.pendingCount - uploads.failuresByAssetID.count, 0)
  }

  private var visibleUploadedCount: Int {
    selection.uploadedCount(in: library.photos.map(\.id))
  }

  private var presentedFailures: [PresentedUploadFailure] {
    let capturedAt = Dictionary(
      library.photos.map { ($0.id, $0.capturedAt) }, uniquingKeysWith: { first, _ in first })
    return uploads.failuresByAssetID.map {
      PresentedUploadFailure(assetID: $0.key, failure: $0.value, capturedAt: capturedAt[$0.key])
    }
    .sorted {
      ($0.capturedAt ?? .distantPast, $0.assetID) > ($1.capturedAt ?? .distantPast, $1.assetID)
    }
  }
}

private struct PresentedUploadFailure: Identifiable {
  let assetID: String
  let failure: UploadFailure
  var capturedAt: Date? = nil

  var id: String { assetID }
  /// 失敗した写真を見分ける手掛かり
  var title: String {
    guard let capturedAt else { return "写真" }
    return "\(capturedAt.formatted(.dateTime.month().day().hour().minute()))の写真"
  }
  var message: String {
    guard let requestID = failure.requestID else { return failure.message }
    return "\(failure.message)\n問い合わせID: \(requestID)"
  }
}

private enum PhotoQueueState {
  case idle
  /// 送信待ち。タップで外せる
  case queued
  /// 送信中。外せない
  case sending
}

private struct PhotoCell: View {
  @Environment(\.displayScale) private var displayScale
  let photo: LibraryPhoto
  let library: PhotoLibrary
  let status: PhotoSelectionStatus
  let queue: PhotoQueueState
  let failure: UploadFailure?
  let failureActionsDisabled: Bool
  let toggle: () -> Void
  @State private var image: UIImage?

  var body: some View {
    Button(action: toggle) {
      GeometryReader { geometry in
        ZStack(alignment: .topTrailing) {
          Group {
            if let image {
              Image(uiImage: image)
                .resizable()
                .scaledToFill()
            } else {
              Color.secondary.opacity(0.25)
            }
          }
          .frame(width: geometry.size.width, height: geometry.size.height)
          .clipped()
          .opacity(status == .selected || queue != .idle ? 1 : 0.55)
          if failure != nil {
            Image(systemName: "exclamationmark.triangle.fill")
              .font(.title3)
              .symbolRenderingMode(.palette)
              .foregroundStyle(.white, .orange)
              .padding(6)
          } else if queue == .sending {
            ProgressView()
              .controlSize(.small)
              .tint(.white)
              .padding(4)
              .background(.black.opacity(0.6), in: Circle())
              .padding(6)
          } else if queue == .queued {
            Image(systemName: "clock.fill")
              .font(.title3)
              .symbolRenderingMode(.palette)
              .foregroundStyle(.white, .indigo)
              .padding(6)
          } else if status == .selected {
            Image(systemName: "checkmark.circle.fill")
              .font(.title3)
              .symbolRenderingMode(.palette)
              .foregroundStyle(.white, .blue)
              .padding(6)
          } else if status == .uploaded {
            Image(systemName: "arrow.up.circle.fill")
              .font(.title3)
              .symbolRenderingMode(.palette)
              .foregroundStyle(.white, .green)
              .padding(6)
          } else {
            Image(systemName: "circle")
              .font(.title3)
              .foregroundStyle(.white)
              .shadow(color: .black.opacity(0.7), radius: 2)
              .padding(6)
          }
        }
      }
      .aspectRatio(1, contentMode: .fit)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(
      status == .uploaded || queue == .sending || (failure != nil && failureActionsDisabled)
    )
    .accessibilityLabel("\(photo.capturedAt.formatted(date: .omitted, time: .shortened))の写真")
    .accessibilityValue(accessibilityValue)
    .accessibilityHint(queue == .queued ? "タップすると送信待ちから外します" : "")
    .task {
      image = await library.thumbnail(
        for: photo, size: CGSize(width: 240 * displayScale, height: 240 * displayScale))
    }
  }

  private var accessibilityValue: String {
    if let failure { return "送信失敗。\(failure.message)" }
    switch queue {
    case .sending: return "送信中"
    case .queued: return "送信待ち"
    case .idle: break
    }
    return switch status {
    case .selected: "選択中"
    case .excluded: "除外"
    case .uploaded: "送信済み"
    }
  }
}
