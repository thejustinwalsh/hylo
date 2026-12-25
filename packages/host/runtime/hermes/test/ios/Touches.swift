import XCTest

/// Touches the screen of the simulator for play-touch.ts. Each line of the file HYLO_TOUCHES is
/// "tap x y", "double x y", "drag x y x2 y2" (parts of the screen, 0 to 1), "wait seconds", "home",
/// "type text" on the keyboard's keys (space, return and delete by name) or "end".
final class Touches: XCTestCase {
  func testTouches() throws {
    let environment = ProcessInfo.processInfo.environment
    let app = XCUIApplication(bundleIdentifier: environment["HYLO_APP"]!)
    let file = environment["HYLO_TOUCHES"]!
    let screen = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    func at(_ x: String, _ y: String) -> XCUICoordinate {
      screen.coordinate(withNormalizedOffset: CGVector(dx: Double(x)!, dy: Double(y)!))
    }
    if app.state != .runningForeground { app.activate() }
    try "ready".write(toFile: file + ".ready", atomically: true, encoding: .utf8)
    var done = 0
    let end = Date().addingTimeInterval(300)
    while Date() < end {
      let text = (try? String(contentsOfFile: file, encoding: .utf8)) ?? ""
      let lines = text.components(separatedBy: "\n").dropLast()
      if lines.count == done { Thread.sleep(forTimeInterval: 0.02) }
      while done < lines.count {
        let words = lines[done].components(separatedBy: " ")
        done += 1
        switch words[0] {
        case "tap": at(words[1], words[2]).tap()
        case "double": at(words[1], words[2]).doubleTap()
        case "drag": at(words[1], words[2]).press(forDuration: 0.01, thenDragTo: at(words[3], words[4]))
        case "wait": Thread.sleep(forTimeInterval: Double(words[1])!)
        case "type":
          for key in words.dropFirst() {
            let found = app.keyboards.keys[key].firstMatch
            (found.exists ? found : app.keyboards.buttons[key].firstMatch).tap()
          }
        case "home": XCUIDevice.shared.press(.home)
        case "end": return
        default: XCTFail("what is " + words[0])
        }
        try String(done).write(toFile: file + ".done", atomically: true, encoding: .utf8)
      }
    }
  }
}
