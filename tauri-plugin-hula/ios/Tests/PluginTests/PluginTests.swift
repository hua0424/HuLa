import XCTest
@testable import tauri_plugin_hula

@available(iOS 14, *)
final class HulaPluginTests: XCTestCase {
    func testPluginInit() throws {
        let plugin = HulaPlugin()
        XCTAssertNotNil(plugin)
    }
}
