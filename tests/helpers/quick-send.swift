import Foundation

@main
struct QuickSendCheck {
    static func main() async throws {
        let office = Office(pid: getpid(), port: UInt16(CommandLine.arguments[1])!)
        let images = try CommandLine.arguments.dropFirst(3).map { try Data(contentsOf: URL(filePath: $0)) }
        if let error = await office.send(CommandLine.arguments[2], images: images) { print(error) }
    }
}
