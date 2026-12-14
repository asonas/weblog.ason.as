import SwiftUI
import UIKit

/// 許可の変更をお願いする所に置く。このアプリの設定画面を開く
struct OpenAppSettingsButton: View {
  @Environment(\.openURL) private var openURL

  var body: some View {
    Button("設定を開く") {
      if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
    }
  }
}
