import AppKit
import SwiftUI

/// The signed app carries the same local artwork as the SwiftPM resource bundle.
enum BrandImages {
    private static let cache = NSCache<NSString, NSImage>()

    static func image(_ id: String) -> NSImage? {
        guard !id.isEmpty, !id.contains("/"), !id.contains("..") else { return nil }
        if let existing = cache.object(forKey: id as NSString) { return existing }
        let bundle = Bundle.main.bundleURL.pathExtension == "app" ? Bundle.main : Bundle.module
        guard let url = bundle.url(forResource: id, withExtension: "png", subdirectory: "Branding"),
              let image = NSImage(contentsOf: url) else { return nil }
        cache.setObject(image, forKey: id as NSString)
        return image
    }

    static func menuIcon(_ id: String) -> NSImage? {
        guard let icon = image(id)?.copy() as? NSImage else { return nil }
        icon.size = NSSize(width: 17, height: 17)
        return icon
    }

    static let statusIcon: NSImage = {
        let icon = image("modelsell")?.copy() as? NSImage ?? NSImage(size: NSSize(width: 18, height: 18))
        icon.size = NSSize(width: 20, height: 20)
        icon.isTemplate = true
        return icon
    }()
}

struct BrandMark: View {
    let size: CGFloat
    var body: some View {
        let tile = RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        ZStack {
            tile.fill(Color(red: 0.055, green: 0.061, blue: 0.079).gradient)
            if let image = BrandImages.image("modelsell") {
                Image(nsImage: image).interpolation(.high).resizable().scaledToFit()
            }
        }
        .frame(width: size, height: size)
        .overlay { tile.strokeBorder(Color.white.opacity(0.2), lineWidth: 0.8) }
        .shadow(color: .black.opacity(0.13), radius: 3, y: 1.5)
        .accessibilityHidden(true)
    }
}

struct ClientIcon: View {
    let id: String
    let name: String
    let size: CGFloat

    init(client: Client, size: CGFloat = 38) {
        self.init(id: client.id, name: client.name, size: size)
    }

    init(id: String, name: String = "", size: CGFloat) {
        self.id = id
        self.name = name
        self.size = size
    }

    // Full-bleed app icons already include their background and safe area.
    private static let fullBleed: Set<String> = [
        "codex-cli", "codex-desktop", "workbuddy", "gemini-cli", "opencode", "kimi-cli", "factory-droid-cli",
        "zed", "aider", "aionui", "hermes-agent", "pi-mono", "oh-my-pi", "fluent-read", "luna-translator",
        "kiro", "warp", "raycast", "docker-agent", "qoder", "qoder-cn", "qoder-cli", "qoderwork",
        "qclaw", "zcode", "coze", "lm-studio", "auggie"
    ]
    var body: some View {
        let tile = RoundedRectangle(cornerRadius: size * 0.265, style: .continuous)
        ZStack {
            tile.fill(id == "aionui" || id == "factory-droid-cli" ? Color.black : .white)
            if let image = BrandImages.image(id) {
                Image(nsImage: image).resizable().interpolation(.high).scaledToFit()
                    .padding(Self.fullBleed.contains(id) ? 0 : size * 0.135)
            } else {
                // A newer CLI can advertise a client the current bundle doesn't know.
                Text(String(name.prefix(1))).font(.system(size: size * 0.48, weight: .bold)).foregroundStyle(.black)
            }
        }
        .frame(width: size, height: size)
        .clipShape(tile)
        .overlay { tile.strokeBorder(Color.black.opacity(0.09), lineWidth: 0.6) }
        .shadow(color: .black.opacity(0.13), radius: 1.8, y: 1)
        .accessibilityHidden(true)
    }
}
