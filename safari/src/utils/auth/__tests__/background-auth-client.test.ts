import { AUTH_BASE_PATH } from "@read-frog/definitions"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PRIVATE_API } from "@/env/private"
import { isPrivateGatewayBuild } from "@/env/shared"

const { gatewayFetchMock } = vi.hoisted(() => ({
  gatewayFetchMock: vi.fn<typeof fetch>(async () => Response.json(null)),
}))

vi.mock("@/utils/gateway/transport", () => ({ gatewayFetch: gatewayFetchMock }))

// The client takes its options when it is made, so each test makes it afresh.
async function loadClient(target: string) {
  vi.resetModules()
  vi.stubEnv("BROWSER", target)
  vi.stubEnv("WXT_PRIVATE_GATEWAY", String(isPrivateGatewayBuild(target)))
  const { backgroundAuthClient } = await import("../background-auth-client")
  return backgroundAuthClient
}

describe("backgroundAuthClient", () => {
  const plainFetch = vi.fn<typeof fetch>(async () => Response.json(null))

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal("fetch", plainFetch)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it.each(["chrome", "safari"])(
    "asks for the session with the private account transport in %s",
    async (target) => {
      const client = await loadClient(target)

      await client.getSession()

      expect(gatewayFetchMock).toHaveBeenCalledOnce()
      const [input] = gatewayFetchMock.mock.calls[0]!
      expect(new Request(input).url).toBe(`${PRIVATE_API}${AUTH_BASE_PATH}/get-session`)
      expect(plainFetch).not.toHaveBeenCalled()
    },
  )

  it.each(["edge", "firefox"])("asks for the session with plain fetch in %s", async (target) => {
    const client = await loadClient(target)

    await client.getSession()

    expect(plainFetch).toHaveBeenCalledOnce()
    expect(gatewayFetchMock).not.toHaveBeenCalled()
  })
})
