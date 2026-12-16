import type { WebPagePromptContext } from "@/types/content"
import type TranslationCache from "@/utils/db/dexie/tables/translation-cache"
import type { TranslationResult } from "@/utils/gateway/types"
import type { MatchedTerm } from "@/utils/glossary/types"
import type { SerializableProviderRef } from "@/utils/providers/provider-ref"
import { isSameLanguage } from "@read-frog/definitions"
import { isLLMProviderConfig } from "@read-frog/providers"
import { browser } from "#imports"
import { isNoTranslationSentinel } from "@/utils/constants/prompt"
import { detectLanguage } from "@/utils/content/language"
import { cleanText } from "@/utils/content/utils"
import { db } from "@/utils/db/dexie/db"
import { isGatewayModel } from "@/utils/gateway/providers"
import { Sha256Hex } from "@/utils/hash"
import { executeTranslate } from "@/utils/host/translate/execute-translate"
import {
  assertHtmlAttributeMarkerIntegrity,
  hasHtmlAttributeMarkerProtocol,
  isHtmlAttributeMarkerIntegrityError,
} from "@/utils/host/translate/html-attribute-markers"
import {
  auditInlineAtomTokens,
  hasInlineAtomTokens,
} from "@/utils/host/translate/inline-atom-tokens"
import { MIN_LENGTH_FOR_TARGET_LANG_DETECTION } from "@/utils/host/translate/target-language-skip"
import { normalizeForComparison } from "@/utils/host/translate/text-preparation"
import { normalizePromptContextValue } from "@/utils/host/translate/translate-text"
import { validateProviderHostedFeature } from "@/utils/hosted-ai/routing"
import { createLogger } from "@/utils/logging/logger"
import { onMessage } from "@/utils/message"
import { getTranslatePrompt } from "@/utils/prompts/translate"
import { canProviderRefGenerateText } from "@/utils/providers/provider-ref"
import { canWriteText } from "@/utils/read-aloud/language"
import { TranslationCancelledError } from "@/utils/request/cancellation"
import { getOrGenerateTranslationContextSummary } from "./translation-context-summary"
import {
  buildTranslationScopeKey,
  createWebPageTranslationQueues,
  getLocalProviderConfig,
  getQueuedTranslationRouting,
  shouldUseBatchQueue,
} from "./translation-queues"

const log = createLogger("background/page-translation")

// A lowercase word copied between Han characters can also be an intentional
// technical term. Only try it once and keep the partial translation on an echo.
function copiedWordInChinese(
  source: string,
  translation: string,
  target: string,
  glossaryTerms?: readonly MatchedTerm[],
) {
  if (target !== "zh-Hans" && target !== "zh-Hant") return false
  if (/[<\p{Script=Han}]/u.test(source)) return false
  const candidates = translation.match(/(?<=\p{Script=Han}\s)[a-z]{3,}(?=\s\p{Script=Han})/gu)
  if (!candidates) return false
  const words = new Set(source.match(/\b[a-z]{3,}\b/g))
  for (const word of candidates) {
    if (!words.has(word)) continue
    const protectedWord = glossaryTerms?.some((term) =>
      (term.keepOriginal ? term.source : term.target).includes(word),
    )
    if (!protectedWord) return true
  }
  return false
}

async function getValidatedCachedTranslation(
  hash: string,
  sourceText: string,
  validateHtmlAttributeMarkers: boolean,
): Promise<TranslationCache | undefined> {
  const cached = await db.translationCache.get(hash)
  if (!cached) return undefined
  if (!validateHtmlAttributeMarkers) return cached

  try {
    assertHtmlAttributeMarkerIntegrity(sourceText, cached.translation)
    return cached
  } catch (error) {
    if (!isHtmlAttributeMarkerIntegrityError(error)) throw error

    await db.translationCache.delete(hash)
    log.warn("Deleted cached translation with invalid HTML attribute markers", { error })
    return undefined
  }
}

/** Which service answered, for the log; never its config, which holds the key. */
function describeProvider(providerRef: SerializableProviderRef): Record<string, string | null> {
  if (providerRef.kind === "system") {
    return {
      provider: providerRef.providerId,
      model: providerRef.model,
      modelTier: providerRef.modelTier,
      reasoning: providerRef.reasoning,
    }
  }
  const { config } = providerRef
  if (!isLLMProviderConfig(config)) return { provider: config.provider }
  const { model, isCustomModel, customModel } = config.model
  return { provider: config.provider, model: isCustomModel ? customModel : model }
}

/** Register handlers synchronously while queue initialization runs in the background. */
export function setupPageTranslationHandlers(
  rememberTranslation?: (result: TranslationResult, incognito?: boolean) => void,
): void {
  const { queuesPromise, cancelledScopes } = createWebPageTranslationQueues()

  onMessage("enqueueTranslateRequest", async (message) => {
    const routing = getQueuedTranslationRouting(message.data)
    const { requestQueue, batchQueue, executeIndividual } = await queuesPromise
    const {
      data: {
        text,
        langConfig,
        providerRef,
        scheduleAt,
        hash,
        textFormat,
        preserveLineBreaks,
        webTitle,
        webDescription,
        webContent,
        webSummary,
        sessionId,
        forceRetranslation = false,
        glossaryTerms,
        glossaryRevision,
      },
    } = message
    const scope = buildTranslationScopeKey(message.sender, sessionId)
    const privateInput = routing.hostedFeature === "inputTranslation"
    const checkGatewayTranslation =
      providerRef.kind === "system" &&
      isGatewayModel(providerRef.providerId) &&
      (routing.hostedFeature === "pageTranslation" || privateInput)

    // A model can preserve every separator but copy some paragraphs verbatim.
    // Names, protected terms and text already in the target language can legitimately match.
    async function missedPassage(translation: string) {
      // A small model sometimes translates just the subject of a typed sentence.
      // Allow short names and any wording explicitly required by the glossary.
      if (privateInput) {
        const phrases = translation.match(/\p{Script=Han}{4,}/gu) ?? []
        for (const phrase of phrases) {
          if (!text.includes(phrase) || canWriteText(langConfig.targetCode, phrase)) continue
          const protectedPhrase = glossaryTerms?.some((term) =>
            (term.keepOriginal ? term.source : term.target).includes(phrase),
          )
          if (!protectedPhrase) return true
        }
      }
      if (translation.trim() && !isNoTranslationSentinel(translation)) {
        const source = normalizeForComparison(text)
        const answer = normalizeForComparison(translation)
        // A heading can lose a leading article and still be in the source script.
        if (
          answer !== source &&
          (!answer.includes(" ") ||
            !source.endsWith(` ${answer}`) ||
            canWriteText(langConfig.targetCode, answer))
        )
          return false
      }
      if (
        URL.canParse(text) ||
        glossaryTerms?.some((term) => term.keepOriginal && term.source === text)
      )
        return false
      const words = new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)
      if (Array.from(words).filter((word) => word.isWordLike).length < 3) return false
      if (!canWriteText(langConfig.targetCode, text)) return true
      const detected = await detectLanguage(text, {
        minLength: MIN_LENGTH_FOR_TARGET_LANG_DETECTION,
      })
      return detected !== null && !isSameLanguage(detected, langConfig.targetCode)
    }

    async function needsRetry(translation: string) {
      return (
        copiedWordInChinese(text, translation, langConfig.targetCode, glossaryTerms) ||
        missedPassage(translation)
      )
    }

    function remember(translation: string) {
      if (!translation || isNoTranslationSentinel(translation)) return
      rememberTranslation?.(
        { kind: "page", source: text, translation, target: langConfig.targetCode },
        message.sender?.tab?.incognito,
      )
    }

    const validateHtmlAttributeMarkers =
      textFormat === "html" && hasHtmlAttributeMarkerProtocol(text)
    if (validateHtmlAttributeMarkers) {
      assertHtmlAttributeMarkerIntegrity(text, text)
    }

    // Check cache first — unless the user asked for a fresh translation. The
    // existing entry is left untouched unless the fresh request succeeds below.
    const cached =
      hash && !forceRetranslation
        ? await getValidatedCachedTranslation(hash, text, validateHtmlAttributeMarkers)
        : undefined
    if (
      cached &&
      (!checkGatewayTranslation ||
        cached.retriedIndividually ||
        !(await needsRetry(cached.translation)))
    ) {
      // A "no translation needed" answer is cached like any other, so one
      // wrong verdict keeps a paragraph untranslated until the entry expires.
      // Debug only: it comes back on every visit, and the page's own summary
      // already counts these paragraphs and quotes a few.
      if (isNoTranslationSentinel(cached.translation)) {
        log.debug("Served a cached no-translation verdict", { text, cachedAt: cached.createdAt })
      }
      remember(cached.translation)
      return cached.translation
    }

    // The cache lookup above yielded — the session's cancel may have drained
    // the queues while this handler was suspended. Enqueueing now would park
    // an undraininable task on a dead scope, so abort instead (the content
    // side swallows this error).
    if (scope && cancelledScopes.has(scope)) {
      throw new TranslationCancelledError(scope)
    }

    let result: string
    let retriedIndividually = false
    const context: WebPagePromptContext = {
      webTitle: normalizePromptContextValue(webTitle),
      webDescription: normalizePromptContextValue(webDescription),
      webContent: normalizePromptContextValue(webContent),
      webSummary: normalizePromptContextValue(webSummary),
    }

    if (shouldUseBatchQueue(providerRef)) {
      const data = {
        text,
        langConfig,
        ...routing,
        hash,
        scheduleAt,
        context,
        // Kept off `context`, which is part of the batch key — see
        // `mergeBatchGlossaryTerms`.
        glossaryTerms,
        glossaryRevision,
        scope,
      }
      result = cached?.translation ?? (await batchQueue.enqueue(data))
      if (checkGatewayTranslation && (cached || (await needsRetry(result)))) {
        if (scope && cancelledScopes.has(scope)) throw new TranslationCancelledError(scope)
        const retry = await executeIndividual(data)
        retriedIndividually = true
        if (!(await missedPassage(retry))) result = retry
        else if (await missedPassage(result)) return ""
      }
    } else {
      const localProvider = getLocalProviderConfig(providerRef)
      if (!localProvider) {
        throw new Error("Invalid local page translation provider")
      }
      // Create thunk based on type and params
      const thunk = (signal?: AbortSignal) =>
        executeTranslate(text, langConfig, localProvider, getTranslatePrompt, {
          textFormat,
          preserveLineBreaks,
          signal,
        })
      result = await requestQueue.enqueue(thunk, scheduleAt, hash, scope ? [scope] : undefined)
    }

    if (validateHtmlAttributeMarkers) {
      assertHtmlAttributeMarkerIntegrity(text, result)
    }

    // Debug for the same reason as the cached verdict above: routine, once per paragraph.
    if (isNoTranslationSentinel(result)) {
      log.debug("The model found no translation needed", { text, ...describeProvider(providerRef) })
    }

    // A response that dropped, invented or duplicated an inline-atom
    // placeholder is still rendered by the content script (the formulas are
    // appended) but must not be persisted: the next visit deserves a fresh
    // attempt instead of a permanently degraded paragraph. The sentinel is
    // exempt — "no translation needed" carries no placeholders by definition,
    // and auditing it as a total loss would make every already-in-target-language
    // paragraph containing a formula re-hit the provider on every page load.
    const inlineAtomTokensIntact =
      !hasInlineAtomTokens(text) ||
      isNoTranslationSentinel(result) ||
      auditInlineAtomTokens(text, result).ok
    if (result && !inlineAtomTokensIntact) {
      log.warn("Inline atom placeholders were not preserved; result not cached")
    }

    // Cache the translation result if successful
    if (result && hash && inlineAtomTokensIntact) {
      await db.translationCache.put({
        key: hash,
        translation: result,
        createdAt: new Date(),
        ...(retriedIndividually && { retriedIndividually }),
      })
    }

    remember(result)
    return result
  })

  onMessage("getOrGenerateWebPageSummary", async (message) => {
    validateProviderHostedFeature(message.data.providerRef, message.data.hostedFeature)
    const { requestQueue } = await queuesPromise
    const { webTitle, webContent, providerRef } = message.data

    if (!webTitle || !webContent) {
      return null
    }

    // The payload type forces senders to narrow, but the wire is a trust
    // boundary (a pre-update content script can send a translate-only ref).
    // Refuse like the subtitle summary handlers do: a queue task for a
    // provider with no model to prompt can only ever throw, after burning
    // its retries.
    if (!canProviderRefGenerateText(providerRef)) {
      return null
    }

    return await getOrGenerateTranslationContextSummary({
      ...message.data,
      title: webTitle,
      textContent: webContent,
      cacheKeyParts: [webTitle, Sha256Hex(cleanText(webContent))],
      requestQueue,
    })
  })

  onMessage("cancelPageTranslationRequests", async (message) => {
    const scope = buildTranslationScopeKey(message.sender, message.data.sessionId)
    if (!scope) return
    // Remember the scope BEFORE any await so enqueue handlers suspended on
    // the cache lookup refuse to enqueue after this drain.
    cancelledScopes.markScope(scope)
    const { requestQueue, batchQueue } = await queuesPromise
    // Batch queue first so pending batches cannot flush new request-queue
    // tasks between the two drains.
    const cancelledBatch = batchQueue.cancelByScope(scope)
    const cancelledRequests = requestQueue.cancelByScope(scope)
    if (cancelledBatch + cancelledRequests > 0) {
      log.info("Cancelled page-translation requests", {
        count: cancelledBatch + cancelledRequests,
        scope,
      })
    }
  })

  // A closed tab can never send its cancel message — sweep every scope the
  // tab ever registered (#1881).
  browser.tabs.onRemoved.addListener((tabId) => {
    const prefix = `${tabId}:`
    cancelledScopes.markPrefix(prefix)
    void queuesPromise.then(({ requestQueue, batchQueue }) => {
      batchQueue.cancelWhere((scope) => scope.startsWith(prefix))
      requestQueue.cancelWhere((scope) => scope.startsWith(prefix))
    })
  })
}
