import type { HostedAiModel, ProviderConfig } from "@read-frog/providers"
import type { Config } from "@/types/config/config"
import {
  GOOGLE_TRANSLATE_PROVIDER_ID,
  getBuiltInAiModelId,
  getBuiltInAiProviderId,
  isBuiltInAiProviderId,
} from "@read-frog/providers"

export function isGatewayModel(providerId: string) {
  const id = getBuiltInAiModelId(providerId)
  return id !== null && /^private-(?:standard|advanced)(?:-[a-f0-9]{24})?$/.test(id)
}

function portableEndpoint(value: string) {
  if (!URL.canParse(value)) return ""
  const url = new URL(value)
  if (!["http:", "https:"].includes(url.protocol)) return ""
  if (!url.username && !url.password && !url.search && !url.hash) return value
  url.username = ""
  url.password = ""
  url.search = ""
  url.hash = ""
  return url.href
}

function portableProvider(provider: ProviderConfig) {
  const copy = { ...provider }
  if ("apiKey" in copy) delete copy.apiKey
  if ("headers" in copy) delete copy.headers
  // Provider-specific options accept arbitrary JSON, including authentication data.
  if ("providerOptions" in copy) delete copy.providerOptions
  // Some DeepLX servers use the path itself as the access token.
  if (copy.provider === "deeplx") delete copy.baseURL
  else if ("baseURL" in copy && copy.baseURL) copy.baseURL = portableEndpoint(copy.baseURL)
  if ("url" in copy && copy.url) copy.url = portableEndpoint(copy.url)
  return copy
}

export function portableConfig(config: Config): Config {
  return {
    ...config,
    betaExperience: { ...config.betaExperience, cloudSync: false },
    providersConfig: config.providersConfig.map(portableProvider),
  }
}

function endpoint(provider: ProviderConfig) {
  if ("url" in provider) return provider.url
  if ("baseURL" in provider) return provider.baseURL
  return undefined
}

export function withDeviceCredentials(config: Config, local: Config): Config {
  const providers = new Map(local.providersConfig.map((item) => [item.id, item]))
  const providersConfig = config.providersConfig.map((item) => {
    const source = providers.get(item.id)
    // A different host with the same id must never receive the local key.
    if (
      !source ||
      item.provider !== source.provider ||
      endpoint(portableProvider(source)) !== endpoint(item)
    ) {
      return item
    }
    return {
      ...item,
      ...("apiKey" in source && { apiKey: source.apiKey }),
      ...("headers" in source && { headers: source.headers }),
      ...("providerOptions" in source && { providerOptions: source.providerOptions }),
      ...("baseURL" in source && { baseURL: source.baseURL }),
      ...("url" in source && { url: source.url }),
    }
  })
  return { ...config, providersConfig }
}

function translationFeatures(config: Config) {
  return [
    config.pageTranslation,
    config.selectionToolbar.features.translate,
    config.inputTranslation,
    config.videoSubtitles,
  ]
}

export function guestTranslators(config: Config): Config {
  const copy = structuredClone(config)
  for (const feature of translationFeatures(copy)) {
    if (isBuiltInAiProviderId(feature.providerId)) feature.providerId = GOOGLE_TRANSLATE_PROVIDER_ID
  }
  return copy
}

export function selectGatewayModels(
  config: Config,
  first: boolean,
  hasAdvanced: boolean,
  models: readonly HostedAiModel[] | null,
): Config {
  const selectable = models?.filter(
    (model) => model.available && (model.tier === "normal" || hasAdvanced),
  )
  const standard = selectable?.find((model) => model.tier === "normal")?.id
  const advanced = selectable?.find((model) => model.tier === "advance")?.id
  const ids = new Set(selectable?.map((model) => model.id))
  // Without a current list, preserve existing choices until discovery succeeds.
  if (!first && !standard) return config
  const fallback = getBuiltInAiProviderId(standard ?? "private-standard")
  const copy = structuredClone(config)
  const toolbar = copy.selectionToolbar
  const translations = translationFeatures(copy)
  for (const feature of [
    ...translations,
    copy.chat,
    toolbar.noteSuggestion,
    ...(copy.languageDetection.providerId ? [copy.languageDetection] : []),
    ...Object.values(toolbar.builtInActions),
    ...toolbar.customActions,
  ]) {
    const id = getBuiltInAiModelId(feature.providerId)
    if (!first && (id === null || ids.has(id))) continue
    feature.providerId =
      !first && advanced && id?.startsWith("private-advanced")
        ? getBuiltInAiProviderId(advanced)
        : fallback
  }
  return copy
}

export function restoreAfterLogout(config: Config, previous: Config) {
  const copy = structuredClone(config)
  const old = translationFeatures(previous)
  for (const [index, feature] of translationFeatures(copy).entries()) {
    const original = old[index]?.providerId
    if (
      feature.providerId === GOOGLE_TRANSLATE_PROVIDER_ID &&
      original &&
      isBuiltInAiProviderId(original)
    ) {
      feature.providerId = original
    }
  }
  return copy
}
