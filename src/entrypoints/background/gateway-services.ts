import type { GatewayService } from "@/utils/gateway/services"
import { PRIVATE_GATEWAY } from "@/env/private"
import { backgroundAuthClient } from "@/utils/auth/background-auth-client"
import { serviceAvailable } from "@/utils/gateway/services"

export async function hasGatewayService(service: GatewayService, signal: AbortSignal) {
  if (!PRIVATE_GATEWAY) return true
  try {
    const { data } = await backgroundAuthClient.getSession({ fetchOptions: { signal } })
    return serviceAvailable(data?.user, service)
  } catch {
    return false
  }
}
