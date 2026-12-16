import { PRIVATE_GATEWAY } from "@/env/private"

export type GatewayService = "speech" | "search" | "transcript"

export function serviceAvailable(user: unknown, service: GatewayService): boolean {
  if (!PRIVATE_GATEWAY) return true
  return (
    !!user &&
    typeof user === "object" &&
    "services" in user &&
    Array.isArray(user.services) &&
    user.services.includes(service)
  )
}
