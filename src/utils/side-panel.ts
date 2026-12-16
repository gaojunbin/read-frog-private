import type { Config } from "@/types/config/config"

/**
 * Whether the browser has a panel the extension can open beside the page:
 * Chrome's and Edge's side panel, or Firefox's sidebar. Safari uses a tab.
 */
export function hasSidePanel(): boolean {
  return import.meta.env.BROWSER !== "safari"
}

/** Includes the same tools in a Safari tab. */
export function isSidePanelEnabled(config: Pick<Config, "betaExperience">): boolean {
  return config.betaExperience.sidePanel
}
