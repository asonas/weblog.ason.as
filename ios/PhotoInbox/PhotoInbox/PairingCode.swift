import Foundation

/// 管理画面が発行する12文字のペアリングコード
enum PairingCode {
  static let length = 12

  /// 全角を半角にし、英数字以外（空白・ハイフン・改行・仮名）を除いて大文字にする。
  /// サーバーは受け取った文字列をそのまま照合するので、手入力で混ざりやすい文字はここで落とす
  static func normalize(_ raw: String) -> String {
    let halfwidth = raw.applyingTransform(.fullwidthToHalfwidth, reverse: false) ?? raw
    return String(
      halfwidth.unicodeScalars.filter {
        $0.isASCII && ($0.properties.isAlphabetic || ("0"..."9").contains($0))
      }
    ).uppercased()
  }

  static func isComplete(_ raw: String) -> Bool {
    normalize(raw).count == length
  }

  /// 接続に失敗した理由を、作者が次にすることが分かる文言にする
  static func failureMessage(for error: Error) -> String {
    if error is URLError {
      return "通信できませんでした。電波の良い場所でもう一度お試しください。"
    }
    if error is CredentialsError {
      return "接続できましたが、端末に保存できませんでした。管理画面で新しいコードを発行して、もう一度お試しください。"
    }
    if case MobileAPIError.server(let status, _) = error {
      switch status {
      case 410:
        return "コードが違うか、有効期限が切れているか、すでに使われています。入力を確認して、直らなければ管理画面で新しいコードを発行してください。"
      case 429:
        return "コードの入力を間違えた回数が上限に達しました。管理画面で新しいコードを発行してください。"
      case 500...:
        return "サーバーで問題が起きています。しばらくしてからもう一度お試しください。"
      default:
        break
      }
    }
    return "接続できませんでした。コードを確認してください。"
  }
}
