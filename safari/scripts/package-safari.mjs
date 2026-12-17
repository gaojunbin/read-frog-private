import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import process from "node:process"

const root = path.resolve(import.meta.dirname, "..")
const extension = path.join(root, ".output/safari-mv3")
const destination = path.join(root, ".output/apple")
const project = path.join(destination, "ReadFrog")
const app = path.join(project, "Shared (App)")
const resources = path.join(app, "Resources")
const template = path.join(import.meta.dirname, "safari")
const { version } = JSON.parse(readFileSync(path.join(extension, "manifest.json"), "utf8"))
const identifier = process.env.READFROG_BUNDLE_ID ?? "com.gaojunbin.readfrog"
if (!/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(identifier)) {
  throw new Error("READFROG_BUNDLE_ID must be a reverse DNS identifier")
}

// Importing the upstream Google HTML or Edge speech client can embed fixed
// credentials even when no secrets were supplied to the build.
const credentialedClient =
  /translate-pa\.googleapis\.com|dev\.microsofttranslator\.com|speech\.platform\.bing\.com|AIza[\w-]{35}/
const upstreamLinks =
  /readfrog\.app|readfrog\.s\.gy|github\.com\/mengxi-ream\/read-frog|discord\.gg\/ej45e3PezJ|claude\.ai\/directory\/read-frog|read-frog-partner-page|read-frog-translate-l|read-frog-open-ai-translator|[?&](?:aff|utm_source)=readfrog|jalapeno-cloud\.ai\/readfrog|x-aio\.com\/zh\/register\?ref=|posthog\.com/i
const upstreamPrompts =
  /Pro or Ultra|gift friends a month of Pro|upgrade to Pro|120,000 tokens per week|monthly AI subtitle quota|last payment for Read Frog|automatic cloud sync|on the Read Frog website|云端自动同步|升级 Pro|管理订阅|在陪读蛙网站上/i
const upstreamIntegrations =
  /WXT_POSTHOG|trackFeatureUsedEvent|trackSidePanelEvent|trackBuiltInAiPromptEvent|sponsorJalapenoCloud|sponsorIfapi|X-Jalapeno-Title|\/billing\/checkout|GIFT_NOT_ELIGIBLE|\/config-sync\/push/
for (const file of readdirSync(extension, { recursive: true })) {
  if (/(?:^|\/)(?:wechat-account-|partner-bridge\.js|guide\.js|ebook-section\.js)/.test(file)) {
    throw new Error(`Unexpected upstream-only resource: ${String(file)}`)
  }
  if (!/\.(?:js|json|html|css)$/.test(file)) continue
  const body = readFileSync(path.join(extension, file), "utf8")
  if (
    upstreamLinks.test(body) ||
    /(?:transport|gateway|reader)\.invalid\b/i.test(body) ||
    /tally\.so\/r\/|chatgpt\.com\/plugins\/plugin_asdk_app_/i.test(body)
  ) {
    throw new Error(`Unexpected upstream address in ${String(file)}`)
  }
  if (credentialedClient.test(body)) {
    throw new Error(`Unexpected credentialed translation or speech client in ${String(file)}`)
  }
  if (upstreamPrompts.test(body)) {
    throw new Error(`Unexpected upstream account prompt in ${String(file)}`)
  }
  if (upstreamIntegrations.test(body)) {
    throw new Error(`Unexpected upstream integration in ${String(file)}`)
  }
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
