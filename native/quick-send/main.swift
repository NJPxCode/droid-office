import SwiftUI

private final class QuickWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@Observable private final class Flight {
    /// 0 on the Dock tile, 1 at the top of the screen.
    var progress: CGFloat = 0
    /// The Rotor's height on the Dock tile.
    var docked: CGFloat = 36
}

/// The composer's height, and its width while only the Rotor shows.
private let cap: CGFloat = 44
/// Room around the composer for its shadow and for the Rotor at Dock size.
private let margin: CGFloat = 24
private let rotor = NSImage(contentsOf: Bundle.main.url(forResource: "Rotor", withExtension: "svg")!)!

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
        let progress = flight.progress
        let expansion = min(1, max(0, (progress - 0.6) / 0.4))
        // The bare Rotor leaves the tile; its backing fades in so it stays visible over any window.
        let plate = min(1, max(0, (progress - 0.08) / 0.27))
        let settle = min(1, max(0, progress / 0.35))
        let height = flight.docked + (32 - flight.docked) * settle * settle * (3 - 2 * settle)
        let width = cap + (sent ? 84 : 296) * expansion
        let pill = RoundedRectangle(cornerRadius: cap / 2)
        // A taller composer showing an error flies as the same round cap.
        let tall: CGFloat? = expansion < 1 ? cap : nil
        VStack(alignment: .leading, spacing: 7) {
            if sent {
                Label("Sent", systemImage: "checkmark.circle.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.green)
                    .frame(width: 84, height: cap, alignment: .leading)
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
                .padding(.trailing, 10)
                .frame(width: 296, height: cap)
                if let error {
                    Text(error).foregroundStyle(.orange).font(.callout)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(width: 280, alignment: .leading)
                        .padding(.bottom, 14)
                }
            }
        }
        // The mask alone would leave the text caret visible beside the Rotor in flight.
        .opacity(expansion)
        .padding(.leading, cap)
        .frame(width: cap + 296, alignment: .leading)
        .mask(alignment: .topLeading) { pill.frame(width: width, height: tall) }
        .background(alignment: .topLeading) {
            pill.fill(.regularMaterial).shadow(color: .black.opacity(0.35), radius: 9, y: 4)
                .frame(width: width, height: tall)
                .opacity(plate)
        }
        .overlay(alignment: .topLeading) {
            pill.strokeBorder(sent ? Color.green : .orange, lineWidth: 1.5)
                .frame(width: width, height: tall)
                .opacity(plate)
                .allowsHitTesting(false)
        }
        .overlay(alignment: .topLeading) {
            Image(nsImage: rotor).resizable().interpolation(.high)
                .frame(width: height * rotor.size.width / rotor.size.height, height: height)
                .rotationEffect(.degrees(135 * progress))
                .frame(width: cap, height: cap)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .padding(margin)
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

private final class Launcher: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let window = QuickWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
    private let flight = Flight()
    private let lifted = Bundle.main.image(forResource: "Lifted")
    private var dock = NSPoint.zero
    private var landing = NSPoint.zero
    private var center = NSPoint.zero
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
        // Above the Dock, so the Rotor is seen leaving its tile.
        window.level = .statusBar
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .canJoinAllApplications]
        window.animationBehavior = .none
        window.backgroundColor = .clear
        window.isOpaque = false
        window.hasShadow = false
        window.contentView = NSHostingView(rootView: Composer(flight: flight) { [weak self] in self?.dismiss(quit: true) })
        window.setContentSize(NSSize(width: cap + 296 + margin * 2, height: cap + margin * 2))
        window.delegate = self
        show()
    }

    private func show() {
        let pointer = NSEvent.mouseLocation
        guard !quitting, let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) ?? NSScreen.main else { return }
        let frame = screen.visibleFrame
        let shelf = frame.minY - screen.frame.minY
        // A Dock click gives us the tile location without asking for Accessibility access.
        if pointer.y <= frame.minY + 12 || pointer.x <= frame.minX + 12 || pointer.x >= frame.maxX - 12 {
            dock = pointer
            // A bottom Dock pads its tiles by 16 points and centers them a point high. icon.swift draws
            // the Rotor at five eighths of the tile's height, an eighth above its center.
            if shelf > 32 {
                let tile = shelf - 32
                flight.docked = tile * 0.625
                dock.y = screen.frame.minY + shelf / 2 + 1 + tile / 8
            }
        } else if !screen.frame.contains(dock) || dock == .zero {
            dock = NSPoint(x: frame.midX, y: screen.frame.minY + max(20, shelf / 2))
        }
        // The Rotor leads the composer, which stays centered on the screen.
        landing = NSPoint(x: frame.midX - 148, y: frame.maxY - 38)
        NSApp.applicationIconImage = lifted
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
        center = NSPoint(x: dock.x + (landing.x - dock.x) * progress,
                         y: dock.y + (landing.y - dock.y) * vertical)
        flight.progress = progress
        place()
    }

    private func place() {
        window.setFrameOrigin(NSPoint(x: center.x - margin - cap / 2, y: center.y + margin + cap / 2 - window.frame.height))
    }

    // An error makes the composer taller; keep the Rotor where it is.
    func windowDidResize(_ notification: Notification) {
        place()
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
        NSApp.applicationIconImage = nil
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
