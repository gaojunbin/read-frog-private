import { browser } from "#imports"
import { env } from "@/env"
import { ACCOUNT_ROUTE, PRIVATE_GATEWAY } from "@/env/private"

export function accountUrl() {
  return browser.runtime.getURL(`/options.html#${ACCOUNT_ROUTE}`)
}

export function notebookUrl(id?: string) {
  const encoded = id ? encodeURIComponent(id) : ""
  if (PRIVATE_GATEWAY) {
    return browser.runtime.getURL(`/options.html#/notebase${id ? "?id=" + encoded : ""}`)
  }
  return new URL(id ? "/notebase/" + encoded : "/home", env.WXT_WEBSITE_URL).href
}

export function reviewUrl(source: string) {
  if (PRIVATE_GATEWAY) return browser.runtime.getURL("/options.html#/notebase?review=1")
  const url = new URL("/review", env.WXT_WEBSITE_URL)
  url.searchParams.set("source", source)
  return url.href
}

export function isAccountPageAvailable(path: string) {
  return (
    !PRIVATE_GATEWAY ||
    !["/mcp", "/gift", "/help-and-community", "/advanced/other-settings"].includes(path)
  )
}
