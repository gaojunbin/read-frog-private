export const PRIVATE_GATEWAY =
  import.meta.env.BROWSER === "safari" || import.meta.env.WXT_PRIVATE_GATEWAY === "true"

// Better Auth and oRPC need an absolute HTTP URL before their custom fetch
// runs. The reserved .invalid TLD is only a marker for the background transport.
export const PRIVATE_API = "https://transport.invalid"
export const ACCOUNT_ROUTE = "/usage"
export const PRESET_GATEWAY = import.meta.env.WXT_GATEWAY_URL as string | undefined
