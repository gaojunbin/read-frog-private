import { browser } from "#imports"
import { PRIVATE_GATEWAY } from "@/env/private"

export { APP_NAME } from "@read-frog/definitions"
const manifest = browser.runtime.getManifest()
export const EXTENSION_VERSION = manifest.version

/** The address the popup and the options page both send users to. */
export const SUPPORT_EMAIL = PRIVATE_GATEWAY ? "" : "support@readfrog.app"
