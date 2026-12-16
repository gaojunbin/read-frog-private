import { PRIVATE_GATEWAY } from "@/env/private"
import { i18n } from "@/utils/i18n"
import { PageLayout } from "../../components/page-layout"
import { AccountPanel } from "./account-panel"
import { UsageCard } from "./usage-card"

export function UsagePage() {
  if (PRIVATE_GATEWAY) {
    return (
      <PageLayout
        title={i18n.t("options.preference.config.gateway.title")}
        description={i18n.t("options.preference.config.gateway.description")}
      >
        <AccountPanel />
      </PageLayout>
    )
  }
  return (
    <PageLayout
      title={i18n.t("options.usage.title")}
      description={i18n.t("options.usage.pageDescription")}
    >
      <UsageCard />
    </PageLayout>
  )
}
