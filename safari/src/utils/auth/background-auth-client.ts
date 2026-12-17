import { AUTH_BASE_PATH } from "@read-frog/definitions"
import { createAuthClient } from "better-auth/client"
import { env } from "@/env"
import { PRIVATE_GATEWAY } from "@/env/private"
import { gatewayFetch } from "../gateway/transport"

// Background scripts can fetch the API directly. UI authClient intentionally
// proxies through backgroundFetch for content-script contexts.
export const backgroundAuthClient = createAuthClient({
  baseURL: env.WXT_API_URL,
  basePath: AUTH_BASE_PATH,
  // In Safari a request to the API carries the session itself.
  fetchOptions: PRIVATE_GATEWAY
    ? { credentials: "omit", cache: "no-store", customFetchImpl: gatewayFetch }
    : { credentials: "include", cache: "no-store" },
})
