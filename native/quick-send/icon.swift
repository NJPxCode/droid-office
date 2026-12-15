import AppKit

let resources = URL(filePath: CommandLine.arguments[1])
let rotor = NSImage(contentsOf: resources.appending(path: "Rotor.svg"))!
let set = URL(filePath: CommandLine.arguments[2])

/// The Dock tile on a 1024 canvas: the Rotor lifting off a halftone trail. `lifted` leaves a faint ghost of it behind.
func tile(pixels: Int, lifted: Bool) -> Data {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
                                  samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                  bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    let factor = CGFloat(pixels) / 1024
    NSGraphicsContext.current!.cgContext.scaleBy(x: factor, y: factor)
    let plate = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 186, yRadius: 186)
    NSColor(srgbRed: 0.04, green: 0.04, blue: 0.04, alpha: 1).setFill()
    plate.fill()
    NSGraphicsContext.saveGraphicsState()
    plate.addClip()
    NSColor.white.withAlphaComponent(0.14).setStroke()
    plate.lineWidth = 16
    plate.stroke()
    NSGraphicsContext.restoreGraphicsState()
    NSColor(srgbRed: 0.937, green: 0.435, blue: 0.180, alpha: 1).setFill()
    for row in 0..<5 {
        let radius = 21 - 3.5 * CGFloat(row)
        let count = 7 - row
        for column in 0..<count {
            let x = 512 + (CGFloat(column) - CGFloat(count - 1) / 2) * 58
            let y = 350 - CGFloat(row) * 42
            NSBezierPath(ovalIn: NSRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2)).fill()
        }
    }
    // main.swift starts the flying Rotor at this size and height on the tile.
    let height: CGFloat = 640
    let width = height * rotor.size.width / rotor.size.height
    rotor.draw(in: NSRect(x: (1024 - width) / 2, y: 320, width: width, height: height),
               from: .zero, operation: .sourceOver, fraction: lifted ? 0.1 : 1)
    NSGraphicsContext.current = nil
    return bitmap.representation(using: .png, properties: [:])!
}

try tile(pixels: 512, lifted: true).write(to: resources.appending(path: "Lifted.png"))
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(size)x\(size)\(scale == 2 ? "@2x" : "").png"
        try tile(pixels: size * scale, lifted: false).write(to: set.appending(path: name))
    }
}
