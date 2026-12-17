import type { ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Fragment, useState } from "react"
import { useGatewayChange } from "@/hooks/use-gateway-change"

export function AccountBoundary({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [generation, setGeneration] = useState(0)
  useGatewayChange("local:accountChange", () => {
    client.clear()
    setGeneration((current) => current + 1)
  })
  return <Fragment key={generation}>{children}</Fragment>
}
