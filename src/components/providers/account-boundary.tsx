import type { ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Fragment, useEffect, useState } from "react"
import { storage } from "#imports"
import { PRIVATE_GATEWAY } from "@/env/private"

/** Safari can suspend an extension tab while another tab switches accounts. */
export function AccountBoundary({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    if (!PRIVATE_GATEWAY) return undefined
    let seen: number | null | undefined
    let read = 0
    const change = (next: number | null) => {
      read++
      if (seen === next) return
      seen = next
      client.clear()
      setGeneration((current) => current + 1)
    }
    const check = () => {
      if (document.hidden && seen !== undefined) return
      const pending = ++read
      void storage
        .getItem<number>("local:accountChange")
        .then((next) => {
          if (read !== pending) return
          if (seen === undefined) seen = next
          else change(next)
        })
        .catch(() => {})
    }
    const unwatch = storage.watch<number>("local:accountChange", change)
    check()
    document.addEventListener("visibilitychange", check)
    window.addEventListener("pageshow", check)
    return () => {
      read++
      unwatch()
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("pageshow", check)
    }
  }, [client])
  return <Fragment key={generation}>{children}</Fragment>
}
