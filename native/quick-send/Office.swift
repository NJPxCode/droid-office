import AppKit

struct Office: Decodable {
    let pid: pid_t
    let port: UInt16

    @MainActor static func current() async throws -> Office {
        let profile = CommandLine.arguments.first { $0.hasPrefix("--user-data-dir=") }
        let folder = profile.map { URL(filePath: String($0.dropFirst("--user-data-dir=".count))) }
            ?? URL.applicationSupportDirectory.appending(path: "com.nikships.droid-office")
        let file = folder.appending(path: "quick-send.json")
        let host = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let bundled = Bundle(url: host)?.bundleIdentifier == "com.nikships.droid-office"
        func endpoint() -> Office? {
            guard let data = try? Data(contentsOf: file),
                  let office = try? JSONDecoder().decode(Office.self, from: data),
                  office.port != 0, profile == nil || office.port != 4600,
                  let app = NSRunningApplication(processIdentifier: office.pid),
                  !app.isTerminated, !bundled || app.bundleURL == host else { return nil }
            return office
        }
        if let office = endpoint() { return office }
        guard profile == nil, bundled else { throw URLError(.cannotConnectToHost) }
        if !NSWorkspace.shared.runningApplications.contains(where: { $0.bundleURL == host }) {
            let config = NSWorkspace.OpenConfiguration()
            config.activates = false
            config.arguments = ["--quick-send"]
            _ = try await NSWorkspace.shared.openApplication(at: host, configuration: config)
        }
        for _ in 0..<150 {
            try await Task.sleep(for: .milliseconds(100))
            if let office = endpoint() { return office }
        }
        throw URLError(.timedOut)
    }

    private struct Response: Decodable {
        let t: String
        let requestId: String?
        let ok: Bool?
        let error: String?
        let workerId: String?
    }

    func send(_ prompt: String) async -> String? {
        let id = UUID().uuidString
        // A connection without a landing would silently give the first floor as context.
        let address = "127.0.0.1:\(port)"
        var request = URLRequest(url: URL(string: "ws://\(address)/ws?floor=@roof")!)
        request.setValue("http://\(address)", forHTTPHeaderField: "Origin")
        let session = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
        let socket = session.webSocketTask(with: request)
        socket.maximumMessageSize = 16 * 1024 * 1024
        socket.resume()
        let timeout = Task {
            try await Task.sleep(for: .seconds(15))
            socket.cancel()
        }
        defer {
            timeout.cancel()
            session.invalidateAndCancel()
        }
        var attempted = false
        do {
            while true {
                let data: Data
                switch try await socket.receive() {
                case .string(let text): data = Data(text.utf8)
                case .data(let bytes): data = bytes
                @unknown default: continue
                }
                let reply = try JSONDecoder().decode(Response.self, from: data)
                if !attempted && reply.t == "welcome" {
                    let body = try JSONEncoder().encode(["t": "orchestrator.prompt", "requestId": id, "prompt": prompt])
                    attempted = true
                    try await socket.send(.string(String(decoding: body, as: UTF8.self)))
                } else if attempted && reply.t == "action.result" && reply.requestId == id {
                    if reply.ok == true && reply.workerId == "orchestrator" { return nil }
                    return reply.error ?? "Delivery not confirmed. Check Mission Control before retrying."
                }
            }
        } catch {
            return attempted ? "Delivery not confirmed. Check Mission Control before retrying." : "Couldn’t connect. Check Droid Office and try again."
        }
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
