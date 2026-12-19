import { ORPC_PREFIX } from "@read-frog/definitions"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PRIVATE_API } from "@/env/private"
import { isPrivateGatewayBuild } from "@/env/shared"

async function loadClient(target: string) {
  vi.resetModules()
  vi.stubEnv("BROWSER", target)
  vi.stubEnv("WXT_PRIVATE_GATEWAY", String(isPrivateGatewayBuild(target)))
  const { backgroundOrpcClient } = await import("../background-client")
  return backgroundOrpcClient
}

const { gatewayFetchMock } = vi.hoisted(() => ({
  gatewayFetchMock: vi.fn<typeof fetch>(),
}))

vi.mock("@/utils/gateway/transport", () => ({ gatewayFetch: gatewayFetchMock }))

function allowed() {
  return Response.json({ json: { allowed: true }, meta: [] })
}

describe("backgroundOrpcClient", () => {
  const plainFetch = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.clearAllMocks()
    plainFetch.mockImplementation(async () => allowed())
    gatewayFetchMock.mockImplementation(async () => allowed())
    vi.stubGlobal("fetch", plainFetch)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it.each(["chrome", "safari"])(
    "calls the API with the private account transport in %s",
    async (target) => {
      const backgroundOrpcClient = await loadClient(target)

      await expect(
        backgroundOrpcClient.featureAccess.status({ featureKey: "difficult_words" }),
      ).resolves.toEqual({ allowed: true })

      expect(gatewayFetchMock).toHaveBeenCalledOnce()
      const [request] = gatewayFetchMock.mock.calls[0]!
      expect((request as Request).url).toBe(`${PRIVATE_API}${ORPC_PREFIX}/featureAccess/status`)
      expect(plainFetch).not.toHaveBeenCalled()
    },
  )

  it.each(["edge", "firefox"])("calls the API with plain fetch in %s", async (target) => {
    const backgroundOrpcClient = await loadClient(target)

    await backgroundOrpcClient.featureAccess.status({ featureKey: "difficult_words" })

    expect(plainFetch).toHaveBeenCalledOnce()
    expect(gatewayFetchMock).not.toHaveBeenCalled()
  })
})
