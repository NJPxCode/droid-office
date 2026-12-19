import SwiftUI
import UniformTypeIdentifiers

private struct Attachment: Identifiable {
    let id = UUID()
    let data: Data
    let preview: NSImage
}

@Observable private final class Draft {
    var text = ""
    var images: [Attachment] = []
    var error: String?
    var sending = false

    func attach(_ data: Data, type: NSPasteboard.PasteboardType) {
        guard images.count < 10 else {
            error = "Send up to 10 images at a time."
            return
        }
        var bytes = data
        if type == .tiff {
            guard let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]) else {
                error = "Couldn’t read that image."
                return
            }
            bytes = png
        }
        guard bytes.count <= 25 * 1024 * 1024 else {
            error = "Each image must be 25 MB or smaller."
            return
        }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                       kCGImageSourceCreateThumbnailWithTransform: true,
                                       kCGImageSourceThumbnailMaxPixelSize: 144]
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            error = "Couldn’t read that image."
            return
        }
        images.append(Attachment(data: bytes, preview: NSImage(cgImage: thumbnail, size: .zero)))
        error = nil
    }
}

private final class QuickWindow: NSWindow {
    let flight = Flight()
    var callMoved: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    override func accessibilityPerformCancel() -> Bool {
        guard let call = flight.call else { return super.accessibilityPerformCancel() }
        call.closeHistory()
        return true
    }
    override func sendEvent(_ event: NSEvent) {
        if let call = flight.call, call.ended == nil {
            if event.type == .keyDown, event.keyCode == 53 {
                call.closeHistory()
                return
            }
            let point = event.locationInWindow
            let headerBottom = frame.height - margin - QuickCall.headerHeight
            // Leave the trailing hang-up button with WebKit.
            if event.type == .leftMouseDown, call.ready,
               point.x >= margin, point.x < frame.width - margin - 56,
               point.y >= headerBottom, point.y < frame.height - margin {
                performDrag(with: event)
                callMoved?()
                return
            }
        }
        super.sendEvent(event)
    }
}

@Observable private final class Flight {
    var call: QuickCall?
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

private struct CallSheet: View {
    let call: QuickCall

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: min(22, call.size.height / 2))
        ZStack(alignment: .topLeading) {
            if let ended = call.ended {
                HStack(spacing: 0) {
                    Image(nsImage: rotor).resizable().scaledToFit().frame(width: 32, height: 32)
                        .frame(width: cap, height: cap).accessibilityHidden(true)
                    Text(ended).font(.system(size: 14, design: .monospaced)).foregroundStyle(.secondary)
                }
                .onAppear { AccessibilityNotification.Announcement(ended).post() }
            } else {
                if let office = call.office {
                    CallPage(call: call, office: office)
                        .opacity(call.ready ? 1 : 0)
                }
                if !call.ready {
                    VStack(spacing: 0) {
                        HStack(spacing: 4) {
                            Image(nsImage: rotor).resizable().scaledToFit().frame(width: 24, height: 24)
                                .frame(width: cap).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Orchestrator").fontWeight(.semibold)
                                Text("Connecting…").foregroundStyle(.yellow).font(.callout)
                            }
                            Spacer()
                            Button { call.end() } label: {
                                Image(systemName: "phone.down.fill").frame(width: 26, height: 26)
                                    .background(.red, in: Circle())
                            }
                            .buttonStyle(.plain).accessibilityLabel("End call").help("End call")
                        }
                        .padding(.trailing, 10)
                        .frame(height: QuickCall.headerHeight)
                        Divider()
                        ProgressView().controlSize(.small).frame(maxHeight: .infinity).accessibilityLabel("Connecting")
                    }
                }
            }
        }
        .frame(width: call.size.width, height: call.size.height, alignment: .topLeading)
        .background(Color(white: 0.105))
        .clipShape(shape)
        .overlay { shape.strokeBorder(.orange, lineWidth: 1.5).allowsHitTesting(false) }
        .shadow(color: .black.opacity(0.35), radius: 9, y: 4)
        .padding(margin)
        .preferredColorScheme(.dark)
        .task { await call.connect() }
    }
}

private struct Composer: View {
    let flight: Flight
    @Bindable var draft: Draft
    let startCall: () -> Void
    let dismiss: () -> Void
    @State private var sent = false
    @FocusState private var focused: Bool

    private var prompt: String { draft.text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var empty: Bool { prompt.isEmpty && draft.images.isEmpty }

    var body: some View {
        if let call = flight.call {
            CallSheet(call: call)
        } else {
            composer
        }
    }

    private var composer: some View {
        let progress = flight.progress
        let expansion = min(1, max(0, (progress - 0.6) / 0.4))
        // The bare Rotor leaves the tile; its backing fades in so it stays visible over any window.
        let plate = min(1, max(0, (progress - 0.08) / 0.27))
        let settle = min(1, max(0, progress / 0.35))
        let height = flight.docked + (32 - flight.docked) * settle * settle * (3 - 2 * settle)
        let width = cap + (sent ? 84 : 296) * expansion
        let pill = RoundedRectangle(cornerRadius: cap / 2)
        // A taller composer flies as the same round cap.
        let tall: CGFloat? = expansion < 1 ? cap : nil
        return VStack(alignment: .leading, spacing: 7) {
            if sent {
                Label("Sent", systemImage: "checkmark.circle.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.green)
                    .frame(width: 84, height: cap, alignment: .leading)
            } else {
                HStack(spacing: 10) {
                    TextField("Message Orchestrator", text: $draft.text)
                        .textFieldStyle(.plain)
                        .font(.system(size: 16))
                        .focused($focused)
                        .disabled(draft.sending)
                        .onSubmit(send)
                        .onChange(of: draft.text) { draft.error = nil }
                    if draft.sending {
                        ProgressView().controlSize(.small)
                    } else {
                        if !empty {
                            Button("↵ Send", action: send)
                                .buttonStyle(.plain)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 7).padding(.vertical, 3)
                                .background(.orange.opacity(0.15), in: Capsule())
                                .fixedSize().accessibilityLabel("Send message").help("Send message (Return)")
                        }
                        Button(action: startCall) {
                            Image(systemName: "phone.fill")
                                .font(.system(size: 13))
                                .foregroundStyle(empty ? Color.orange : Color.white)
                                .frame(width: 28, height: 28)
                                .background((empty ? Color.orange : Color.white).opacity(0.15), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Call Orchestrator")
                        .help("Call Orchestrator")
                    }
                }
                .padding(.trailing, 10)
                .frame(width: 296, height: cap)
                if !draft.images.isEmpty {
                    LazyVGrid(columns: Array(repeating: GridItem(.fixed(48), spacing: 10), count: 5), spacing: 10) {
                        ForEach(Array(draft.images.enumerated()), id: \.element.id) { index, image in
                            Image(nsImage: image.preview).resizable().scaledToFit()
                                .frame(width: 48, height: 48)
                                .background(.black.opacity(0.25), in: RoundedRectangle(cornerRadius: 7))
                                .clipShape(RoundedRectangle(cornerRadius: 7))
                                .overlay(alignment: .topTrailing) {
                                    Button {
                                        draft.images.removeAll { $0.id == image.id }
                                        draft.error = nil
                                        focused = true
                                    } label: {
                                        Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                                            .foregroundStyle(.white, .black).font(.system(size: 16))
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Remove image \(index + 1)")
                                    .offset(x: 4, y: -4)
                                }
                        }
                    }
                    .frame(width: 280)
                    .padding(.bottom, 14)
                    .disabled(draft.sending)
                }
                if let error = draft.error {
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
        .onExitCommand { if !draft.sending { dismiss() } }
    }

    private func send() {
        guard !draft.sending, !empty else { return }
        guard prompt.utf16.count <= 20_000 else {
            draft.error = "Shorten your message to 20,000 characters or fewer."
            return
        }
        let message = prompt
        draft.sending = true
        draft.error = nil
        Task {
            do {
                let office = try await Office.current()
                draft.error = await office.send(message, images: draft.images.map(\.data))
            } catch {
                draft.error = "Couldn’t reach Droid Office. Open it and try again."
            }
            if draft.error != nil {
                draft.sending = false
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
    private var flight: Flight { window.flight }
    private let draft = Draft()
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
        for (title, key) in [("Undo", "z"), ("Redo", "Z"), ("Cut", "x"), ("Copy", "c")] {
            edit.addItem(withTitle: title, action: NSSelectorFromString("\(title.lowercased()):"), keyEquivalent: key)
        }
        edit.addItem(withTitle: "Paste", action: #selector(pasteIntoDraft), keyEquivalent: "v").target = self
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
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
        window.contentView = NSHostingView(rootView: Composer(flight: flight, draft: draft, startCall: { [weak self] in
            self?.startCall()
        }) { [weak self] in self?.dismiss(quit: true) })
        // Only the first frame. NSHostingView's default .standardBounds sizing sets the window's content min and
        // max size from the SwiftUI content, so the window follows the composer, call sheet and pill.
        window.setContentSize(NSSize(width: cap + 296 + margin * 2, height: cap + margin * 2))
        window.delegate = self
        window.callMoved = { [weak self] in
            guard let self else { return }
            self.center = NSPoint(x: self.window.frame.minX + margin + cap / 2, y: self.window.frame.maxY - margin - cap / 2)
            self.landing = self.center
        }
        show()
    }

    @MainActor private func startCall() {
        guard flight.call == nil, !draft.sending, returningFrom == nil else { return }
        draft.error = nil
        let call = QuickCall(window: window, size: window.frame.insetBy(dx: margin, dy: margin).size) { [weak self] error in
            guard let self else { return }
            self.draft.error = error
            self.flight.call = nil
        }
        flight.call = call
    }

    // The plain text field disables Paste for image-only clipboards.
    @objc private func pasteIntoDraft() {
        guard window.isKeyWindow, !draft.sending else { return }
        if flight.call != nil {
            NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: self)
            return
        }
        let board = NSPasteboard.general
        let types: [NSPasteboard.PasteboardType] = [
            .png, .init(UTType.jpeg.identifier), .init(UTType.gif.identifier), .init(UTType.webP.identifier), .tiff
        ]
        if let type = board.availableType(from: types), let data = board.data(forType: type) {
            draft.attach(data, type: type)
        } else {
            NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: self)
        }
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

    // Keep the Rotor anchored when the composer changes height.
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
        if flight.call != nil {
            window.makeKeyAndOrderFront(nil)
            return false
        }
        if returningFrom != nil || !flag { show() }
        // A single Dock click can deliver both activation and reopen, even with motion disabled.
        else if link == nil && CACurrentMediaTime() - started > 0.25 { dismiss(quit: false) }
        return false
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if !window.isVisible { show() }
    }

    func applicationDidResignActive(_ notification: Notification) {
        if window.isVisible && flight.call == nil { dismiss(quit: false) }
    }
}

let app = NSApplication.shared
private let launcher = Launcher()
app.delegate = launcher
app.run()
