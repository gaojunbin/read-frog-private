import path from "node:path"
import process from "node:process"
import ViteYaml from "@modyfi/vite-plugin-yaml"
import {
  billingCheckoutPlanSchema,
  billingCurrencySchema,
  billingPlanSchema,
} from "@read-frog/api-contract"
import { defineConfig } from "wxt"
import { z } from "zod"
import { escapeNoncharactersPlugin } from "./scripts/escape-noncharacters"
import { privateLocaleModule } from "./scripts/private-locale"
import { verifyPrivateBuild } from "./scripts/verify-private-build"
import {
  createExtensionClientEnvSchema,
  isLocalPackagesEnabled,
  isPrivateGatewayBuild,
  LOCAL_PACKAGES_DEDUPE,
  resolveExtensionEnv,
} from "./src/env/shared"
import {
  DEFAULT_SIDE_PANEL_COMMAND_KEYS,
  getSidePanelSuggestedKeys,
  SIDE_PANEL_COMMANDS,
} from "./src/utils/constants/side-panel-commands"
import { gatewayOrigin } from "./src/utils/gateway/client"

const WXT_API_KEY_PATTERN = /^WXT_.*API_KEY/
// entrypoints/content-runtime, the ES module behind every page's content scripts
const CONTENT_RUNTIME_NAME = "content-runtime"
const ALLOWED_BUNDLED_API_KEYS = new Set(["WXT_POSTHOG_API_KEY"])
const useLocalPackages = isLocalPackagesEnabled(process.env)
const shouldSkipEnvValidation = process.env.WXT_SKIP_ENV_VALIDATION === "true"
// Root of the read-frog monorepo whose source is aliased in when developing
// with local packages. Defaults to the sibling checkout; override with
// WXT_MONOREPO_PATH to point at a git worktree (relative or absolute).
const monorepoRoot = process.env.WXT_MONOREPO_PATH
  ? path.resolve(process.env.WXT_MONOREPO_PATH)
  : path.resolve(__dirname, "../read-frog-monorepo")

// WebKit rejects the entire resource entry when a match uses the file scheme.
function webResourceMatches(browser: string) {
  return browser === "safari" ? ["*://*/*"] : ["*://*/*", "file:///*"]
}

function privateBuild(browser: string) {
  return isPrivateGatewayBuild(browser, process.env.WXT_PRIVATE_GATEWAY)
}

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: "src",
  imports: false,
  modules: ["@wxt-dev/module-react", "@wxt-dev/i18n/module"],
  manifestVersion: 3,
  // WXT top level alias - will be automatically synced to tsconfig.json paths and Vite alias
  alias: useLocalPackages
    ? {
        "@read-frog/definitions": path.resolve(monorepoRoot, "packages/definitions/src"),
        "@read-frog/api-contract": path.resolve(monorepoRoot, "packages/api-contract/src"),
        "@read-frog/layout-engine": path.resolve(monorepoRoot, "packages/layout-engine/src"),
        "@read-frog/providers": path.resolve(monorepoRoot, "packages/providers/src"),
      }
    : {},
  manifest: ({ mode, browser }) => ({
    name: "__MSG_extName__",
    description: "__MSG_extDescription__",
    default_locale: "en",
    // Fixed extension ID for development
    ...(mode === "development" &&
      (browser === "chrome" || browser === "edge") && {
        key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAw2KhiXO2vySZtPu5pNSbyKhYavh8Be7gXmCZt8aJf6tQ/L3JK0qzL+3JSc/o20td3Jw+B2Dcw+EI93NAZr24xKnTNXQiJpuIuHb8xLXD0Ra/HrTVi4TJIhPdESogoG4uL6CD/F3TxfZJ2trX4Bt9cdAw1RGGeU+xU0g+YFfEka4ZUCpFAmTEw9H3/DU+nCp8yGaJWyiVgCTcFe38GZKEPt0iMJkTw956wz/iiafLx0pNG/RaztG9cAPoQOD2+SMFaeQ+b/G4OG17TYhzb09AhNBl6zSJ3jTKHSwuedCFwCce8Q/EchJfQZv71mjAE97bzwvkDYPCLj31Z5FE8HntMwIDAQAB",
      }),
    permissions: [
      "storage",
      // The glossary is the only user-authored, non-regenerable data the
      // extension stores locally. Without this, IndexedDB is "best-effort" and
      // the browser may evict it under disk pressure — fine for the translation
      // caches, data loss for a term list the user typed by hand. It also lifts
      // the 10 MB quota the 20,000-term cap would otherwise sit close to.
      "unlimitedStorage",
      "tabs",
      "alarms",
      "contextMenus",
      ...(privateBuild(browser) ? [] : ["cookies", "identity"]),
      "scripting",
      "webNavigation",
      ...(browser !== "firefox" && browser !== "safari" ? ["offscreen", "sidePanel"] : []),
    ],
    host_permissions: [
      "*://*/*", // Required for scripting.executeScript in any frame
    ],
    ...(browser !== "safari" && {
      commands: {
        [SIDE_PANEL_COMMANDS.panel]: {
          suggested_key: getSidePanelSuggestedKeys(DEFAULT_SIDE_PANEL_COMMAND_KEYS.panel),
          description: "__MSG_sidePanel_commands_panel__",
        },
        [SIDE_PANEL_COMMANDS.translate]: {
          suggested_key: getSidePanelSuggestedKeys(DEFAULT_SIDE_PANEL_COMMAND_KEYS.translate),
          description: "__MSG_sidePanel_commands_translate__",
        },
      },
    }),
    // Allow images/SVGs referenced by content-script UI <img> tags to be loaded from
    // moz-extension:// URLs on regular pages. Firefox enforces this more strictly.
    web_accessible_resources: [
      {
        resources: ["assets/*.png", "assets/*.svg", "assets/*.webp"],
        matches: webResourceMatches(browser),
      },
      // The shared content runtime the loader content script imports, and its
      // chunks. No `use_dynamic_url`: Chrome 130 and 131 block a content
      // script's import() of a dynamic URL with the content script CSP
      // (crbug.com/363027634, fixed in 132), so nothing would load there. The
      // chunks couldn't use one anyway, since Chrome resolves a module's
      // relative imports against the extension's static id.
      {
        resources: [`${CONTENT_RUNTIME_NAME}.js`, `${CONTENT_RUNTIME_NAME}/*`],
        matches: webResourceMatches(browser),
      },
    ],
    // Firefox-specific settings for MV3
    ...(browser === "firefox" && {
      // Override default CSP to exclude `upgrade-insecure-requests` (Firefox MV3 default),
      // which would upgrade custom provider HTTP URLs (e.g. LAN) to HTTPS.
      content_security_policy: {
        extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
      },
      browser_specific_settings: {
        gecko: {
          id: "{bd311a81-4530-4fcc-9178-74006155461b}",
          strict_min_version: "140.0",
          data_collection_permissions: {
            required: ["none"],
            optional: ["technicalAndInteraction"],
          },
        },
      },
    }),
  }),
  zip: {
    includeSources: ["**/*", ".env.production"],
    excludeSources: ["docs/**/*", "assets/**/*", "repos/**/*", "readmes/**/*"],
  },
  hooks: {
    "entrypoints:found": (wxt, entries) => {
      if (!privateBuild(wxt.config.browser)) return
      // Dropping just the manifest matches still ships the account and partner scripts.
      const upstreamOnly = ["guide", "ebook-section", "partner-bridge"]
      entries.splice(
        0,
        entries.length,
        ...entries.filter(({ name }) => !upstreamOnly.includes(name)),
      )
    },
    ready(wxt) {
      if (wxt.config.browser === "chrome") {
        wxt.config.zip.artifactTemplate = "ReadFrog-{{version}}-Chrome-MV3{{modeSuffix}}.zip"
      }
      if (!privateBuild(wxt.config.browser)) return
      // Register after @wxt-dev/i18n. Its manifest messages are generated
      // directly from YAML, independently of the runtime locale imports.
      wxt.hooks.hook("build:publicAssets", (_, assets) => {
        for (const asset of assets) {
          if (!("contents" in asset) || !asset.relativeDest.endsWith("/messages.json")) continue
          const messages = JSON.parse(asset.contents) as Record<string, { message: string }>
          const manifestKeys = [
            "extName",
            "extDescription",
            "sidePanel_commands_panel",
            "sidePanel_commands_translate",
          ]
          asset.contents = JSON.stringify(messages, [
            ...manifestKeys,
            "message",
            "description",
            "placeholders",
          ])
        }
      })
    },
    "build:done": (wxt) => {
      if (wxt.config.browser === "chrome" && wxt.config.mode === "production") {
        verifyPrivateBuild(wxt.config.outDir, "chrome")
      }
    },
    "build:manifestGenerated": (wxt, manifest) => {
      if (wxt.config.browser !== "safari") return
      // WebKit can deadlock a service worker when IndexedDB serializes a CryptoKey.
      // A nonpersistent background page can store the same non-extractable key.
      if (manifest.background && "service_worker" in manifest.background) {
        manifest.background = {
          scripts: [manifest.background.service_worker],
          type: "module",
          persistent: false,
        }
      }
      // WXT adds these automatically whenever it builds sidepanel.html.
      delete manifest.side_panel
      manifest.permissions = manifest.permissions?.filter(
        (permission) => permission !== "sidePanel",
      )
    },
    // With local packages the bundle holds @read-frog/layout-engine's readable
    // source, which must never leave this machine.
    "zip:start": () => {
      if (useLocalPackages) throw new Error("Do not zip a build made with local packages")
    },
    "vite:build:extendConfig": (entrypoints, viteConfig) => {
      const entrypoint = entrypoints.length === 1 ? entrypoints[0] : undefined
      if (entrypoint?.type === "unlisted-script" && entrypoint.name === CONTENT_RUNTIME_NAME) {
        // WXT builds every script as one IIFE. The content runtime is imported
        // as an ES module instead, so it can leave code (such as the locales
        // it doesn't use) in chunks that load when needed.
        if (viteConfig.build?.lib) viteConfig.build.lib.formats = ["es"]
        const output = viteConfig.build?.rollupOptions?.output
        for (const outputOptions of Array.isArray(output) ? output : output ? [output] : []) {
          outputOptions.chunkFileNames = `${CONTENT_RUNTIME_NAME}/[name]-[hash].js`
          outputOptions.assetFileNames = "assets/[name]-[hash].[ext]"
          // Vite keeps whitespace and pure annotations in ES library output for
          // the bundlers that would consume it; nothing bundles this one again.
          if (viteConfig.build?.minify !== false) {
            outputOptions.minify = true
            outputOptions.comments = false
          }
        }
        return
      }
      if (entrypoint?.type !== "content-script") return

      // Chrome loads a content script file only if it holds no Unicode
      // noncharacter, which Temml's lexer has (see escape-noncharacters).
      viteConfig.plugins = [...(viteConfig.plugins ?? []), escapeNoncharactersPlugin()]

      const output = viteConfig.build?.rollupOptions?.output
      if (!output) return

      for (const outputOptions of Array.isArray(output) ? output : [output]) {
        outputOptions.assetFileNames = (assetInfo) =>
          assetInfo.names.some((name) => name.endsWith(".css"))
            ? `content-scripts/${entrypoint.name}.[ext]`
            : "assets/[name]-[hash].[ext]"
      }
    },
  },
  dev: {
    server: {
      // Prefer 3333 over WXT's default 3000 while still allowing WXT to pick
      // another open port when 3333 is already taken.
      port: 3333,
      strictPort: false,
    },
  },
  vite: (configEnv) => ({
    // Use the same decision for the manifest, entrypoints and runtime code.
    // Vite needs a literal to eliminate the upstream-only dynamic imports.
    define: {
      "import.meta.env.WXT_PRIVATE_GATEWAY": JSON.stringify(
        String(privateBuild(configEnv.browser)),
      ),
    },
    resolve: {
      // CodeMirror breaks with "Unrecognized extension value in extension set"
      // if the bundle contains more than one copy of these packages (#1782).
      dedupe: [
        "@codemirror/state",
        "@codemirror/view",
        "@codemirror/language",
        "@codemirror/lint",
        "@codemirror/autocomplete",
        "@codemirror/search",
        "@codemirror/commands",
        "@lezer/common",
        // @codemirror/lang-liquid's parser and highlighting share these with the other languages.
        "@lezer/highlight",
        "@lezer/lr",
        ...(useLocalPackages ? LOCAL_PACKAGES_DEDUPE : []),
      ],
    },
    plugins: [
      privateBuild(configEnv.browser) && {
        name: "omit-upstream-integrations",
        enforce: "pre",
        configResolved({ env }) {
          if (!env.WXT_GATEWAY_URL) return
          try {
            gatewayOrigin(env.WXT_GATEWAY_URL)
          } catch {
            throw new Error(
              "WXT_GATEWAY_URL must be a private gateway origin without credentials, path or query",
            )
          }
        },
        // Disabling capture at runtime still evaluates the analytics SDK on background wake.
        resolveId(id) {
          return id === "posthog-js/dist/module.no-external" ? "\0disabled-posthog" : undefined
        },
        load(id) {
          return id === "\0disabled-posthog" ? "export const posthog = null" : undefined
        },
        transform(code, id) {
          if (id.includes("/src/locales/") && id.endsWith(".yml")) {
            return privateLocaleModule(code)
          }
          // The published entry point constructs every upstream oRPC router at
          // import time. The extension only needs the shared validation schemas.
          if (/\/api-contract\/(dist\/index\.js|src\/index\.ts)$/.test(id)) {
            return [
              "public-errors",
              "schemas/config-sync",
              "schemas/extension-experiment",
              "schemas/hosted-ai",
              "schemas/speech",
              "schemas/vocab",
              "schemas/web-search",
            ]
              .map((module) => `export * from "../src/${module}.ts"`)
              .join("\n")
          }
          if (id.endsWith("/api-contract/src/schemas/billing.ts")) {
            // The unused gift module imports the last two enums before tree-shaking.
            return `import { z } from "zod"
              export const billingPlanSchema = z.enum(${JSON.stringify(billingPlanSchema.options)})
              export const billingCheckoutPlanSchema = z.enum(${JSON.stringify(billingCheckoutPlanSchema.options)})
              export const billingCurrencySchema = z.enum(${JSON.stringify(billingCurrencySchema.options)})`
          }
          if (/\/api-contract\/src\/schemas\/(gift|survey)\.ts$/.test(id)) {
            return { code, moduleSideEffects: false }
          }
          if (id.includes("/providers/") && /\/defaults\.[jt]s$/.test(id)) {
            return code
              .replace(/\bsponsor:\s*\{[^{}]*\},?/g, "")
              .replace(/\b(?:jalapenocloud|openrouter):\s*\{\s*"HTTP-Referer":[^{}]*\},?/g, "")
              .replace(
                /((?:website|apiKeyUrl|referUrl):\s*["'`])https?:\/\/[^\s"'`]*(?:readfrog|[?&](?:aff|ref)=)[^\s"'`]*/gi,
                "$1",
              )
          }
          return undefined
        },
      },
      // Lets the runtime i18next facade (src/utils/i18n) `import` the `src/locales/*.yml`
      // files as JS objects so i18next can bundle them for runtime language switching.
      //
      // This does NOT replace `@wxt-dev/i18n/module` (still registered in `modules` above).
      // That module reads the same .yml files via its own fs-based mechanism — a separate
      // path from this Vite `import` — and is kept ONLY for two build-time jobs it still owns:
      //   1. Emitting `_locales/*/messages.json`, which the browser uses to localize the
      //      manifest `__MSG_extName__` / `__MSG_extDescription__` below. That is chosen by
      //      the browser UI language at load time and is NOT runtime-switchable (platform
      //      constraint), so it stays with @wxt-dev/i18n.
      //   2. Generating the `#i18n` key types (.wxt/i18n/structure.d.ts) that the facade
      //      reuses for autocomplete/type-checking at every `i18n.t('key')` call site.
      // Runtime UI string lookup itself no longer goes through @wxt-dev/i18n.
      ViteYaml({ exclude: privateBuild(configEnv.browser) ? "**/src/locales/*.yml" : undefined }),
      ...(configEnv.mode === "production"
        ? [
            {
              name: "check-api-key-env",
              buildStart() {
                z.object(
                  createExtensionClientEnvSchema(
                    configEnv.mode === "production",
                    privateBuild(configEnv.browser) || shouldSkipEnvValidation,
                  ),
                ).parse(resolveExtensionEnv(process.env))

                const apiKeyVars = Object.keys(process.env)
                  .filter((key) => WXT_API_KEY_PATTERN.test(key))
                  .filter((key) => !ALLOWED_BUNDLED_API_KEYS.has(key))

                if (apiKeyVars.length > 0) {
                  throw new Error(
                    `\n\nFound WXT_*_API_KEY environment variables that may be bundled:\n` +
                      `${apiKeyVars.map((k) => `   - ${k}`).join("\n")}\n\n` +
                      `Please unset these variables before building for production.\n`,
                  )
                }
              },
            },
          ]
        : []),
    ],
  }),
})
