import type { Browser } from "wxt/browser"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"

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

export function verifyPrivateBuild(extension: string, browser: "chrome" | "safari") {
  const manifest: Browser.runtime.Manifest = JSON.parse(
    readFileSync(path.join(extension, "manifest.json"), "utf8"),
  )
  const permissions = new Set(manifest.permissions)
  if (permissions.has("cookies") || permissions.has("identity")) {
    throw new Error("Private gateway builds use the gateway sign-in tab and local session storage")
  }
  if (browser === "chrome") {
    const background = manifest.background
    if (
      manifest.manifest_version !== 3 ||
      !background ||
      !("service_worker" in background) ||
      !permissions.has("sidePanel") ||
      !permissions.has("offscreen")
    ) {
      throw new Error("Expected a Chrome MV3 service worker, side panel and offscreen support")
    }
    for (const file of [
      background.service_worker,
      manifest.action?.default_popup,
      manifest.options_ui?.page,
      manifest.side_panel?.default_path,
      "offscreen.html",
      "content-runtime.js",
    ]) {
      if (!file || !existsSync(path.join(extension, file))) {
        throw new Error(`Missing Chrome extension resource: ${file}`)
      }
    }
  }

  for (const file of readdirSync(extension, { recursive: true, encoding: "utf8" })) {
    if (
      /(?:^|[\\/])(?:wechat-account-|partner-bridge\.js|guide\.js|ebook-section\.js)/.test(file)
    ) {
      throw new Error(`Unexpected upstream-only resource: ${file}`)
    }
    if (!/\.(?:js|json|html|css)$/.test(file)) continue
    const body = readFileSync(path.join(extension, file), "utf8")
    if (
      upstreamLinks.test(body) ||
      /(?:transport|gateway|reader)\.invalid\b/i.test(body) ||
      /tally\.so\/r\/|chatgpt\.com\/plugins\/plugin_asdk_app_/i.test(body)
    ) {
      throw new Error(`Unexpected upstream address in ${file}`)
    }
    if (credentialedClient.test(body)) {
      throw new Error(`Unexpected credentialed translation or speech client in ${file}`)
    }
    if (upstreamPrompts.test(body)) {
      throw new Error(`Unexpected upstream account prompt in ${file}`)
    }
    if (upstreamIntegrations.test(body)) {
      throw new Error(`Unexpected upstream integration in ${file}`)
    }
  }
  return manifest
}
