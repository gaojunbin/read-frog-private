export const PRIVATE_GATEWAY =
  import.meta.env.BROWSER === "safari" || import.meta.env.WXT_PRIVATE_GATEWAY === "true"

// These names are local routing markers. Only the background resolves a request
// to the origin bound to the current account.
export const PRIVATE_API = "https://gateway.invalid"
export const PRIVATE_SITE = "https://reader.invalid"
export const ACCOUNT_ROUTE = "/usage"
export const PRESET_GATEWAY = import.meta.env.WXT_GATEWAY_URL as string | undefined
