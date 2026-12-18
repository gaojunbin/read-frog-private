import type { GatewayDevice } from "./types"
import { z } from "zod"
import { request } from "./client"
import { seal, unseal } from "./encryption"
import { readDeviceKey } from "./local"
import { GatewayError } from "./types"

const avatarImage = z
  .string()
  .max(96 * 1024)
  .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/)

export async function saveAvatar(device: GatewayDevice, image: string | null) {
  if (!device.session) throw new GatewayError("expired")
  const avatar =
    image === null
      ? null
      : (
          await seal(
            await readDeviceKey(device),
            device.accountId,
            "avatar",
            1,
            avatarImage.parse(image),
          )
        ).payload
  const response = await request(device.origin, "identity/avatar", "POST", {
    token: device.session.token,
    data: { avatar },
  })
  z.object({ success: z.literal(true) }).parse(response)
}

export async function sessionWithAvatar(device: GatewayDevice, response: Response) {
  const session = await response.json()
  if (session?.user?.id !== device.accountId) return Response.json(null)
  const { avatar, ...user } = session.user
  let image: string | null = null
  if (typeof avatar === "string" && avatar.length <= 128 * 1024) {
    // Damaged profile data must not make an otherwise valid session unusable.
    const key = await readDeviceKey(device)
    const value = await unseal(key, device.accountId, "avatar", {
      revision: 1,
      payload: avatar,
    }).catch(() => null)
    image = avatarImage.safeParse(value).data ?? null
  }
  return Response.json({ ...session, user: { ...user, image } })
}
