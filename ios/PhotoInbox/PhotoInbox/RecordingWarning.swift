import CoreLocation

/// 記録がONのまま、作者の操作なしには直らない位置情報の状態
enum RecordingWarning: Hashable {
  case checking
  case whenInUseOnly
  case denied
  case reducedAccuracy

  var message: String {
    switch self {
    case .checking:
      "位置情報の許可を確認しています。"
    case .whenInUseOnly:
      "位置情報が「使用中のみ」です。アプリを閉じると記録が止まります。設定で「常に」を選んでください。"
    case .denied:
      "位置情報が許可されていません。写真とメモはそのまま使えます。設定で許可すると記録できます。"
    case .reducedAccuracy:
      "「正確な位置情報」がオフです。おおよその位置は記録されても、地図と時系列には表示されません。設定でオンにしてください。"
    }
  }

  /// 設定アプリで直せる状態。許可の確認中は待つだけでよい
  var canBeFixedInSettings: Bool { self != .checking }

  static func current(
    isRecording: Bool, authorization: CLAuthorizationStatus, accuracy: CLAccuracyAuthorization
  ) -> [RecordingWarning] {
    guard isRecording else { return [] }
    switch authorization {
    case .denied, .restricted:
      return [.denied]
    case .authorizedWhenInUse:
      return accuracy == .reducedAccuracy ? [.whenInUseOnly, .reducedAccuracy] : [.whenInUseOnly]
    case .authorizedAlways:
      return accuracy == .reducedAccuracy ? [.reducedAccuracy] : []
    default:
      return [.checking]
    }
  }
}
