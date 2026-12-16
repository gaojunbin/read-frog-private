import type { GatewayAction, GatewayIssue, GatewayStatus } from "@/utils/gateway/types"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { PlanBadge } from "@/components/badges/plan-badge"
import { useHostedAiStatus } from "@/components/llm-providers/use-hosted-ai-status"
import { Button } from "@/components/ui/base-ui/button"
import { Card, CardContent } from "@/components/ui/base-ui/card"
import { Input } from "@/components/ui/base-ui/input"
import { AiSubtitlesUsage } from "@/components/usage/ai-subtitles-usage"
import { BuiltInAiUsage } from "@/components/usage/built-in-ai-usage"
import { useUserAccountMenu } from "@/components/user-account-menu/shared"
import { PRESET_GATEWAY } from "@/env/private"
import { serviceAvailable } from "@/utils/gateway/services"
import { i18n } from "@/utils/i18n"
import { onMessage, sendMessage } from "@/utils/message"
import { SignedInBrowsersButton } from "./signed-in-browsers"

const PREFIX = "options.preference.config.gateway"
const CLOUD = "options.preference.config.cloudSync"

function History({
  device,
  clear,
  busy,
  onOpenChange,
}: {
  device: GatewayStatus
  clear: () => void
  busy: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <details className="w-full text-sm" onToggle={(e) => onOpenChange(e.currentTarget.open)}>
      <summary className="cursor-pointer text-muted-foreground">
        {i18n.t(`${PREFIX}.history`, [device.historyCount])}
      </summary>
      {device.history.length > 0 && (
        <>
          <ol className="mt-2 max-h-72 divide-y overflow-y-auto rounded-lg border px-3">
            {device.history.map((row) => (
              <li key={row.id} className="space-y-1 py-2 wrap-anywhere">
                <time className="text-xs text-muted-foreground">
                  {new Date(row.createdAt).toLocaleString()} · {row.target}
                </time>
                <p dir="auto" className="whitespace-pre-wrap text-muted-foreground">
                  {row.source}
                </p>
                <p dir="auto" className="whitespace-pre-wrap">
                  {row.translation}
                </p>
              </li>
            ))}
          </ol>
          <Button
            className="mt-2"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              if (window.confirm(i18n.t(`${PREFIX}.clearConfirm`))) clear()
            }}
          >
            {i18n.t(`${PREFIX}.clear`)}
          </Button>
        </>
      )}
    </details>
  )
}

export function AccountPanel() {
  const queryClient = useQueryClient()
  const { plan, user } = useUserAccountMenu()
  const { status } = useHostedAiStatus({ enabled: !!user })
  const [includeHistory, setIncludeHistory] = useState(false)
  const {
    data: device,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["gatewayStatus", includeHistory],
    queryFn: () => sendMessage("gatewayStatus", { includeHistory }),
    placeholderData: keepPreviousData,
    gcTime: 0,
    networkMode: "always",
    meta: { suppressToast: true },
  })
  const [issue, setIssue] = useState<GatewayIssue | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(
    () =>
      onMessage("gatewayChanged", () => {
        if (!busy) void refetch()
      }),
    [busy, refetch],
  )

  async function run(action: GatewayAction) {
    if (busy) return
    setBusy(true)
    setIssue(null)
    try {
      const result = await sendMessage("gatewayAction", action)
      if (result === "switch" && "password" in action) {
        if (window.confirm(i18n.t(`${PREFIX}.errors.switch`))) {
          setIssue(await sendMessage("gatewayAction", { ...action, replace: true }))
        }
      } else if (!device?.signedIn || action.type === "logout") {
        setIssue(result)
      }
    } catch {
      setIssue("failed")
    } finally {
      if (action.type === "logout") setIncludeHistory(false)
      await refetch()
      if (action.type !== "clearHistory") void queryClient.invalidateQueries()
      setBusy(false)
    }
  }

  const error = issue ?? device?.issue ?? (isError ? "failed" : null)
  return (
    <Card id="gateway-account">
      <CardContent>
        <div className="flex w-full max-w-2xl flex-col gap-3 text-sm">
          {device?.signedIn ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 wrap-anywhere">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    {device.email}
                    {user?.email === device.email && plan && <PlanBadge plan={plan} />}
                  </div>
                  <p className="text-muted-foreground">{device.origin}</p>
                  <p className="text-xs text-muted-foreground" role="status">
                    {busy
                      ? i18n.t(`${CLOUD}.syncing`)
                      : device.syncedAt
                        ? i18n.t(`${CLOUD}.lastSync`, [new Date(device.syncedAt).toLocaleString()])
                        : i18n.t(`${CLOUD}.never`)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {user && <SignedInBrowsersButton />}
                  <Button disabled={busy} onClick={() => void run({ type: "sync", refresh: true })}>
                    {i18n.t(`${CLOUD}.syncNow`)}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run({ type: "logout" })}
                  >
                    {i18n.t(`${PREFIX}.logout`)}
                  </Button>
                </div>
              </div>
              {user?.email === device.email && status && (
                <div className="space-y-2 border-y py-3">
                  {status.models.length ? (
                    status.models.map((model) => (
                      <p className="flex flex-wrap gap-2" key={model.id}>
                        <span className="text-muted-foreground">{model.vendor}</span>
                        <span className="font-medium">{model.name}</span>
                      </p>
                    ))
                  ) : (
                    <p>{i18n.t(`${PREFIX}.noModel`)}</p>
                  )}
                  {plan === "free" && <p>{i18n.t(`${PREFIX}.noAccess`)}</p>}
                  {status.creditPools.length > 0 && <BuiltInAiUsage />}
                  {serviceAvailable(user, "transcript") && (
                    <AiSubtitlesUsage showDescription={false} />
                  )}
                </div>
              )}
              <History
                device={device}
                clear={() => void run({ type: "clearHistory" })}
                busy={busy}
                onOpenChange={setIncludeHistory}
              />
            </>
          ) : (
            device && (
              <form
                className="grid gap-3 max-md:[&_input]:h-10 max-md:[&_input]:text-base"
                onSubmit={(event) => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  const button = event.nativeEvent.submitter
                  const origin = data.get("origin")
                  const email = data.get("email")
                  const password = data.get("password")
                  if (
                    typeof origin !== "string" ||
                    typeof email !== "string" ||
                    typeof password !== "string"
                  )
                    return
                  void run({
                    type: button?.getAttribute("value") === "register" ? "register" : "login",
                    origin,
                    email,
                    password,
                  })
                }}
              >
                <label className="grid gap-1.5">
                  {i18n.t(`${PREFIX}.address`)}
                  <Input
                    name="origin"
                    defaultValue={device.origin ?? PRESET_GATEWAY}
                    inputMode="url"
                    placeholder="https://frog.example.com"
                    autoCapitalize="none"
                    spellCheck={false}
                    autoComplete="url"
                    required
                  />
                </label>
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="grid gap-1.5">
                    {i18n.t(`${PREFIX}.email`)}
                    <Input
                      name="email"
                      defaultValue={device.email}
                      type="email"
                      autoCapitalize="none"
                      autoComplete="username"
                      maxLength={254}
                      required
                    />
                  </label>
                  <label className="grid gap-1.5">
                    {i18n.t(`${PREFIX}.password`)}
                    <Input
                      name="password"
                      type="password"
                      minLength={10}
                      maxLength={256}
                      autoComplete="current-password"
                      required
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" value="login" disabled={busy}>
                    {i18n.t(`${CLOUD}.signIn`)}
                  </Button>
                  <Button type="submit" value="register" disabled={busy} variant="outline">
                    {i18n.t(`${PREFIX}.register`)}
                  </Button>
                  {busy && <span role="status">{i18n.t(`${CLOUD}.syncing`)}</span>}
                </div>
              </form>
            )
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {i18n.t(`${PREFIX}.errors.${error}`)}
            </p>
          )}
          {device?.signedIn && error === "conflict" && (
            <div className="flex flex-wrap gap-2">
              {(["local", "remote"] as const).map((prefer) => (
                <Button
                  key={prefer}
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run({ type: "sync", prefer })}
                >
                  {i18n.t(`${PREFIX}.${prefer}`)}
                </Button>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
