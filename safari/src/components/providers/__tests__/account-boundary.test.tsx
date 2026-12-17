// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import { fakeBrowser } from "wxt/testing/fake-browser"
import { storage } from "#imports"
import {
  useConversationSnapshot,
  useCurrentConversation,
} from "@/entrypoints/sidepanel/chat/use-conversation"
import { forgetWindowConversations, sidePanelChatKey } from "@/utils/chat/current-conversation"
import { sendMessage } from "@/utils/message"
import { AccountBoundary } from "../account-boundary"

vi.mock("@/env/private", () => ({ PRIVATE_GATEWAY: true }))
vi.mock("@/utils/message", () => ({ sendMessage: vi.fn<typeof sendMessage>() }))

beforeEach(() => fakeBrowser.reset())

function Conversation() {
  const { chatId } = useCurrentConversation(4)
  const snapshot = useConversationSnapshot(chatId)
  return (
    <output>{snapshot === undefined ? "Loading" : (snapshot?.messages[0]?.id ?? "Empty")}</output>
  )
}

it.each(["loaded", "pending"])(
  "discards a %s Chat snapshot when switching accounts",
  async (state) => {
    const load = vi.mocked(sendMessage)
    const previous = { id: "old", messages: [{ id: "private", role: "user" as const, parts: [] }] }
    const old = Promise.withResolvers<typeof previous>()
    load.mockReset().mockResolvedValue(null).mockReturnValueOnce(old.promise)
    await storage.setItem(sidePanelChatKey(4), previous.id)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AccountBoundary>
          <Conversation />
        </AccountBoundary>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(load).toHaveBeenCalledWith("chatLoad", { chatId: "old" }))
    if (state === "loaded") old.resolve(previous)
    expect(await screen.findByText(state === "loaded" ? "private" : "Loading")).toBeInTheDocument()
    await act(async () => {
      await forgetWindowConversations()
      await storage.setItem("local:accountChange", 2)
    })
    expect(await screen.findByText("Empty")).toBeInTheDocument()
    expect(await storage.getItem(sidePanelChatKey(4))).not.toBe("old")
    await act(async () => old.resolve(previous))
    expect(screen.queryByText("private")).not.toBeInTheDocument()
    expect(screen.getByText("Empty")).toBeInTheDocument()
  },
)

it("drops an open page's draft and cached account data only when the account changes", async () => {
  const client = new QueryClient()
  await storage.setItem("local:accountChange", 1)
  client.setQueryData(["gatewayStatus"], { historyCount: 83 })
  render(
    <QueryClientProvider client={client}>
      <AccountBoundary>
        <input aria-label="Chat draft" />
      </AccountBoundary>
    </QueryClientProvider>,
  )
  const draft = screen.getByLabelText("Chat draft")
  fireEvent.change(draft, { target: { value: "Private message" } })
  await act(async () => {
    await storage.setItem("local:accountChange", 1)
    document.dispatchEvent(new Event("visibilitychange"))
  })
  expect(screen.getByLabelText("Chat draft")).toBe(draft)
  expect(draft).toHaveValue("Private message")
  expect(client.getQueryData(["gatewayStatus"])).toBeDefined()
  await act(async () => storage.setItem("local:accountChange", 2))
  await waitFor(() => expect(screen.getByLabelText("Chat draft")).toHaveValue(""))
  expect(client.getQueryData(["gatewayStatus"])).toBeUndefined()
})

it("checks the current account when a suspended Safari tab resumes", async () => {
  const watch = vi.spyOn(storage, "watch").mockReturnValue(() => {})
  try {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AccountBoundary>
          <input aria-label="Chat draft" />
        </AccountBoundary>
      </QueryClientProvider>,
    )
    await act(async () => {})
    fireEvent.change(screen.getByLabelText("Chat draft"), { target: { value: "Private message" } })
    await storage.setItem("local:accountChange", 5)
    fireEvent(window, new Event("pageshow"))
    await waitFor(() => expect(screen.getByLabelText("Chat draft")).toHaveValue(""))
  } finally {
    watch.mockRestore()
  }
})
