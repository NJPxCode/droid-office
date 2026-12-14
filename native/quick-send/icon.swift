import AppKit

let icon = NSImage(contentsOfFile: CommandLine.arguments[1])!
let set = URL(filePath: CommandLine.arguments[2])
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
                                      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                      bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let factor = CGFloat(pixels) / 1024
        NSGraphicsContext.current!.cgContext.scaleBy(x: factor, y: factor)
        icon.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024))
        NSColor(srgbRed: 1, green: 0.47, blue: 0.12, alpha: 1).setFill()
        NSBezierPath(ovalIn: NSRect(x: 558, y: 64, width: 402, height: 402)).fill()
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: 759, y: 153))
        arrow.line(to: NSPoint(x: 759, y: 372))
        arrow.move(to: NSPoint(x: 662, y: 275))
        arrow.line(to: NSPoint(x: 759, y: 372))
        arrow.line(to: NSPoint(x: 856, y: 275))
        arrow.lineWidth = 48
        arrow.lineCapStyle = .round
        arrow.lineJoinStyle = .round
        NSColor.black.setStroke()
        arrow.stroke()
        NSGraphicsContext.current = nil
        let name = "icon_\(size)x\(size)\(scale == 2 ? "@2x" : "").png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: set.appending(path: name))
    }
}
