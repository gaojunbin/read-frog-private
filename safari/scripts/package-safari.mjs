import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import process from "node:process"
import { verifyPrivateBuild } from "./verify-private-build.ts"

const root = path.resolve(import.meta.dirname, "..")
const extension = path.join(root, ".output/safari-mv3")
const destination = path.join(root, ".output/apple")
const project = path.join(destination, "ReadFrog")
const app = path.join(project, "Shared (App)")
const resources = path.join(app, "Resources")
const template = path.join(import.meta.dirname, "safari")
const { version } = verifyPrivateBuild(extension, "safari")
const identifier = process.env.READFROG_BUNDLE_ID ?? "com.gaojunbin.readfrog"
if (!/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(identifier)) {
  throw new Error("READFROG_BUNDLE_ID must be a reverse DNS identifier")
}

mkdirSync(destination, { recursive: true })
execFileSync(
  "xcrun",
  [
    "safari-web-extension-packager",
    extension,
    "--app-name",
    "ReadFrog",
    "--bundle-identifier",
    identifier,
    "--project-location",
    destination,
    "--swift",
    "--copy-resources",
    "--no-open",
    "--no-prompt",
    "--force",
  ],
  { stdio: "inherit" },
)

// Match Origin as Fallback needs Safari 18.4. Use the same deployment
// baseline for the containing apps and their embedded extensions.
const pbxproj = path.join(project, "ReadFrog.xcodeproj/project.pbxproj")
const settings = readFileSync(pbxproj, "utf8")
  .replaceAll(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`)
  .replaceAll(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${version};`)
  .replaceAll(/IPHONEOS_DEPLOYMENT_TARGET = [^;]+;/g, "IPHONEOS_DEPLOYMENT_TARGET = 18.4;")
  .replaceAll(/MACOSX_DEPLOYMENT_TARGET = [^;]+;/g, "MACOSX_DEPLOYMENT_TARGET = 15.4;")
writeFileSync(pbxproj, settings)

const html = readFileSync(path.join(template, "Main.html"), "utf8").replace("{{version}}", version)
writeFileSync(path.join(resources, "Base.lproj/Main.html"), html)
for (const file of ["Style.css", "Script.js"]) {
  copyFileSync(path.join(template, path.basename(file)), path.join(resources, file))
}
const controller = path.join(app, "ViewController.swift")
const source = readFileSync(controller, "utf8")
const handler = /func userContentController\([^)]*didReceive message: WKScriptMessage\)\s*\{/
if (!handler.test(source)) throw new Error("Unexpected Safari packager message handler")
writeFileSync(
  controller,
  source
    .replace(
      handler,
      `$&
#if os(macOS)
        if message.body as? String == "open-releases" {
            NSWorkspace.shared.open(URL(string: "https://github.com/gaojunbin/read-frog-private/releases")!)
            return
        }
#endif`,
    )
    .replace(
      "self.webView.scrollView.isScrollEnabled = false",
      "self.webView.scrollView.isScrollEnabled = true",
    ),
)

const logo = path.join(root, "assets/read-frog-original.png")
copyFileSync(logo, path.join(resources, "Icon.png"))
execFileSync(
  "xcrun",
  [
    "swift",
    path.join(template, "icons.swift"),
    logo,
    path.join(app, "Assets.xcassets/AppIcon.appiconset"),
  ],
  { stdio: "inherit" },
)
console.log(`Open ${path.dirname(pbxproj)} to sign and run ReadFrog ${version}.`)
