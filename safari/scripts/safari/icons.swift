import AppKit

struct Catalog: Decodable {
    struct Icon: Decodable {
        let filename: String?
        let idiom: String
        let size: String
        let scale: String?
    }
    let images: [Icon]
}

let source = URL(fileURLWithPath: CommandLine.arguments[1])
guard let image = NSBitmapImageRep(data: try Data(contentsOf: source))?.cgImage else {
    fatalError("Cannot read ReadFrog icon")
}

enum Surface { case mac, ios, web }

func render(_ target: URL, _ pixels: Int, surface: Surface = .web, active: Bool = false) throws {
    // App Store icons must be opaque. macOS and extension surfaces use rounded corners.
    let alpha: CGImageAlphaInfo = surface == .ios ? .noneSkipLast : .premultipliedLast
    guard let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: alpha.rawValue) else {
        fatalError("Cannot create icon bitmap")
    }
    context.scaleBy(x: CGFloat(pixels) / 100, y: CGFloat(pixels) / 100)
    let bounds = CGRect(x: 0, y: 0, width: 100, height: 100)
    let frame = surface == .mac ? bounds.insetBy(dx: 9, dy: 9) : bounds
    if surface != .ios {
        let radius = frame.width * 0.22
        context.addPath(CGPath(roundedRect: frame, cornerWidth: radius, cornerHeight: radius, transform: nil))
        context.clip()
    }
    context.interpolationQuality = .high
    context.draw(image, in: frame)
    if active {
        context.setFillColor(CGColor.white)
        context.fillEllipse(in: CGRect(x: 66, y: 65, width: 30, height: 30))
        context.setStrokeColor(CGColor.black)
        context.setLineWidth(5)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        context.move(to: CGPoint(x: 74, y: 80))
        context.addLine(to: CGPoint(x: 79, y: 75))
        context.addLine(to: CGPoint(x: 88, y: 85))
        context.strokePath()
    }
    guard let rendered = context.makeImage(),
          let png = NSBitmapImageRep(cgImage: rendered).representation(using: .png, properties: [:]) else {
        fatalError("Cannot encode icon bitmap")
    }
    try png.write(to: target, options: .atomic)
}

if CommandLine.arguments.count == 2 {
    let root = source.deletingLastPathComponent().deletingLastPathComponent()
    try render(root.appendingPathComponent("src/assets/icons/read-frog.png"), 256)
    try render(root.appendingPathComponent("src/assets/providers/read-frog-provider.png"), 214)
    for size in [16, 32, 48, 96, 128] {
        try render(root.appendingPathComponent("public/icon/\(size).png"), size)
        if size <= 48 {
            try render(root.appendingPathComponent("public/icon/\(size)-active.png"), size, active: true)
        }
    }
} else {
    let directory = URL(fileURLWithPath: CommandLine.arguments[2])
    let data = try Data(contentsOf: directory.appendingPathComponent("Contents.json"))
    let catalog = try JSONDecoder().decode(Catalog.self, from: data)
    for entry in catalog.images {
        guard let filename = entry.filename,
              let size = entry.size.split(separator: "x").first.flatMap({ Int($0) }) else { continue }
        let pixels = size * (Int((entry.scale ?? "1x").dropLast()) ?? 1)
        try render(directory.appendingPathComponent(filename), pixels, surface: entry.idiom == "mac" ? .mac : .ios)
    }
}
