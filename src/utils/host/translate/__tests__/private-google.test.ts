import { afterEach, describe, expect, it, vi } from "vitest"
import { fakeBrowser } from "wxt/testing/fake-browser"
import { getFreeTranslateProviderId } from "@/utils/config/free-translate-provider"
import { executeTranslate } from "../execute-translate"

vi.mock("@/env/private", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/env/private")>()),
  PRIVATE_GATEWAY: true,
}))

const provider = {
  id: "google-translate-default",
  name: "Google Translate",
  provider: "google-translate" as const,
  enabled: true,
}
const languages = {
  sourceCode: "en" as const,
  targetCode: "zh-Hans" as const,
  detectedCode: "en" as const,
  level: "intermediate" as const,
}

function translate(text: string, textFormat: "plain" | "html" = "plain", signal?: AbortSignal) {
  return executeTranslate(text, languages, provider, vi.fn(), {
    textFormat,
    signal,
    preserveLineBreaks: true,
  })
}

function stubGoogle(reply: (text: string) => string) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const endpoint = new URL(url instanceof Request ? url.url : url)
    expect(endpoint.origin + endpoint.pathname).toBe(
      "https://translate.googleapis.com/translate_a/single",
    )
    expect([...endpoint.searchParams.keys()].sort()).toEqual([
      "client",
      "dt",
      "nonced",
      "sl",
      "strip",
      "tl",
    ])
    expect(init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store" })
    expect(init?.headers).toBeUndefined()
    const body = init?.body as URLSearchParams
    expect([...body.keys()]).toEqual(["q"])
    return Response.json([[[reply(body.get("q")!)]]])
  })
  vi.stubGlobal("fetch", fetch)
  return fetch
}

describe("private Google guest translation", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    fakeBrowser.reset()
  })

  it("uses the same keyless service for the availability probe and the actual translation", async () => {
    const request = stubGoogle((text) => (text === "hello" ? "你好" : text))
    await expect(getFreeTranslateProviderId()).resolves.toBe(provider.id)
    const input = "First < b &amp; C++\n  - Second line"
    await expect(translate(input)).resolves.toBe(input)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it("sends only visible text and labels, preserves markup and escapes translated text", async () => {
    const request = stubGoogle((text) => {
      expect(text).toBe("Visit\ntip\nthe library")
      return "访问\n提示\n图书馆 <b>"
    })
    const html =
      'Visit <a data-rf-attr="1" title="tip">the library</a><code translate="no">raw</code>'
    await expect(translate(html, "html")).resolves.toBe(
      '访问 <a data-rf-attr="1" title="提示">图书馆 &lt;b&gt;</a><code translate="no">raw</code>',
    )
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("preserves line boundaries when Google joins two lines", async () => {
    stubGoogle((text) => (text.includes("\n") ? "合并" : text.includes("One") ? "一" : "二"))
    await expect(translate("One\n\n  - Two")).resolves.toBe("一\n\n  - 二")
  })

  it("keeps protected text and form values on the device", async () => {
    stubGoogle((text) => {
      expect(text).toBe("Find\nSearch")
      return "查找\n搜索"
    })
    const input =
      '<code>run()</code><b class="x notranslate">tag</b><input value="draft" placeholder="Find"><input type="submit" value="Search">'
    await expect(translate(input, "html")).resolves.toBe(
      input.replace("Find", "查找").replace("Search", "搜索"),
    )
  })

  it("rejects blank responses instead of caching a missing translation", async () => {
    stubGoogle(() => " ")
    await expect(translate("A short sentence.")).rejects.toThrow("Empty Google translation")
  })

  it("splits oversized single lines without cutting a surrogate pair", async () => {
    const input = "a".repeat(4999) + "𠮷" + "b".repeat(67)
    const request = stubGoogle((text) => {
      expect(text.length).toBeLessThanOrEqual(5000)
      return text
    })
    await expect(translate(input)).resolves.toBe(input)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it("propagates cancellation without starting another request", async () => {
    const controller = new AbortController()
    const request = stubGoogle(() => "翻译")
    controller.abort()
    await expect(translate("Canceled", "plain", controller.signal)).rejects.toBe(
      controller.signal.reason,
    )
    expect(request).not.toHaveBeenCalled()
  })
})
