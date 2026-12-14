import SwiftUI

/// 設定の入口。どのタブでも右上の歯車から同じ設定画面を開く
struct SettingsButton: View {
  @State private var showing = false

  var body: some View {
    Button {
      showing = true
    } label: {
      Image(systemName: "gearshape")
    }
    .accessibilityLabel("設定")
    .sheet(isPresented: $showing) { SettingsView() }
  }
}
