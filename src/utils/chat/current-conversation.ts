import { browser } from "#imports"

const prefix = "sidePanelChat:"

/**
 * Where the conversation a window's side panel shows is kept, by window, for
 * the browser session (`useCurrentConversation`). The panel keeps the one the
 * user is in. The background puts there the conversation that a question
 * asked under a selection toolbar card starts, and the panel follows it.
 */
export function sidePanelChatKey(windowId: number) {
  return `session:${prefix}${windowId}` as const
}

export async function forgetWindowConversations() {
  const session = browser.storage.session
  if (!session) return
  const keys = Object.keys(await session.get(null))
  const chats = keys.filter((key) => key.startsWith(prefix))
  if (chats.length) await session.remove(chats)
}
