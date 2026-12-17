import SwiftUI
import WebKit

private final class PanelWebView: WKWebView {
    // Mute and hang up should work on the first click while another app is active.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor @Observable final class QuickCall: NSObject, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate {
    static let composer = CGSize(width: 340, height: 44)
    static let sheet = CGSize(width: 380, height: 344)
    static let notch = CGSize(width: 214, height: 36)
    private(set) var size: CGSize
    private(set) var folded = false
    private(set) var ready = false
    private(set) var ended: String?
    private(set) var office: Office?
    private weak var web: WKWebView?
    private weak var window: NSWindow?
    private let finish: (String?) -> Void
    private var display: CADisplayLink?
    private var from = composer
    private var to = composer
    private var started: CFTimeInterval = 0

    init(window: NSWindow, size: CGSize, finish: @escaping (String?) -> Void) {
        self.window = window
        self.size = size
        self.finish = finish
    }

    func connect() async {
        resize(to: Self.sheet)
        do {
            let endpoint = try await Office.current()
            guard ended == nil else { return }
            office = endpoint
            try await Task.sleep(for: .seconds(15))
            if !ready { end(error: "The office didn’t open the call. Try again.") }
        } catch is CancellationError {
        } catch {
            end(error: "Couldn’t reach Droid Office. Open it and try again.")
        }
    }

    func makeWebView(_ office: Office) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        // The user gesture happened in the native composer, before WebKit loaded.
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(self, name: "quickCall")
        let view = PanelWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.underPageBackgroundColor = .clear
        web = view
        view.load(URLRequest(url: office.callPage, cachePolicy: .reloadIgnoringLocalCacheData))
        return view
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let office, webView === web, ended == nil,
              action.targetFrame?.isMainFrame == true, action.request.url == office.callPage else { return .cancel }
        return .allow
    }

    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        guard let office, webView === web, ended == nil, type == .microphone, frame.isMainFrame,
              webView.url == office.callPage, origin.protocol == "http", origin.host == "127.0.0.1",
              origin.port == Int(office.port) else { return .deny }
        return .grant
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        end(error: "The call stopped unexpectedly. Try calling again.")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        end(error: "Couldn’t reach Droid Office. Open it and try again.")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let office, ended == nil, message.webView === web, message.frameInfo.isMainFrame,
              message.frameInfo.request.url == office.callPage,
              let body = message.body as? [String: String] else { return }
        switch body["kind"] {
        case "ready":
            ready = true
            if folded { fold(true) }
            else { window?.makeFirstResponder(web) }
        case "fold": setFolded(true)
        case "expand": setFolded(false)
        case "thread": Task { NSWorkspace.shared.open(await office.url(for: .thread)) }
        case "answer": Task { NSWorkspace.shared.open(await office.url(for: .answer)) }
        case "settings": Task { NSWorkspace.shared.open(await office.url(for: .settings)) }
        case "ended":
            guard let duration = body["duration"], duration.wholeMatch(of: #/[0-9]{1,6}:[0-5][0-9]/#) != nil else { return }
            let cost = body["cost"].flatMap { $0.wholeMatch(of: #/≈ \$[0-9]+\.[0-9]{2,3}/#) != nil ? $0 : nil }
            end(duration: duration, error: body["error"].map { String($0.prefix(300)) }, cost: cost)
        default: break
        }
    }

    func fold(_ value: Bool) {
        guard ended == nil else { return }
        guard ready else { return setFolded(value) }
        web?.evaluateJavaScript(value ? "dispatchEvent(new Event('quick-fold'))" : "dispatchEvent(new Event('quick-expand'))")
    }

    private func setFolded(_ value: Bool) {
        folded = value
        resize(to: value ? Self.notch : Self.sheet)
    }

    func end(duration: String = "0:00", error: String? = nil, cost: String? = nil) {
        guard ended == nil else { return }
        let charge = cost.map { " · \($0)" } ?? ""
        ended = error == nil ? "Call ended · \(duration)\(charge)" : "Call ended\(charge)"
        resize(to: Self.composer)
        Task {
            try? await Task.sleep(for: .milliseconds(error == nil ? 1050 : 260))
            finish(error)
        }
    }

    private func resize(to target: CGSize) {
        display?.invalidate()
        display = nil
        guard let window, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
            size = target
            return
        }
        from = size
        to = target
        started = CACurrentMediaTime()
        display = window.displayLink(target: self, selector: #selector(tick(_:)))
        display?.add(to: .main, forMode: .common)
    }

    @objc private func tick(_ link: CADisplayLink) {
        let t = min(1, max(0, link.targetTimestamp - started) / (to == Self.sheet ? 0.32 : 0.22))
        let p = t * t * (3 - 2 * t)
        size = CGSize(width: round(from.width + (to.width - from.width) * p),
                      height: round(from.height + (to.height - from.height) * p))
        if t == 1 {
            link.invalidate()
            display = nil
        }
    }
}

struct CallPage: NSViewRepresentable {
    let call: QuickCall
    let office: Office

    func makeNSView(context: Context) -> WKWebView { call.makeWebView(office) }
    func updateNSView(_ view: WKWebView, context: Context) {}

    static func dismantleNSView(_ view: WKWebView, coordinator: ()) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "quickCall")
        view.navigationDelegate = nil
        view.stopLoading()
        view.loadHTMLString("", baseURL: nil)
    }
}
