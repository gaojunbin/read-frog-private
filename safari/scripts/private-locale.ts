import { parseDocument } from "yaml"

// The private gateway counts requests per UTC day and only its administrator
// assigns plans. Quota prompts share the translation UI with upstream builds.
const privateLabels = {
  "action.saveToNotebaseLimitExceeded": "hostedAi.availability.quotaExhausted",
  "action.upgrade": "options.preference.config.gateway.title",
  "action.updatePayment": "options.preference.config.gateway.title",
  "popup.usage.needsPro": "popup.usage.unavailable",
  "sidePanel.review.backlog": "options.preference.config.gateway.reviewBacklog",
  "sidePanel.review.signedOut.description": "options.notebase.review.description",
  "sidePanel.review.noNotebase.create": "options.notebase.private.create",
  "sidePanel.review.asleep.description": "options.notebase.review.description",
  "sidePanel.review.asleep.wake": "options.notebase.manage.open",
  "options.fileTranslation.pageDescription": "options.fileTranslation.reader.description",
  "options.pdf.description": "options.fileTranslation.reader.description",
  "options.ebooks.description": "options.fileTranslation.reader.description",
  "options.apiProviders.description": "options.preference.config.gateway.providers",
  "options.apiProviders.pageDescription": "options.preference.config.gateway.providers",
  "options.usage.pageDescription": "options.preference.config.gateway.description",
  "hostedAi.availability.proRequired": "options.preference.config.gateway.accessRequired",
  "hostedAi.availability.ultraRequired": "options.preference.config.gateway.accessRequired",
  "hostedAi.builtInAiPrompt.logInDescription": "options.preference.config.gateway.description",
  "hostedAi.builtInAiPrompt.upgradeTitle": "hostedAi.availability.quotaExhausted",
  "hostedAi.builtInAiPrompt.upgradeDescription": "options.preference.config.gateway.dailyReset",
  "hostedAi.builtInAiPrompt.upgradeDescriptionPro": "options.preference.config.gateway.dailyReset",
  "options.videoSubtitles.aiQuota.upgradeRequired":
    "options.preference.config.gateway.accessRequired",
  "options.videoSubtitles.aiQuota.pools.subscription": "options.apiProviders.builtInAiUsage.daily",
  "subtitles.errors.aiSubscriptionRequired": "options.preference.config.gateway.accessRequired",
  "subtitles.errors.aiPaymentRequired": "options.preference.config.gateway.accessRequired",
  "subtitles.errors.aiQuotaExceeded": "hostedAi.availability.quotaExhausted",
  "speak.useReadFrogVoice": "options.tts.voice.gateway.title",
  "speak.readFrogVoiceDailyLimit": "options.tts.voice.gateway.dailyLimit",
  "speak.readFrogVoiceUnavailable": "options.tts.voice.gateway.unavailable",
}

const upstreamOnly = [
  "uninstallSurveyUrl",
  "siteIntro",
  "popup.blog",
  "popup.storeReview",
  "options.gift",
  "options.helpAndCommunity",
  "options.mcp",
  "options.pdf.demoImageAlt",
  "options.ebooks.demoImageAlt",
  "options.ebooks.library",
  "options.notebase.demoImageAlt",
  "options.notebase.save.assistant",
  "options.rateUs",
  "options.simpleMode.tips.siteIntros",
  "options.usage.footer",
  "options.usage.manageSubscription",
  "options.usage.signedInBrowsers.description",
  "options.whatsNew",
  "options.videoSubtitles.aiQuota.pools.launchBonus",
  "options.apiProviders.builtInModel.advanceQuotaWarning",
  "options.apiProviders.builtInAiUsage.weekly",
  "options.apiProviders.builtInAiUsage.oneTime",
  "options.advanced.otherSettings.userExperience.analytics",
  "options.apiProviders.providers.attribution",
  "options.apiProviders.providers.description.ifapi",
  "options.apiProviders.providers.description.jalapenocloud",
  "options.apiProviders.providers.description.tensdaq",
  "options.preference.betaExperience.features.cloudSync",
  "options.preference.config.googleDrive",
  "options.preference.config.reset.dialog.syncNote",
  "options.translation.personalizedPrompts.communityPrompts",
  "options.tts.voice.readFrog",
  "hostedAi.planBadge",
  "hostedAi.builtInAiPrompt.upgradeFirst",
  "hostedAi.builtInAiPrompt.upgradeToPro",
  "hostedAi.builtInAiPrompt.sharedQuotaNote",
]

export function privateLocaleModule(source: string) {
  const locale = parseDocument(source)
  if (locale.errors.length) throw locale.errors[0]
  function message(path: string) {
    const value = locale.getIn(path.split("."))
    if (typeof value !== "string") throw new Error(`Missing private translation: ${path}`)
    return value
  }
  for (const path of upstreamOnly) locale.deleteIn(path.split("."))
  for (const [target, original] of Object.entries(privateLabels)) {
    locale.setIn(target.split("."), message(original))
  }
  locale.setIn(["popup", "more"], { diagnosePage: message("popup.more.diagnosePage") })
  const syncLabels = ["signIn", "lastSync", "never", "syncNow", "syncing"]
  locale.setIn(
    ["options", "preference", "config", "cloudSync"],
    Object.fromEntries(
      syncLabels.map((key) => [key, message(`options.preference.config.cloudSync.${key}`)]),
    ),
  )
  locale.setIn(
    ["subtitles", "errors", "aiQuotaExceededWithReset"],
    `${message("hostedAi.availability.quotaExhausted")} · ${message("options.videoSubtitles.aiQuota.resetsOn")}`,
  )
  const json = JSON.stringify(locale.toJS(), (key, value: unknown) => {
    if (key.startsWith("sponsor")) return undefined
    if (typeof value === "string" && /readfrog\.app|github\.com\/mengxi-ream\//i.test(value))
      return undefined
    return value
  })
  return `export default ${json}`
}
