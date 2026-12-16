import { createEnv } from "@t3-oss/env-core"
import { PRIVATE_API, PRIVATE_GATEWAY, PRIVATE_SITE } from "./private"
import { createExtensionClientEnvSchema, resolveExtensionEnv } from "./shared"

const shouldSkipRequiredProductionEnv =
  PRIVATE_GATEWAY || import.meta.env.WXT_SKIP_ENV_VALIDATION === "true"
const extensionClientEnvSchema = createExtensionClientEnvSchema(
  import.meta.env.PROD,
  shouldSkipRequiredProductionEnv,
)

export const env = createEnv({
  clientPrefix: "WXT_",
  client: extensionClientEnvSchema,
  runtimeEnv: PRIVATE_GATEWAY
    ? {
        WXT_API_URL: PRIVATE_API,
        WXT_WEBSITE_URL: PRIVATE_SITE,
        WXT_OFFICIAL_SITE_ORIGINS: PRIVATE_SITE,
        WXT_AUTH_COOKIE_DOMAINS: "gateway.invalid",
        WXT_GOOGLE_CLIENT_ID: import.meta.env.WXT_GOOGLE_CLIENT_ID,
      }
    : resolveExtensionEnv(import.meta.env),
  emptyStringAsUndefined: true,
})
