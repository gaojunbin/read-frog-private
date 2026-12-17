import type { authorizeGoogle } from "@/utils/gateway/google"
// @vitest-environment jsdom
import type { GatewayAction, GatewayIssue } from "@/utils/gateway/types"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AccountPanel } from "../account-panel"

const state = vi.hoisted(() => ({
  origin: "https://frog.example.com",
  email: "reader@example.com",
  id: crypto.randomUUID(),
  signedIn: false,
  hasPassword: true,
  linked: false,
  action: vi.fn<(action: GatewayAction) => Promise<GatewayIssue | null>>(),
  authorize: vi.fn<typeof authorizeGoogle>(),
  notify: vi.fn<(signal: string) => void>(),
}))

vi.mock("@/utils/message", () => ({
  onMessage: () => () => {},
  sendMessage: async (type: string, data: GatewayAction) => {
    if (type === "gatewayAction") return state.action(data)
    return {
      signedIn: state.signedIn,
      origin: state.origin,
      email: state.email,
      history: [],
      historyCount: 0,
    }
  },
}))
vi.mock("@/utils/gateway/google", () => ({ authorizeGoogle: state.authorize }))
vi.mock("@/utils/auth/auth-client", () => ({ authClient: { $store: { notify: state.notify } } }))
vi.mock("@/components/user-account-menu/shared", () => ({
  useUserAccountMenu: () => ({
    user: state.signedIn
      ? {
          id: state.id,
          email: state.email,
          hasPassword: state.hasPassword,
          google: { email: state.linked ? state.email : null },
        }
      : null,
  }),
}))
vi.mock("@/components/llm-providers/use-hosted-ai-status", () => ({
  useHostedAiStatus: () => ({}),
}))
vi.mock("@/components/usage/ai-subtitles-usage", () => ({ AiSubtitlesUsage: () => null }))
vi.mock("@/components/usage/built-in-ai-usage", () => ({ BuiltInAiUsage: () => null }))
vi.mock("../signed-in-browsers", () => ({ SignedInBrowsersButton: () => null }))

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountPanel />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  state.signedIn = false
  state.hasPassword = true
  state.linked = false
  state.action.mockResolvedValue(null)
})

afterEach(() => {
  vi.restoreAllMocks()
})

it("rejects unsupported profile images before upload", async () => {
  state.signedIn = true
  show()
  const input = await screen.findByLabelText(/changeAvatar$/)
  const file = new File(["text"], "avatar.svg", { type: "image/svg+xml" })
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByText(/invalidAvatar$/)
  expect(state.action).not.toHaveBeenCalled()
})

it("only offers password changes to accounts with a password", async () => {
  state.signedIn = true
  state.hasPassword = false
  state.linked = true
  show()
  await screen.findByText(state.email)
  expect(screen.queryByRole("button", { name: /changePassword$/ })).not.toBeInTheDocument()
})

it("confirms the new password locally and only dismisses the form on success", async () => {
  state.signedIn = true
  show()
  const submit = () => fireEvent.click(screen.getByRole("button", { name: /changePassword$/ }))
  await screen.findByRole("button", { name: /changePassword$/ })
  submit()
  const fill = (name: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } })
  fill(/currentPassword$/, "old")
  fill(/newPassword$/, " ")
  fill(/confirmPassword$/, "x")
  submit()
  expect(screen.getByRole("alert")).toHaveTextContent("passwordMismatch")
  expect(state.action).not.toHaveBeenCalled()
  fill(/confirmPassword$/, " ")
  state.action.mockResolvedValueOnce("currentPassword")
  submit()
  await screen.findByText(/errors.currentPassword$/)
  fill(/currentPassword$/, "right")
  submit()
  await screen.findByText(/passwordChanged$/)
  expect(state.action).toHaveBeenLastCalledWith({
    type: "changePassword",
    origin: state.origin,
    accountId: state.id,
    password: "right",
    newPassword: " ",
  })
  expect(screen.queryByLabelText(/currentPassword$/)).not.toBeInTheDocument()
})

it("requires a password for email registration without character limits", async () => {
  show()
  const password = await screen.findByLabelText(/gateway.password$/)
  expect(password).toBeRequired()
  expect(password).not.toHaveAttribute("minlength")
  expect(password).not.toHaveAttribute("maxlength")
  fireEvent.change(password, { target: { value: "x" } })
  fireEvent.click(screen.getByRole("button", { name: /gateway.register$/ }))
  await waitFor(() =>
    expect(state.action).toHaveBeenCalledWith({
      type: "register",
      email: state.email,
      origin: state.origin,
      password: "x",
    }),
  )
})

it("signs in without a password and asks before switching to a different Google account", async () => {
  const action = {
    type: "google" as const,
    email: "other@example.com",
    origin: state.origin,
    grant: crypto.randomUUID(),
    accountId: null,
  }
  state.authorize.mockResolvedValue(action)
  state.action.mockResolvedValueOnce("switch")
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true)
  show()
  fireEvent.click(await screen.findByRole("button", { name: /gateway.googleLogin$/ }))
  await waitFor(() => expect(state.action).toHaveBeenCalledTimes(2))
  expect(state.authorize).toHaveBeenCalledWith(state.origin, "login", expect.any(AbortSignal))
  expect(confirm).toHaveBeenCalledOnce()
  expect(state.action).toHaveBeenLastCalledWith({ ...action, replace: true })
})

it("confirms the selected Google identity with the original password before linking", async () => {
  state.signedIn = true
  const grant = crypto.randomUUID()
  state.authorize.mockResolvedValue({
    type: "linkGoogle",
    origin: state.origin,
    grant,
    email: state.email,
  })
  show()
  fireEvent.click(await screen.findByRole("button", { name: /gateway.googleLink$/ }))
  const password = await screen.findByLabelText(/gateway.password$/)
  expect(state.action).not.toHaveBeenCalled()
  fireEvent.change(password, { target: { value: "x" } })
  fireEvent.click(screen.getByRole("button", { name: /gateway.googleLink$/ }))
  await waitFor(() => expect(state.notify).toHaveBeenCalledWith("$sessionSignal"))
  expect(state.action).toHaveBeenCalledWith({
    type: "linkGoogle",
    origin: state.origin,
    grant,
    accountId: state.id,
    password: "x",
  })
})

it("shows the existing link instead of a second link button", async () => {
  state.signedIn = true
  state.linked = true
  show()
  expect(await screen.findByText(/gateway.googleLinked$/)).toBeInTheDocument()
  expect(screen.queryByRole("button", { name: /gateway.googleLink$/ })).toBeNull()
})
