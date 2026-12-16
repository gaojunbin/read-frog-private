import { createEnv } from "@t3-oss/env-core"
import { PRIVATE_API, PRIVATE_GATEWAY } from "./private"
import { createExtensionClientEnvSchema, resolveExtensionEnv } from "./shared"

function publicEnv() {
  return createEnv({
    clientPrefix: "WXT_",
    client: createExtensionClientEnvSchema(
      import.meta.env.PROD,
      import.meta.env.WXT_SKIP_ENV_VALIDATION === "true",
    ),
    runtimeEnv: resolveExtensionEnv(import.meta.env),
    emptyStringAsUndefined: true,
  })
}

export const env: ReturnType<typeof publicEnv> = PRIVATE_GATEWAY
  ? {
      WXT_API_URL: PRIVATE_API,
      WXT_WEBSITE_URL: PRIVATE_API,
      WXT_OFFICIAL_SITE_ORIGINS: [],
      WXT_AUTH_COOKIE_DOMAINS: [],
      WXT_ANALYTICS_DAILY_FEATURE_CACHE_ENABLED: false,
    }
  : publicEnv()
