import { browser } from "wxt/browser"

export const PRIVATE_GATEWAY =
  import.meta.env.BROWSER === "safari" || import.meta.env.WXT_PRIVATE_GATEWAY === "true"

// Better Auth and oRPC need an absolute HTTP URL before their custom fetch
// runs. Bind the non-routable marker to this extension's runtime identity.
const runtimeId = browser?.runtime?.id?.toLowerCase().replace(/[^a-z0-9-]/g, "-")
export const PRIVATE_API = `https://${runtimeId || "extension"}.invalid`
export const ACCOUNT_ROUTE = "/usage"
export const PRESET_GATEWAY = import.meta.env.WXT_GATEWAY_URL as string | undefined
