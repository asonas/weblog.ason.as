import CoreLocation
import XCTest

@testable import PhotoInbox

final class RecordingWarningTests: XCTestCase {
  func testNothingIsWarnedWhileRecordingIsOffOrFullyAllowed() {
    XCTAssertEqual(
      RecordingWarning.current(
        isRecording: false, authorization: .denied, accuracy: .reducedAccuracy), [])
    XCTAssertEqual(
      RecordingWarning.current(
        isRecording: true, authorization: .authorizedAlways, accuracy: .fullAccuracy), [])
  }

  func testRecordingThatSilentlyStopsInTheBackgroundIsWarned() {
    XCTAssertEqual(
      RecordingWarning.current(
        isRecording: true, authorization: .authorizedWhenInUse, accuracy: .fullAccuracy),
      [.whenInUseOnly])
    XCTAssertEqual(
      RecordingWarning.current(
        isRecording: true, authorization: .denied, accuracy: .fullAccuracy), [.denied])
  }

  func testApproximateLocationIsWarnedBecauseTheTimelineWouldShowNothing() {
    XCTAssertEqual(
      RecordingWarning.current(
        isRecording: true, authorization: .authorizedAlways, accuracy: .reducedAccuracy),
      [.reducedAccuracy])
    XCTAssertEqual(
      RecordingWarning.current(
        isRecording: true, authorization: .authorizedWhenInUse, accuracy: .reducedAccuracy),
      [.whenInUseOnly, .reducedAccuracy])
  }

  func testWaitingForAPermissionAnswerIsNotSomethingToFixInSettings() {
    let warnings = RecordingWarning.current(
      isRecording: true, authorization: .notDetermined, accuracy: .fullAccuracy)

    XCTAssertEqual(warnings, [.checking])
    XCTAssertFalse(warnings.contains(where: \.canBeFixedInSettings))
  }
}
