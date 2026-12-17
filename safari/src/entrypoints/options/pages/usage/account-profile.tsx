import type { GatewayAction, GatewayIssue } from "@/utils/gateway/types"
import { IconKey } from "@tabler/icons-react"
import { useRef, useState } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/base-ui/avatar"
import { Button } from "@/components/ui/base-ui/button"
import { Input } from "@/components/ui/base-ui/input"
import { i18n } from "@/utils/i18n"

const PREFIX = "options.preference.config.gateway"

interface ProfileProps {
  origin: string
  user: { id: string; email: string; hasPassword: boolean; image?: string | null }
  busy: boolean
  run: (action: GatewayAction) => Promise<GatewayIssue | null | undefined>
}

async function cropAvatar(file: File) {
  if (file.size > 5 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
    throw new Error("invalidAvatar")
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 192
    const context = canvas.getContext("2d")
    if (!context) throw new Error("invalidAvatar")
    context.fillStyle = "#fff"
    context.fillRect(0, 0, canvas.width, canvas.height)
    const size = Math.min(bitmap.width, bitmap.height)
    context.drawImage(
      bitmap,
      (bitmap.width - size) / 2,
      (bitmap.height - size) / 2,
      size,
      size,
      0,
      0,
      canvas.width,
      canvas.height,
    )
    return canvas.toDataURL("image/jpeg", 0.88)
  } finally {
    bitmap.close()
  }
}

export function AccountProfile({ origin, user, busy, run }: ProfileProps) {
  const picker = useRef<HTMLInputElement>(null)
  const [preparing, setPreparing] = useState(false)
  const disabled = busy || preparing
  const [editing, setEditing] = useState(false)
  const [message, setMessage] = useState<
    "passwordMismatch" | "passwordChanged" | "invalidAvatar" | null
  >(null)
  const [error, setError] = useState<GatewayIssue | null>(null)

  function toggle(open: boolean) {
    setEditing(open)
    setMessage(null)
    setError(null)
  }

  async function updateAvatar(file: File | null) {
    setPreparing(true)
    setError(null)
    setMessage(null)
    try {
      const image = file && (await cropAvatar(file))
      const issue = await run({ type: "avatar", origin, accountId: user.id, image })
      if (issue) setError(issue)
    } catch {
      setMessage("invalidAvatar")
    } finally {
      setPreparing(false)
    }
  }

  async function save(data: FormData) {
    const password = data.get("password")
    const newPassword = data.get("newPassword")
    if (
      typeof password !== "string" ||
      typeof newPassword !== "string" ||
      !password ||
      !newPassword
    )
      return
    setError(null)
    if (newPassword !== data.get("confirmPassword")) {
      setMessage("passwordMismatch")
      return
    }
    setMessage(null)
    const issue = await run({
      type: "changePassword",
      origin,
      accountId: user.id,
      password,
      newPassword,
    })
    if (issue) setError(issue)
    if (issue === null) {
      setEditing(false)
      setMessage("passwordChanged")
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Avatar size="lg">
          <AvatarImage src={user.image || ""} alt={user.email} />
          <AvatarFallback>{user.email.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
        <input
          type="file"
          ref={picker}
          hidden
          accept="image/jpeg,image/png,image/webp"
          aria-label={i18n.t(`${PREFIX}.changeAvatar`)}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ""
            if (file) void updateAvatar(file)
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => picker.current?.click()}
        >
          {i18n.t(`${PREFIX}.changeAvatar`)}
        </Button>
        {user.image && (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => void updateAvatar(null)}
          >
            {i18n.t(`${PREFIX}.removeAvatar`)}
          </Button>
        )}
        {user.hasPassword && !editing && (
          <Button
            type="button"
            className="w-fit"
            variant="outline"
            disabled={disabled}
            onClick={() => toggle(true)}
          >
            <IconKey aria-hidden />
            {i18n.t(`${PREFIX}.changePassword`)}
          </Button>
        )}
      </div>
      {editing && (
        <form
          className="grid gap-3 rounded-lg border p-3 max-md:[&_input]:h-10 max-md:[&_input]:text-base"
          onSubmit={(event) => {
            event.preventDefault()
            void save(new FormData(event.currentTarget))
          }}
        >
          <input type="hidden" name="username" autoComplete="username" value={user.email} />
          {(["currentPassword", "newPassword", "confirmPassword"] as const).map((name) => (
            <label className="grid gap-1.5" key={name}>
              {i18n.t(`${PREFIX}.${name}`)}
              <Input
                type="password"
                name={name === "currentPassword" ? "password" : name}
                autoComplete={name === "currentPassword" ? "current-password" : "new-password"}
                readOnly={busy}
                required
              />
            </label>
          ))}
          <p className="text-muted-foreground">{i18n.t(`${PREFIX}.passwordNote`)}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={disabled}>
              {i18n.t(`${PREFIX}.changePassword`)}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => toggle(false)}>
              {i18n.t("errorRecovery.resetDialog.cancel")}
            </Button>
          </div>
        </form>
      )}
      {message === "passwordChanged" && <p role="status">{i18n.t(`${PREFIX}.passwordChanged`)}</p>}
      {(message === "passwordMismatch" || message === "invalidAvatar") && (
        <p role="alert" className="text-destructive">
          {i18n.t(`${PREFIX}.${message}`)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {i18n.t(`${PREFIX}.errors.${error}`)}
        </p>
      )}
    </>
  )
}
