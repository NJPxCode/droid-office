import Foundation

@main
struct QuickSendCheck {
    static func main() async {
        let office = Office(pid: getpid(), port: UInt16(CommandLine.arguments[1])!)
        if let error = await office.send("Plan the release") { print(error) }
    }
}
