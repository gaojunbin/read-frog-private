import type { GatewayAction, GatewayIssue, GatewayStatus } from "@/utils/gateway/types"
import { IconBrandGoogle } from "@tabler/icons-react"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"
import { PlanBadge } from "@/components/badges/plan-badge"
import { useHostedAiStatus } from "@/components/llm-providers/use-hosted-ai-status"
import { Button } from "@/components/ui/base-ui/button"
import { Card, CardContent } from "@/components/ui/base-ui/card"
import { Input } from "@/components/ui/base-ui/input"
import { AiSubtitlesUsage } from "@/components/usage/ai-subtitles-usage"
import { BuiltInAiUsage } from "@/components/usage/built-in-ai-usage"
import { useUserAccountMenu } from "@/components/user-account-menu/shared"
import { PRESET_GATEWAY } from "@/env/private"
import { authClient } from "@/utils/auth/auth-client"
import { authorizeGoogle } from "@/utils/gateway/google"
import { serviceAvailable } from "@/utils/gateway/services"
import { GatewayError } from "@/utils/gateway/types"
import { i18n } from "@/utils/i18n"
import { onMessage, sendMessage } from "@/utils/message"
import { AccountProfile } from "./account-profile"
import { SignedInBrowsersButton } from "./signed-in-browsers"

const PREFIX = "options.preference.config.gateway"
const CLOUD = "options.preference.config.cloudSync"
const googleProfile = z.object({ google: z.object({ email: z.string().nullable() }) })
const accountProfile = z.object({
  id: z.string(),
  email: z.string(),
  hasPassword: z.boolean(),
  image: z.string().nullish(),
})
type PendingLink = Omit<Extract<GatewayAction, { type: "linkGoogle" }>, "password"> & {
  email: string
}

function ConfirmGoogleLink({
  link,
  confirm,
  cancel,
}: {
  link: PendingLink
  confirm: (password: string) => void
  cancel: () => void
}) {
  return (
    <form
      className="grid gap-2 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        const password = new FormData(event.currentTarget).get("password")
        if (typeof password === "string" && password) confirm(password)
      }}
    >
      <p className="wrap-anywhere">{i18n.t(`${PREFIX}.googleConfirm`, [link.email])}</p>
      <label className="grid gap-1.5">
        {i18n.t(`${PREFIX}.password`)}
        <Input
          name="password"
          type="password"
          autoComplete="current-password"
          className="max-md:h-10 max-md:text-base"
          required
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit">{i18n.t(`${PREFIX}.googleLink`)}</Button>
        <Button type="button" variant="outline" onClick={cancel}>
          {i18n.t("errorRecovery.resetDialog.cancel")}
        </Button>
      </div>
    </form>
  )
}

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
  const [working, setWorking] = useState(false)
  const [authorization, setAuthorization] = useState<AbortController | null>(null)
  const [pendingLink, setPendingLink] = useState<PendingLink | null>(null)
  const address = useRef<HTMLInputElement>(null)
  const busy = working || !!authorization
  const google =
    user && user.email === device?.email ? googleProfile.safeParse(user).data?.google : undefined
  const profile =
    user && user.email === device?.email ? accountProfile.safeParse(user).data : undefined
  useEffect(() => () => authorization?.abort(), [authorization])
  useEffect(
    () =>
      onMessage("gatewayChanged", () => {
        if (!busy) void refetch()
      }),
    [busy, refetch],
  )

  async function run(action: GatewayAction): Promise<GatewayIssue | null | undefined> {
    if (busy) return undefined
    setWorking(true)
    setIssue(null)
    try {
      const result = await sendMessage("gatewayAction", action)
      if (action.type === "changePassword" || action.type === "avatar") return result
      if (result === "switch" && "email" in action) {
        if (window.confirm(i18n.t(`${PREFIX}.errors.switch`))) {
          setIssue(await sendMessage("gatewayAction", { ...action, replace: true }))
        }
      } else if (action.type === "linkGoogle") {
        setIssue(result)
        if (!result) authClient.$store.notify("$sessionSignal")
      } else if (!device?.signedIn || action.type === "logout") {
        setIssue(result)
      }
    } catch {
      if (action.type === "changePassword" || action.type === "avatar") return "failed"
      setIssue("failed")
    } finally {
      if (action.type === "logout") {
        setPendingLink(null)
        setIncludeHistory(false)
      }
      await refetch()
      if (action.type !== "clearHistory") void queryClient.invalidateQueries()
      setWorking(false)
    }
    return undefined
  }

  async function startGoogle(origin: string, mode: "link" | "login") {
    if (busy) return
    const controller = new AbortController()
    setAuthorization(controller)
    setIssue(null)
    try {
      const verified = await authorizeGoogle(origin, mode, controller.signal)
      if (!verified || controller.signal.aborted) return
      if (verified.type === "google") await run(verified)
      else if (user) setPendingLink({ ...verified, accountId: user.id })
    } catch (error) {
      if (!controller.signal.aborted)
        setIssue(error instanceof GatewayError ? error.issue : "googleFailed")
    } finally {
      setAuthorization(null)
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
                    {working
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
              {profile && device.origin && (
                <AccountProfile
                  key={device.origin + profile.id}
                  origin={device.origin}
                  user={profile}
                  busy={busy}
                  run={run}
                />
              )}
              {user &&
                google &&
                device.origin &&
                (google.email ? (
                  <p className="wrap-anywhere text-muted-foreground" role="status">
                    {i18n.t(`${PREFIX}.googleLinked`, [google.email])}
                  </p>
                ) : pendingLink?.accountId === user.id && pendingLink.origin === device.origin ? (
                  <ConfirmGoogleLink
                    link={pendingLink}
                    cancel={() => setPendingLink(null)}
                    confirm={(password) => {
                      if (busy) return
                      setPendingLink(null)
                      void run({
                        type: "linkGoogle",
                        accountId: pendingLink.accountId,
                        origin: pendingLink.origin,
                        grant: pendingLink.grant,
                        password,
                      })
                    }}
                  />
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-fit"
                    disabled={busy}
                    onClick={() => void startGoogle(device.origin ?? "", "link")}
                  >
                    <IconBrandGoogle aria-hidden />
                    {i18n.t(`${PREFIX}.googleLink`)}
                  </Button>
                ))}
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
                    ref={address}
                    readOnly={busy}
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
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void startGoogle(address.current?.value ?? "", "login")}
                  >
                    <IconBrandGoogle aria-hidden />
                    {i18n.t(`${PREFIX}.googleLogin`)}
                  </Button>
                  {working && <span role="status">{i18n.t(`${CLOUD}.syncing`)}</span>}
                </div>
              </form>
            )
          )}
          {authorization && !working && (
            <div className="flex flex-wrap items-center gap-2">
              <span role="status">{i18n.t(`${PREFIX}.googleWaiting`)}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => authorization.abort()}
              >
                {i18n.t("errorRecovery.resetDialog.cancel")}
              </Button>
            </div>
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
