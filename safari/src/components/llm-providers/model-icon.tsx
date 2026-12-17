import type { ComponentProps } from "react"
import type { Theme } from "@/types/config/theme"
import type { ProviderSelectorOption } from "@/utils/providers/provider-display"
import ProviderIcon, { normalizeLogoUrl } from "@/components/provider-icon"
import { PROVIDER_ITEMS } from "@/utils/constants/providers"
import {
  getProviderLogo,
  getProviderName,
  isSystemProviderSelectorItem,
} from "@/utils/providers/provider-display"
import { BUILT_IN_AI_PROVIDER_LOGO } from "@/utils/providers/provider-registry"
import { cn } from "@/utils/styles/utils"

type ModelIconSize = "sm" | "base"

const MODEL_BADGE_CLASS: Record<ModelIconSize, string> = {
  sm: "size-2.5",
  base: "size-3",
}

/** The logo of the company that makes a model, or null when the extension has none for it. */
export function getModelVendorLogo(vendor: string | null | undefined, theme: Theme): string | null {
  if (typeof vendor !== "string" || !Object.hasOwn(PROVIDER_ITEMS, vendor)) {
    return null
  }
  return PROVIDER_ITEMS[vendor as keyof typeof PROVIDER_ITEMS].logo(theme)
}

/** The badge distinguishes managed models from the user's own provider keys. */
export function ModelIcon({
  vendor,
  theme,
  size = "sm",
  ...props
}: {
  vendor: string | null | undefined
  theme: Theme
  size?: ModelIconSize
} & Pick<ComponentProps<typeof ProviderIcon>, "name" | "className" | "textClassName">) {
  const vendorLogo = getModelVendorLogo(vendor, theme)
  if (!vendorLogo) {
    return <ProviderIcon logo={BUILT_IN_AI_PROVIDER_LOGO} size={size} {...props} />
  }

  return (
    <ProviderIcon
      logo={vendorLogo}
      size={size}
      badge={
        <img
          src={normalizeLogoUrl(BUILT_IN_AI_PROVIDER_LOGO)}
          alt=""
          aria-hidden
          data-slot="model-icon-badge"
          className={cn("absolute -right-[3px] -bottom-[3px]", MODEL_BADGE_CLASS[size])}
        />
      }
      {...props}
    />
  )
}

/** A provider menu option's icon: a Built-in AI model's, or the provider's own logo. */
export function ProviderOptionIcon({
  provider,
  theme,
  size = "sm",
  ...props
}: {
  provider: ProviderSelectorOption
  theme: Theme
  size?: ModelIconSize
} & Pick<ComponentProps<typeof ProviderIcon>, "className" | "textClassName">) {
  if (isSystemProviderSelectorItem(provider)) {
    return (
      <ModelIcon
        vendor={provider.vendor}
        name={getProviderName(provider)}
        theme={theme}
        size={size}
        {...props}
      />
    )
  }

  return (
    <ProviderIcon
      logo={getProviderLogo(provider, theme)}
      name={getProviderName(provider)}
      size={size}
      {...props}
    />
  )
}
