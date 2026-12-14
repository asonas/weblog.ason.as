import SwiftUI
import UIKit

struct SettingsView: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(UploadCoordinator.self) private var uploads
  @State private var pairingCode = ""
  @State private var paired = (try? Credentials.loadToken()) != nil
  @State private var isPairing = false
  @State private var errorMessage: String?

  var body: some View {
    NavigationStack {
      Form {
        Section("weblog.ason.as") {
          if paired {
            Label("接続済み", systemImage: "checkmark.circle.fill")
              .foregroundStyle(.green)
            Button("接続し直す") { paired = false }
          } else {
            TextField("12文字のペアリングコード", text: $pairingCode)
              .textInputAutocapitalization(.characters)
              .keyboardType(.asciiCapable)
              .autocorrectionDisabled()
              .font(.body.monospaced())
              .accessibilityLabel("ペアリングコード")
              .onChange(of: pairingCode) { _, value in
                let cleaned = PairingCode.normalize(value)
                if cleaned != value { pairingCode = cleaned }
              }
            Text("管理画面の「端末」で「新たにペアリング」を押し、表示された12文字のコードを入力してください。")
              .font(.caption).foregroundStyle(.secondary)
            Button(isPairing ? "接続中" : "接続") { Task { await pair() } }
              .disabled(!PairingCode.isComplete(pairingCode) || isPairing)
          }
          if let errorMessage {
            Text(errorMessage).foregroundStyle(.red)
          }
        }
      }
      .navigationTitle("設定")
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("完了") { dismiss() }
        }
      }
    }
  }

  private func pair() async {
    isPairing = true
    defer { isPairing = false }
    do {
      let response = try await MobileAPIClient(
        baseURL: URL(string: "https://weblog.ason.as")!
      ).exchangePairing(code: pairingCode, deviceName: UIDevice.current.name)
      try Credentials.saveToken(response.token)
      paired = true
      errorMessage = nil
      // 待っていた写真の送信は接続の完了を待たせない
      Task { await uploads.pairingCompleted() }
    } catch {
      errorMessage = PairingCode.failureMessage(for: error)
    }
  }
}
