import AppKit

struct Office: Decodable {
    let pid: pid_t
    let port: UInt16

    var callPage: URL { URL(string: "http://127.0.0.1:\(port)/quick-call.html")! }

    enum Destination {
        case thread, answer, settings

        var companion: String {
            switch self {
            case .thread: "worker=orchestrator&view=thread"
            case .answer: "quick=answer"
            case .settings: "quick=gemini"
            }
        }

        var office: String { self == .settings ? "settings=connections" : "worker=orchestrator" }
    }

    private struct Hello: Decodable {
        let companionOff: Bool?
    }

    // A turned-off web companion refuses the owner's own browser too, so open the 3D office instead.
    func url(for destination: Destination) async -> URL {
        let origin = "http://127.0.0.1:\(port)"
        var request = URLRequest(url: URL(string: "\(origin)/api/mobile/hello?client=dashboard")!)
        request.timeoutInterval = 2
        let reply = try? await URLSession.shared.data(for: request)
        let off = reply.flatMap { try? JSONDecoder().decode(Hello.self, from: $0.0) }?.companionOff == true
        return URL(string: off ? "\(origin)/#\(destination.office)" : "\(origin)/dashboard#\(destination.companion)")!
    }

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

    private struct Prompt: Encodable {
        let t = "orchestrator.prompt"
        let requestId: String
        let prompt: String
        let images: [String]
    }

    private struct Upload: Decodable, Error {
        let id: String?
        let error: String?
    }

    private func imageRequest(removing id: String? = nil) -> URLRequest {
        let origin = "http://127.0.0.1:\(port)"
        let query = id.map { "id=\($0)" } ?? "name=Clipboard"
        var request = URLRequest(url: URL(string: "\(origin)/api/prompt/image?worker=orchestrator&\(query)")!)
        request.httpMethod = id == nil ? "POST" : "DELETE"
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = id == nil ? 15 : 2
        return request
    }

    func send(_ prompt: String, images: [Data]) async -> String? {
        let session = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let id = UUID().uuidString
        // A connection without a landing would silently give the first floor as context.
        let address = "127.0.0.1:\(port)"
        var request = URLRequest(url: URL(string: "ws://\(address)/ws?floor=@roof")!)
        request.setValue("http://\(address)", forHTTPHeaderField: "Origin")
        let socket = session.webSocketTask(with: request)
        socket.maximumMessageSize = 16 * 1024 * 1024
        socket.resume()
        let timeout = Task {
            try await Task.sleep(for: .seconds(15))
            socket.cancel()
        }
        defer { timeout.cancel() }
        var staged: [String] = []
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
                    for image in images {
                        let (data, response) = try await session.upload(for: imageRequest(), from: image)
                        let upload = try JSONDecoder().decode(Upload.self, from: data)
                        guard (response as? HTTPURLResponse)?.statusCode == 200, let imageId = upload.id,
                              imageId.wholeMatch(of: #/[0-9a-f]{16}/#) != nil else {
                            throw upload
                        }
                        staged.append(imageId)
                    }
                    let body = try JSONEncoder().encode(Prompt(requestId: id, prompt: prompt, images: staged))
                    attempted = true
                    try await socket.send(.string(String(decoding: body, as: UTF8.self)))
                } else if attempted && reply.t == "action.result" && reply.requestId == id {
                    if reply.ok == true && reply.workerId == "orchestrator" { return nil }
                    return reply.error ?? "Delivery not confirmed. Check Mission Control before retrying."
                }
            }
        } catch {
            // Once sent, the server owns the staged images even if its acknowledgement is lost.
            if attempted { return "Delivery not confirmed. Check Mission Control before retrying." }
            for id in staged { _ = try? await session.data(for: imageRequest(removing: id)) }
            if let upload = error as? Upload { return upload.error ?? "Couldn’t attach the image. Try again." }
            return "Couldn’t connect. Check Droid Office and try again."
        }
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
