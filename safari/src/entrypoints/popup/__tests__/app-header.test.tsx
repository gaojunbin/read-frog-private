// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { storage } from "#imports"
import App from "../app"

const state = vi.hoisted(() => ({
  off: new Set<string>(),
  sessionPending: false,
  choose: vi.fn<(id: string) => void>(),
}))

vi.mock("@/components/llm-providers/use-feature-providers", () => ({
  useFeatureProvider: (feature: string) => ({
    providers: [],
    providerId: feature,
    setProviderId: state.choose,
  }),
}))
vi.mock("@/components/llm-providers/provider-selector", () => ({
  default: ({ value, onChange }: { value: string; onChange: (id: string) => void }) => (
    <button type="button" onClick={() => onChange("second-model")}>
      {value}
    </button>
  ),
}))

vi.mock("@/hooks/use-feature-on", () => ({
  useFeatureOn: (id: string) => !state.off.has(id),
}))
vi.mock("@/utils/i18n", () => ({ i18n: { t: (key: string) => key } }))
vi.mock("@/utils/auth/auth-client", () => ({
  authClient: { useSession: () => ({ isPending: state.sessionPending }) },
}))
vi.mock("@/utils/navigation", () => ({ openOptionsPage: vi.fn<() => Promise<void>>() }))

// The header is what is under test: everything in it is a stub that says what it is.
function stub(testId: string) {
  return () => <div data-testid={testId} />
}
vi.mock("@/components/user-account-menu", () => ({ UserAccountMenuPopup: stub("account") }))
vi.mock("../components/translation-hub-button", () => ({
  TranslationHubButton: stub("translation-hub"),
}))
vi.mock("../components/usage-ring", () => ({ UsageRing: stub("usage-ring") }))
vi.mock("../components/simple-mode-button", () => ({ SimpleModeButton: stub("simple-mode") }))

vi.mock("@/components/config-sync/config-sync-notices", () => ({
  ConfigSyncNotices: () => null,
  ConfigSyncOnOpen: () => null,
}))
vi.mock("../components/ai-smart-context", () => ({ AISmartContext: () => null }))
vi.mock("../components/always-translate", () => ({ AlwaysTranslate: () => null }))
vi.mock("../components/difficult-words-button", () => ({ DifficultWordsButton: stub("words") }))
vi.mock("../components/language-options-selector", () => ({ default: stub("languages") }))
vi.mock("../components/more-menu", () => ({ MoreMenu: () => null }))
vi.mock("../components/node-translation-hotkey-selector", () => ({ default: () => null }))
vi.mock("../components/providers-field", () => ({ default: stub("all-providers") }))
vi.mock("../components/site-control-toggle", () => ({ SiteControlToggle: stub("site") }))
vi.mock("../components/store-review-prompt", () => ({ StoreReviewPrompt: () => null }))
vi.mock("../components/translate-button", () => ({ default: stub("translate") }))
vi.mock("../components/translate-prompt-selector", () => ({ default: stub("style") }))
vi.mock("../components/translation-mode-selector", () => ({ default: stub("mode") }))

/** The header's right-hand buttons, left to right. */
function headerButtons() {
  return [...screen.getByTestId("usage-ring").parentElement!.children].map((el) =>
    el.getAttribute("data-testid"),
  )
}

beforeEach(() => {
  state.off = new Set()
  state.sessionPending = false
})

describe("popup header", () => {
  it("remembers the compact view and uses only the page translation provider", async () => {
    const { unmount } = render(<App />)
    fireEvent.click(screen.getByRole("button", { name: "popup.compactView" }))
    expect(await storage.getItem("local:compactPopup")).toBe(true)
    for (const id of ["languages", "mode", "translate"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument()
    }
    for (const id of [
      "account",
      "simple-mode",
      "all-providers",
      "site",
      "style",
      "words",
      "usage-ring",
    ]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument()
    }
    fireEvent.click(screen.getByRole("button", { name: "pageTranslation" }))
    expect(state.choose).toHaveBeenCalledWith("second-model")
    unmount()
    render(<App initialCompact />)
    fireEvent.click(screen.getByRole("button", { name: "popup.fullView" }))
    expect(await storage.getItem("local:compactPopup")).toBe(false)
    for (const id of [
      "account",
      "simple-mode",
      "all-providers",
      "site",
      "style",
      "words",
      "usage-ring",
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument()
    }
  })

  it("keeps the feature switches accessible when page translation is turned off", () => {
    state.off.add("pageTranslation")
    render(<App initialCompact />)
    expect(screen.getByTestId("simple-mode")).toBeInTheDocument()
    expect(screen.queryByTestId("translate")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "popup.compactView" })).not.toBeInTheDocument()
  })

  it("has the Translation Hub button, then the usage ring and Simple mode", () => {
    render(<App />)
    expect(headerButtons()).toEqual(["translation-hub", "usage-ring", "simple-mode"])
  })

  it("leaves the Translation Hub button out while simple mode has the hub off", () => {
    state.off = new Set(["translationHub"])
    render(<App />)
    expect(screen.queryByTestId("translation-hub")).not.toBeInTheDocument()
    expect(headerButtons()).toEqual(["usage-ring", "simple-mode"])
  })

  it("holds the Translation Hub button back until the session is read, then keeps it", () => {
    state.sessionPending = true
    const { rerender } = render(<App />)
    // The real ring mounts when the session is read; a hub shown before it would jump left.
    expect(screen.queryByTestId("translation-hub")).not.toBeInTheDocument()

    state.sessionPending = false
    rerender(<App />)
    expect(headerButtons()).toEqual(["translation-hub", "usage-ring", "simple-mode"])

    // Fetching a signed-out session again makes it pending again; the header stays as it is.
    state.sessionPending = true
    rerender(<App />)
    expect(headerButtons()).toEqual(["translation-hub", "usage-ring", "simple-mode"])
  })
})
