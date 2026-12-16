import AppKit

struct Catalog: Decodable {
    struct Icon: Decodable {
        let filename: String?
        let size: String
        let scale: String?
    }
    let images: [Icon]
}

let source = URL(fileURLWithPath: CommandLine.arguments[1])
let directory = URL(fileURLWithPath: CommandLine.arguments[2])
let data = try Data(contentsOf: directory.appendingPathComponent("Contents.json"))
let catalog = try JSONDecoder().decode(Catalog.self, from: data)
guard let image = NSImage(contentsOf: source) else { fatalError("Cannot read ReadFrog icon") }

// A transparent icon from the extension cannot be submitted to the iOS App Store.
for entry in catalog.images {
    guard let filename = entry.filename,
          let size = entry.size.split(separator: "x").first.flatMap({ Int($0) }) else { continue }
    let pixels = size * (Int((entry.scale ?? "1x").dropLast()) ?? 1)
    let bounds = CGRect(x: 0, y: 0, width: pixels, height: pixels)
    guard let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
        fatalError("Cannot create icon bitmap")
    }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    context.setFillColor(CGColor(red: 0.98, green: 0.99, blue: 0.94, alpha: 1))
    context.fill(bounds)
    context.interpolationQuality = .high
    image.draw(in: bounds)
    guard let rendered = context.makeImage(),
          let png = NSBitmapImageRep(cgImage: rendered).representation(using: .png, properties: [:]) else {
        fatalError("Cannot encode icon bitmap")
    }
    try png.write(to: directory.appendingPathComponent(filename))
}
