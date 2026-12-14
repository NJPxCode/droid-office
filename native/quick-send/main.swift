import SwiftUI

private final class QuickWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@Observable private final class Flight {
    var expansion: CGFloat = 0
}

private struct Composer: View {
    let flight: Flight
    let dismiss: () -> Void
    @State private var draft = ""
    @State private var error: String?
    @State private var sending = false
    @State private var sent = false
    @FocusState private var focused: Bool

    private var prompt: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 7) {
            if sent {
                Label("Sent", systemImage: "checkmark.circle.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.green)
                    .frame(width: 100, height: 44)
            } else {
                HStack(spacing: 10) {
                    TextField("Message Orchestrator", text: $draft)
                        .textFieldStyle(.plain)
                        .font(.system(size: 16))
                        .focused($focused)
                        .disabled(sending)
                        .onSubmit(send)
                        .onChange(of: draft) { error = nil }
                    if sending {
                        ProgressView().controlSize(.small)
                    } else {
                        Button(action: send) {
                            Image(systemName: "arrow.up.circle.fill")
                                .font(.system(size: 26))
                                .foregroundStyle(prompt.isEmpty ? Color.secondary : Color.orange)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Send")
                        .disabled(prompt.isEmpty)
                    }
                }
                .padding(.leading, 17)
                .padding(.trailing, 10)
                .frame(width: 340, height: 44)
                if let error {
                    Text(error).foregroundStyle(.orange).font(.callout)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(width: 300, alignment: .leading)
                        .padding(.bottom, 14)
                }
            }
        }
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
        .overlay(RoundedRectangle(cornerRadius: 22).strokeBorder(sent ? .green : .orange, lineWidth: 1.5))
        .overlay {
            let reveal = min(1, max(0, (flight.expansion - 0.66) * 4))
            Color(white: 0.16)
                .overlay {
                    Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 48, height: 48)
                        .opacity(max(0, 1 - flight.expansion * 3))
                }
                .opacity(1 - reveal)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .mask {
            RoundedRectangle(cornerRadius: 11 + 11 * flight.expansion)
                .frame(width: 44 + (sent ? 56 : 296) * flight.expansion)
        }
        .blur(radius: 4 * (1 - flight.expansion))
        .frame(width: 340)
        .padding(2)
        .preferredColorScheme(.dark)
        .onAppear { focused = true }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in focused = true }
        .onExitCommand { if !sending { dismiss() } }
    }

    private func send() {
        guard !sending, !prompt.isEmpty else { return }
        guard prompt.utf16.count <= 20_000 else {
            error = "Shorten your message to 20,000 characters or fewer."
            return
        }
        let message = prompt
        sending = true
        error = nil
        Task {
            do {
                let office = try await Office.current()
                error = await office.send(message)
            } catch {
                self.error = "Couldn’t reach Droid Office. Open it and try again."
            }
            if error != nil {
                sending = false
                focused = true
                return
            }
            sent = true
            try? await Task.sleep(for: .milliseconds(900))
            dismiss()
        }
    }
}

private final class Launcher: NSObject, NSApplicationDelegate {
    private let window = QuickWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
    private let flight = Flight()
    private var dock = NSPoint.zero
    private var landing = NSPoint.zero
    private var link: CADisplayLink?
    private var started: CFTimeInterval = 0
    private var distance: CGFloat = 0
    private var returningFrom: CGFloat?
    private var quitting = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let app = NSMenu()
        app.addItem(withTitle: "Quit Droid Quick Send", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = app
        let edit = NSMenu(title: "Edit")
        for (title, key) in [("Undo", "z"), ("Redo", "Z"), ("Cut", "x"), ("Copy", "c"), ("Paste", "v"), ("Select All", "a")] {
            edit.addItem(withTitle: title, action: NSSelectorFromString(title == "Select All" ? "selectAll:" : "\(title.lowercased()):"), keyEquivalent: key)
        }
        menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        NSApp.mainMenu = menu
        window.title = "Droid Quick Send"
        window.setAccessibilitySubrole(.standardWindow)
        window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .canJoinAllApplications]
        window.animationBehavior = .none
        window.backgroundColor = .clear
        window.isOpaque = false
        window.hasShadow = true
        window.contentView = NSHostingView(rootView: Composer(flight: flight) { [weak self] in self?.dismiss(quit: true) })
        window.setContentSize(NSSize(width: 344, height: 48))
        show()
    }

    private func show() {
        let pointer = NSEvent.mouseLocation
        guard !quitting, let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) ?? NSScreen.main else { return }
        let frame = screen.visibleFrame
        // A Dock click gives us the tile location without asking for Accessibility access.
        if pointer.y <= frame.minY + 12 || pointer.x <= frame.minX + 12 || pointer.x >= frame.maxX - 12 {
            dock = pointer
        } else if !screen.frame.contains(dock) || dock == .zero {
            dock = NSPoint(x: frame.midX, y: screen.frame.minY + max(20, (frame.minY - screen.frame.minY) / 2))
        }
        landing = NSPoint(x: frame.midX, y: frame.maxY - 38)
        returningFrom = nil
        started = CACurrentMediaTime()
        move(to: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 1 : 0)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        if distance == 0 { animate() }
    }

    private func move(to progress: CGFloat) {
        distance = progress
        let vertical = progress * (0.65 + 0.35 * progress)
        let center = NSPoint(x: dock.x + (landing.x - dock.x) * progress,
                             y: dock.y + (landing.y - dock.y) * vertical)
        window.setFrameOrigin(NSPoint(x: center.x - window.frame.width / 2, y: center.y - window.frame.height / 2))
        let t = min(1, max(0, (progress - 0.36) / 0.61))
        flight.expansion = t * t * (3 - 2 * t)
    }

    private func animate() {
        link?.invalidate()
        started = CACurrentMediaTime()
        let display = window.displayLink(target: self, selector: #selector(tick(_:)))
        link = display
        display.add(to: .main, forMode: .common)
    }

    @objc private func tick(_ display: CADisplayLink) {
        let elapsed = max(0, display.targetTimestamp - started)
        if let from = returningFrom {
            let t = min(1, elapsed / 0.235)
            move(to: from * pow(1 - t * t * (3 - 2 * t), 1.4))
            if t == 1 { finishDismissal() }
        } else if elapsed < 0.5 {
            // A critically damped curve would miss the small overshoot at the top.
            move(to: 1 - exp(-14 * elapsed) * (cos(8 * elapsed) + 1.75 * sin(8 * elapsed)))
        } else {
            display.invalidate()
            link = nil
            move(to: 1)
        }
    }

    private func dismiss(quit: Bool) {
        quitting = quitting || quit
        if !window.isVisible || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            finishDismissal()
        } else if returningFrom == nil {
            returningFrom = distance
            animate()
        }
    }

    private func finishDismissal() {
        link?.invalidate()
        link = nil
        window.orderOut(nil)
        if quitting { NSApp.terminate(nil) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if returningFrom != nil || !flag { show() }
        // A single Dock click can deliver both activation and reopen, even with motion disabled.
        else if link == nil && CACurrentMediaTime() - started > 0.25 { dismiss(quit: false) }
        return false
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if !window.isVisible { show() }
    }

    func applicationDidResignActive(_ notification: Notification) {
        if window.isVisible { dismiss(quit: false) }
    }
}

let app = NSApplication.shared
private let launcher = Launcher()
app.delegate = launcher
app.run()
