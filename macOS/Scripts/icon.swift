import AppKit

guard let logo = NSImage(contentsOfFile: CommandLine.arguments[1]) else { fatalError("Missing ModelSell artwork") }
let out = URL(fileURLWithPath: CommandLine.arguments[2])
let size = NSSize(width: 1024, height: 1024)
let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024,
                              bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                              colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
bitmap.size = size
let context = NSGraphicsContext(bitmapImageRep: bitmap)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
context.imageInterpolation = .high
let bounds = NSRect(x: 96, y: 96, width: 832, height: 832)
let shape = NSBezierPath(roundedRect: bounds, xRadius: 185, yRadius: 185)
NSGradient(colors: [NSColor(srgbRed: 0.04, green: 0.045, blue: 0.065, alpha: 1),
                    NSColor(srgbRed: 0.10, green: 0.11, blue: 0.135, alpha: 1),
                    NSColor(srgbRed: 0.19, green: 0.19, blue: 0.20, alpha: 1)])!.draw(in: shape, angle: 73)
shape.lineWidth = 4
NSColor.white.withAlphaComponent(0.2).setStroke()
shape.stroke()
logo.draw(in: bounds, from: .zero, operation: .sourceOver, fraction: 1)
NSGraphicsContext.restoreGraphicsState()
try bitmap.representation(using: .png, properties: [:])!.write(to: out)
