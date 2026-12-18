import { IconArrowsMaximize } from "@tabler/icons-react"
import ProviderSelector from "@/components/llm-providers/provider-selector"
import { useFeatureProvider } from "@/components/llm-providers/use-feature-providers"
import { Button } from "@/components/ui/base-ui/button"
import { i18n } from "@/utils/i18n"
import LanguageOptionsSelector from "./language-options-selector"
import TranslateButton from "./translate-button"
import TranslationModeSelector from "./translation-mode-selector"

export function CompactPopup({ onExpand }: { onExpand: () => void }) {
  const { providers, providerId, setProviderId } = useFeatureProvider("pageTranslation")
  const expand = i18n.t("popup.fullView")

  // Menus render in a portal. Give the popup room for scrolling only while a picker is open.
  return (
    <div className="flex flex-col gap-3 bg-background px-5 py-4 has-[[aria-expanded=true]]:min-h-[380px]">
      <LanguageOptionsSelector />
      <div className="flex items-center gap-2">
        <ProviderSelector
          providers={providers}
          value={providerId}
          onChange={setProviderId}
          placeholder={i18n.t("popup.providers.title")}
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={expand}
          title={expand}
          onClick={onExpand}
        >
          <IconArrowsMaximize />
        </Button>
      </div>
      <div className="flex items-center gap-2">
        <TranslationModeSelector showLabel />
        <TranslateButton className="min-w-0 flex-1" />
      </div>
    </div>
  )
}
