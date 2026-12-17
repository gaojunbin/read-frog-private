import { IconArrowsMinimize, IconSettings } from "@tabler/icons-react"
import { useState } from "react"
import { storage } from "#imports"
import { ConfigSyncNotices, ConfigSyncOnOpen } from "@/components/config-sync/config-sync-notices"
import { UserAccountMenuPopup } from "@/components/user-account-menu"
import { PRIVATE_GATEWAY } from "@/env/private"
import { useFeatureOn } from "@/hooks/use-feature-on"
import { authClient } from "@/utils/auth/auth-client"
import { COMPACT_POPUP_KEY } from "@/utils/constants/storage-keys"
import { i18n } from "@/utils/i18n"
import { createLogger } from "@/utils/logging/logger"
import { openOptionsPage } from "@/utils/navigation"
import { version } from "../../../package.json"
import { AISmartContext } from "./components/ai-smart-context"
import { AlwaysTranslate } from "./components/always-translate"
import { CompactPopup } from "./components/compact-popup"
import { DifficultWordsButton } from "./components/difficult-words-button"
import LanguageOptionsSelector from "./components/language-options-selector"
import { MoreMenu } from "./components/more-menu"
import Hotkey from "./components/node-translation-hotkey-selector"
import ProvidersField from "./components/providers-field"
import { SimpleModeButton } from "./components/simple-mode-button"
import { SiteControlToggle } from "./components/site-control-toggle"
import { StoreReviewPrompt } from "./components/store-review-prompt"
import TranslateButton from "./components/translate-button"
import TranslatePromptSelector from "./components/translate-prompt-selector"
import { TranslationHubButton } from "./components/translation-hub-button"
import TranslationModeSelector from "./components/translation-mode-selector"
import { UsageRing } from "./components/usage-ring"

const log = createLogger("popup")

/**
 * Whether the session has been read at least once. A signed-out session goes back to pending
 * whenever it is fetched again, but by then the header has its final shape, so this stays true.
 */
function useSessionReadOnce() {
  const { isPending } = authClient.useSession()
  const [read, setRead] = useState(!isPending)
  if (!isPending && !read) setRead(true)
  return read
}

function App({ initialCompact = false }: { initialCompact?: boolean }) {
  const [compact, setCompact] = useState(initialCompact)
  const pageTranslationOn = useFeatureOn("pageTranslation")

  function changeView(next: boolean) {
    setCompact(next)
    void storage.setItem(COMPACT_POPUP_KEY, next).catch((error) => {
      log.warn("Could not remember the popup view", { error })
    })
  }

  if (compact && pageTranslationOn) {
    return <CompactPopup onExpand={() => changeView(false)} />
  }

  return <FullPopup pageTranslationOn={pageTranslationOn} onCompact={() => changeView(true)} />
}

function FullPopup({
  pageTranslationOn,
  onCompact,
}: {
  pageTranslationOn: boolean
  onCompact: () => void
}) {
  const translationHubOn = useFeatureOn("translationHub")
  // The usage ring mounts once the session is read, right of the hub. A hub already on screen
  // would then jump 36px left, under a click aimed at it, so it waits for the session too.
  const sessionRead = useSessionReadOnce()

  return (
    <>
      <div className="relative">
        <div className="flex flex-col gap-4 bg-background px-6 pt-5 pb-4">
          {/* The account side is just the avatar (or the avatar and Log in), with the
              name and plan in the avatar's menu: a name beside these buttons in the
              320px popup was cut to a letter or two. */}
          <div className="flex items-center justify-between gap-2">
            <UserAccountMenuPopup />
            <div className="flex shrink-0 items-center gap-1">
              {translationHubOn && sessionRead && <TranslationHubButton />}
              <UsageRing />
              <SimpleModeButton />
            </div>
          </div>
          {!PRIVATE_GATEWAY && <ConfigSyncOnOpen />}
          {!PRIVATE_GATEWAY && <ConfigSyncNotices />}
          <LanguageOptionsSelector />
          <ProvidersField />
          {pageTranslationOn && <TranslatePromptSelector />}
          {/* Difficult words is not part of page translation: its button stays when simple
              mode turns page translation off, and the row goes when it has nothing in it. */}
          <div className="flex w-full items-center gap-2 empty:hidden">
            {pageTranslationOn && (
              <>
                <TranslationModeSelector />
                <TranslateButton className="min-w-0 flex-1" />
              </>
            )}
            <DifficultWordsButton />
          </div>
          <SiteControlToggle />
          {pageTranslationOn && (
            <>
              <AlwaysTranslate />
              <Hotkey />
              <AISmartContext />
            </>
          )}
        </div>
        {/* Out of flow on purpose: the card appears on its own schedule, and letting it
            grow the popup would shift every control out from under the user's cursor. */}
        {!PRIVATE_GATEWAY && <StoreReviewPrompt />}
      </div>
      <div className="flex items-center justify-between bg-neutral-200 px-2 py-1 dark:bg-neutral-800">
        <button
          type="button"
          className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 hover:bg-neutral-300 dark:hover:bg-neutral-700"
          onClick={() => {
            void openOptionsPage()
          }}
        >
          <IconSettings className="size-4" />
          <span className="text-[13px] font-medium">{i18n.t("popup.options")}</span>
        </button>
        {pageTranslationOn && (
          <div className="@container flex min-w-8 flex-1 justify-center">
            <button
              type="button"
              className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[13px] font-medium hover:bg-neutral-300 dark:hover:bg-neutral-700"
              aria-label={i18n.t("popup.compactView")}
              title={i18n.t("popup.compactView")}
              onClick={onCompact}
            >
              <IconArrowsMinimize className="size-4 shrink-0" />
              <span className="hidden truncate @[104px]:inline">{i18n.t("popup.compactView")}</span>
            </button>
          </div>
        )}
        <span className="text-sm text-neutral-500 dark:text-neutral-400">{version}</span>
        <MoreMenu />
      </div>
    </>
  )
}

export default App
