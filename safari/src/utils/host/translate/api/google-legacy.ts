import type { DefaultTreeAdapterTypes } from "parse5"
import type { TranslationTextFormat } from "@/types/config/translate"
import { reassemblePreservedLine, splitPreservedLines } from "@read-frog/providers/translate"
import { attachRequestErrorMeta } from "@/utils/request/retry-policy"
import {
  TRANSLATABLE_ATTRIBUTE_NAMES,
  TRANSLATABLE_INPUT_VALUE_TYPES,
} from "../dom/translation-html-attributes"

export async function googleTranslateLegacySingle(
  sourceText: string,
  fromLang: string,
  toLang: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  const query = new URLSearchParams({
    client: "gtx",
    sl: fromLang,
    tl: toLang,
    dt: "t",
    strip: "1",
    nonced: "1",
  })
  const response = await fetch(`https://translate.googleapis.com/translate_a/single?${query}`, {
    method: "POST",
    body: new URLSearchParams({ q: sourceText }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal,
  }).catch((error) => {
    signal?.throwIfAborted()
    throw attachRequestErrorMeta(new Error("Google translation request failed", { cause: error }), {
      kind: "network",
      isRetryable: true,
    })
  })

  if (!response.ok) {
    throw attachRequestErrorMeta(
      new Error(`Google translation request failed: ${response.status}`),
      {
        statusCode: response.status,
        responseHeaders: response.headers,
      },
    )
  }
  const result = await response.json()
  signal?.throwIfAborted()
  if (!Array.isArray(result?.[0]) || !result[0].length) {
    throw new TypeError("Unexpected response from Google Translate")
  }
  const translated = result[0]
    .map((chunk: unknown) => {
      if (!Array.isArray(chunk) || typeof chunk[0] !== "string") {
        throw new TypeError("Invalid Google translation segment")
      }
      return chunk[0]
    })
    .join("")
  if (!translated.trim() && sourceText.trim()) {
    throw new TypeError("Empty Google translation")
  }
  return translated
}

type TextField = { value: string }

// The keyless endpoint translates plain text. Keep the fragment, attribute markers and
// protected elements local, and serialize the translated values as text, never markup.
function collectFields(parent: DefaultTreeAdapterTypes.ParentNode, fields: TextField[]) {
  for (const node of parent.childNodes) {
    if ("value" in node) {
      fields.push(node)
      continue
    }
    if (
      !("tagName" in node) ||
      ["script", "style", "template", "noscript", "code"].includes(node.tagName)
    )
      continue
    if (
      node.attrs.some(
        ({ name, value }) =>
          (name === "translate" && value.toLowerCase() === "no") ||
          (name === "class" && value.split(/\s+/).includes("notranslate")),
      )
    )
      continue

    const button =
      node.tagName === "input" &&
      node.attrs.some(
        ({ name, value }) =>
          name === "type" && TRANSLATABLE_INPUT_VALUE_TYPES.has(value.toLowerCase()),
      )
    for (const attribute of node.attrs) {
      if (
        TRANSLATABLE_ATTRIBUTE_NAMES.has(attribute.name) ||
        (button && attribute.name === "value")
      ) {
        fields.push(attribute)
      }
    }
    collectFields(node, fields)
  }
}

const GOOGLE_MAX_LENGTH = 5000

async function translateLongLine(text: string, send: (text: string) => Promise<string>) {
  let result = ""
  let rest = text
  while (rest.length > GOOGLE_MAX_LENGTH) {
    const prefix = rest.slice(0, GOOGLE_MAX_LENGTH)
    const space = prefix.lastIndexOf(" ")
    let end = space > GOOGLE_MAX_LENGTH / 2 ? space : GOOGLE_MAX_LENGTH
    if (rest.codePointAt(end - 1)! > 0xffff) end--
    result += (await send(rest.slice(0, end))).trim()
    rest = rest.slice(end)
    if (rest.startsWith(" ")) {
      result += " "
      rest = rest.trimStart()
    }
  }
  return rest ? result + (await send(rest)).trim() : result
}

async function translateLines(
  lines: string[],
  send: (text: string) => Promise<string>,
): Promise<string[]> {
  if (!lines.length) return []
  const input = lines.join("\n")
  if (lines.length === 1) return [await translateLongLine(input, send)]
  if (input.length <= GOOGLE_MAX_LENGTH) {
    const translated = (await send(input)).trim().split(/\r?\n/)
    if (translated.length === lines.length && translated.every((line) => line.trim())) {
      return translated
    }
  }

  // A merged line must not shift text into a different link or label.
  const middle = Math.floor(lines.length / 2)
  const left = await translateLines(lines.slice(0, middle), send)
  return left.concat(await translateLines(lines.slice(middle), send))
}

export async function translateGuestGoogle(
  text: string,
  fromLang: string,
  toLang: string,
  options?: {
    textFormat?: TranslationTextFormat
    preserveLineBreaks?: boolean
    signal?: AbortSignal
  },
) {
  const send = (value: string) =>
    googleTranslateLegacySingle(value, fromLang, toLang, options?.signal)
  const fields: TextField[] = []
  const plain = { value: text }
  const html = options?.textFormat === "html" ? await import("parse5") : undefined
  const fragment = html?.parseFragment(text)
  if (fragment) collectFields(fragment, fields)
  else fields.push(plain)

  const chunks = fields.map((field) => {
    const value = options?.preserveLineBreaks ? field.value : field.value.replace(/\r?\n/g, " ")
    return splitPreservedLines(value)
  })
  const lines = chunks.flat().filter((line) => line.content.trim())
  const translated = await translateLines(
    lines.map((line) => line.content.trim()),
    send,
  )
  let index = 0
  chunks.forEach((group, fieldIndex) => {
    fields[fieldIndex]!.value = group
      .map((line) => {
        if (!line.content.trim()) return line.prefix
        const suffix = line.content.slice(line.content.trimEnd().length)
        return reassemblePreservedLine(line, translated[index++]!.trim()) + suffix
      })
      .join("\n")
  })
  return html && fragment ? html.serialize(fragment) : plain.value
}
