import type { CHAT_REVISION_KEY } from "@/utils/gateway/types"
import { useEffect, useEffectEvent } from "react"
import { storage } from "#imports"
import { PRIVATE_GATEWAY } from "@/env/private"

type Revision = number | string

/** Safari can suspend an extension tab while the background changes the local data. */
export function useGatewayChange(
  key: "local:accountChange" | typeof CHAT_REVISION_KEY,
  onChange: () => void,
) {
  const notify = useEffectEvent(onChange)
  useEffect(() => {
    if (!PRIVATE_GATEWAY) return undefined
    let seen: Revision | null | undefined
    let read = 0
    const change = (next: Revision | null) => {
      read++
      if (seen === next) return
      seen = next
      notify()
    }
    const check = () => {
      if (document.hidden && seen !== undefined) return
      const pending = ++read
      void storage
        .getItem<Revision>(key)
        .then((next) => {
          if (read !== pending) return
          if (seen === undefined) seen = next
          else change(next)
        })
        .catch(() => {})
    }
    const unwatch = storage.watch<Revision>(key, change)
    check()
    document.addEventListener("visibilitychange", check)
    window.addEventListener("pageshow", check)
    return () => {
      read++
      unwatch()
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("pageshow", check)
    }
  }, [key])
}
