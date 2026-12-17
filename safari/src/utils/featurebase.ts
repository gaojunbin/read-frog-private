import type { SupportedUiLocale } from "@/utils/i18n/resources"
import { PRIVATE_GATEWAY } from "@/env/private"
import { accountUrl } from "@/utils/app-links"

export type FeaturebasePortalDestination = "feedback" | "roadmap" | "tickets"

export function buildFeaturebasePortalUrl({
  destination,
  locale,
  metadata,
}: {
  destination: FeaturebasePortalDestination
  locale: SupportedUiLocale
  metadata?: Record<string, string | undefined>
}) {
  if (PRIVATE_GATEWAY) return accountUrl()
  const pathname = destination === "feedback" ? `/${locale}` : `/${locale}/${destination}`
  const url = new URL(pathname, "https://feedback.readfrog.app")

  const definedMetadata = metadata
    ? Object.fromEntries(
        Object.entries(metadata).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      )
    : undefined

  if (definedMetadata && Object.keys(definedMetadata).length > 0) {
    url.searchParams.set("metaData", JSON.stringify(definedMetadata))
  }

  return url.toString()
}
