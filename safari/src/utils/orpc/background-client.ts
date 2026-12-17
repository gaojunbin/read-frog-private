import type { ExtensionORPCClient, ExtensionORPCClientContext } from "./client-context"
import { createORPCClient } from "@orpc/client"
import { RPCLink } from "@orpc/client/fetch"
import { ORPC_PREFIX } from "@read-frog/definitions"
import { env } from "@/env"
import { PRIVATE_GATEWAY } from "@/env/private"
import { gatewayFetch } from "../gateway/transport"
import { buildExtensionORPCHeaders } from "./client-context"

const link = new RPCLink<ExtensionORPCClientContext>({
  url: `${env.WXT_API_URL}${ORPC_PREFIX}`,
  headers: ({ context }) => buildExtensionORPCHeaders(context),
  fetch: (request, init) => {
    if (PRIVATE_GATEWAY) return gatewayFetch(request, init)
    return fetch(request, {
      ...init,
      credentials: "include",
    })
  },
})

export const backgroundOrpcClient: ExtensionORPCClient = createORPCClient(link)
