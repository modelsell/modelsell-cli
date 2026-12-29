// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "ModelSell",
    platforms: [.macOS(.v14)],
    targets: [.executableTarget(name: "ModelSell", resources: [.copy("Branding")])]
)
