import XCTest

@testable import PhotoInbox

final class PairingCodeTests: XCTestCase {
  func testTypedOrPastedCodesAreCleanedBeforeTheyAreSent() {
    XCTAssertEqual(PairingCode.normalize("abcd efgh 2345"), "ABCDEFGH2345")
    XCTAssertEqual(PairingCode.normalize(" ABCD-EFGH-2345\n"), "ABCDEFGH2345")
    XCTAssertEqual(PairingCode.normalize("ＡＢＣＤＥＦＧＨ２３４５"), "ABCDEFGH2345")
    XCTAssertEqual(PairingCode.normalize("ＡＢＣＤ　ＥＦＧＨ　２３４５"), "ABCDEFGH2345")
  }

  func testOnlyAnAsciiCodeOfTwelveCharactersCanBeSent() {
    XCTAssertTrue(PairingCode.isComplete("abcd efgh 2345"))
    XCTAssertFalse(PairingCode.isComplete("ABCDEFGH234"))
    XCTAssertFalse(PairingCode.isComplete("あいうえおかきくけこさし"))
  }

  func testEachFailureTellsTheAuthorWhatToDoNext() {
    let wrongOrExpired = PairingCode.failureMessage(
      for: MobileAPIError.server(status: 410, problem: nil))
    let tooMany = PairingCode.failureMessage(for: MobileAPIError.server(status: 429, problem: nil))
    let offline = PairingCode.failureMessage(for: URLError(.notConnectedToInternet))

    XCTAssertTrue(wrongOrExpired.contains("有効期限"))
    XCTAssertTrue(tooMany.contains("上限"))
    XCTAssertTrue(offline.contains("通信できませんでした"))
    XCTAssertEqual(Set([wrongOrExpired, tooMany, offline]).count, 3)
  }
}
