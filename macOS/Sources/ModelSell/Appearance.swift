import AppKit
import SwiftUI

extension Color {
    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let rgb = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }

    static let brandInk = adaptive(light: 0x774400, dark: 0xFFE097)
    static let brandFill = Color(red: 1, green: 0.82, blue: 0.40)
    static let baseInk = adaptive(light: 0xF0F2F6, dark: 0x1A1C23)
    static let subInk = adaptive(light: 0x535761, dark: 0xD0D3DD)
    static let okInk = adaptive(light: 0x067A51, dark: 0x70E5B3)
}

// Let the window server blur the desktop. Only the backing view is translucent,
// so icons, text, controls and accessibility focus rings stay crisp.
private final class WindowMaterial: NSVisualEffectView {
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window else { return }
        window.isOpaque = false
        window.backgroundColor = .clear
        window.titlebarAppearsTransparent = true
    }
}

private struct Frost: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let effect = WindowMaterial()
        effect.blendingMode = .behindWindow
        effect.material = .sidebar
        effect.state = .active
        return effect
    }
    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}

private struct WindowBackdrop: View {
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    var body: some View {
        ZStack {
            if opaque {
                Color.baseInk
            } else {
                Frost()
                let dark = scheme == .dark
                Color.baseInk.opacity(contrast == .increased ? 0.78 : dark ? 0.19 : 0.12)
                if contrast != .increased {
                    // Reflected tints provide depth on uniform desktops without hiding the live blur.
                    GeometryReader { geometry in
                        let span = max(geometry.size.width, geometry.size.height)
                        RadialGradient(colors: [Color.brandFill.opacity(dark ? 0.20 : 0.24), .clear],
                                       center: UnitPoint(x: 0.02, y: -0.04), startRadius: 0, endRadius: span * 0.56)
                        RadialGradient(colors: [Color(red: 0.51, green: 0.47, blue: 1).opacity(dark ? 0.27 : 0.19), .clear],
                                       center: UnitPoint(x: 1.0, y: 0.58), startRadius: 0, endRadius: span * 0.66)
                        RadialGradient(colors: [Color.cyan.opacity(dark ? 0.16 : 0.12), .clear],
                                       center: UnitPoint(x: 0.15, y: 1.09), startRadius: 0, endRadius: span * 0.54)
                    }
                }
            }
        }.ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct GlassPanel: View {
    let radius: CGFloat
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceTransparency) private var opaque
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        let dark = scheme == .dark
        let strong = opaque || contrast == .increased
        let surface = dark ? Color(red: 0.12, green: 0.13, blue: 0.16) : Color.white
        shape.fill(surface.opacity(strong ? 1 : dark ? 0.34 : 0.40))
            .overlay {
                shape.fill(.linearGradient(colors: [.white.opacity(dark ? 0.105 : 0.30), .white.opacity(0.015)],
                                           startPoint: .topLeading, endPoint: .bottomTrailing))
            }
            .overlay {
                shape.strokeBorder(.linearGradient(colors: [.white.opacity(dark ? 0.42 : 0.94),
                                                            .white.opacity(dark ? 0.095 : 0.32),
                                                            .white.opacity(dark ? 0.21 : 0.70)],
                                                   startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: 0.9)
            }
            .overlay { shape.strokeBorder(Color.primary.opacity(strong ? 0.24 : 0.045), lineWidth: 0.6) }
            .shadow(color: Color.black.opacity(dark ? 0.09 : 0.055), radius: 7, y: 3)
            .allowsHitTesting(false)
    }
}

extension View {
    func frostedWindow() -> some View {
        background { WindowBackdrop() }
    }

    func plate(_ radius: CGFloat = 14) -> some View {
        background { GlassPanel(radius: radius) }
    }
}

struct StudioButton: ButtonStyle {
    var primary = false
    var accent = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.colorScheme) private var scheme
    @State private var hover = false

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        let dark = scheme == .dark
        let fill = accent ? Color.brandFill.opacity(dark ? 0.145 : 0.26) : Color.primary.opacity(dark ? 0.09 : 0.055)
        let edge = accent ? Color.brandInk.opacity(0.20) : Color.primary.opacity(0.10)
        return configuration.label.font(.system(size: 13, weight: .medium)).lineLimit(1)
            .padding(.horizontal, 14).frame(height: 34)
            .foregroundStyle(primary ? Color.black : accent ? .brandInk : .primary)
            .background(primary ? Color.brandFill : fill, in: shape)
            .overlay { shape.strokeBorder(primary ? Color.white.opacity(0.3) : edge, lineWidth: 0.8) }
            .overlay { shape.fill(Color.primary.opacity(hover && enabled ? 0.065 : 0)).allowsHitTesting(false) }
            .opacity(!enabled ? 0.38 : configuration.isPressed ? 0.65 : 1)
            .contentShape(shape).onHover { hover = $0 }
    }
}
