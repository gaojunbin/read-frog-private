import { PDF_READER_HANDOFF_MAX_BYTES } from "@read-frog/definitions"
import { strFromU8, unzipSync } from "fflate"
import { base64ToBytes } from "@/utils/base64"
import { sendMessage } from "@/utils/message"
import { PDF_READER_HANDOFF_CHUNK_BYTES } from "@/utils/pdf-reader-handoff/read-pdf"

export interface ReadingFile {
  name: string
  pages: number
  read: (index: number) => Promise<string>
  close?: () => Promise<void>
}

export async function collectPdf(handoffId: string) {
  const file = await sendMessage("claimPdfReaderHandoff", { handoffId })
  if (!file.ok) throw new Error("PDF handoff expired")
  const content = new Uint8Array(file.size)
  for (let offset = 0; offset < file.size; offset += PDF_READER_HANDOFF_CHUNK_BYTES) {
    const chunk = await sendMessage("readPdfReaderHandoff", { handoffId, offset })
    content.set(base64ToBytes(chunk.base64), offset)
  }
  return new File([content], file.fileName, { type: "application/pdf" })
}

function textPages(chapter: string) {
  const pages: string[] = []
  let rest = chapter.trim()
  while (rest.length > 1800) {
    const boundary = Math.max(rest.lastIndexOf("\n", 1800), rest.lastIndexOf(" ", 1800))
    const end = boundary > 900 ? boundary : 1800
    pages.push(rest.slice(0, end))
    rest = rest.slice(end).trimStart()
  }
  if (rest) pages.push(rest)
  return pages
}

function openEpub(name: string, bytes: Uint8Array): ReadingFile {
  let size = 0
  const entries = unzipSync(bytes, {
    filter: (file) => {
      if (!/\.(?:opf|x?html?|xml)$/i.test(file.name)) return false
      size += file.originalSize
      if (size > 64 * 1024 * 1024) throw new Error("EPUB text too large")
      return true
    },
  })
  const readXml = (path: string) => {
    const data = entries[path]
    if (!data) throw new Error("Missing book content")
    const xml = new DOMParser().parseFromString(strFromU8(data), "application/xml")
    if (xml.querySelector("parsererror")) throw new Error("Invalid book content")
    return xml
  }
  const packagePath = readXml("META-INF/container.xml")
    .querySelector("rootfile")
    ?.getAttribute("full-path")
  if (!packagePath) throw new Error("Missing EPUB package")
  const book = readXml(packagePath)
  const files = new Map(
    Array.from(
      book.querySelectorAll("manifest item"),
      (item) => [item.getAttribute("id"), item.getAttribute("href")] as const,
    ),
  )
  const pages: string[] = []
  for (const section of book.querySelectorAll("spine itemref")) {
    const href = files.get(section.getAttribute("idref"))
    if (!href || !/\.x?html?(?:#.*)?$/i.test(href)) continue
    const path = new URL(href, "https://book.invalid/" + packagePath).pathname.slice(1)
    const body = readXml(decodeURIComponent(path)).querySelector("body")
    if (!body) continue
    // Only render text. An EPUB can contain scripts, styles and remote resources.
    for (const node of body.querySelectorAll("script,style,svg")) node.remove()
    for (const block of body.querySelectorAll("p,li,br,div,h1,h2,h3,h4,h5,h6")) block.after("\n")
    pages.push(...textPages((body.textContent ?? "").replace(/\n\s*\n/g, "\n\n")))
  }
  if (!pages.length) throw new Error("No readable book content")
  return { name, pages: pages.length, read: async (index) => pages[index] ?? "" }
}

export async function openReadingFile(file: File): Promise<ReadingFile> {
  if (file.size > PDF_READER_HANDOFF_MAX_BYTES) throw new Error("File too large")
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (/\.epub$/i.test(file.name)) return openEpub(file.name, bytes)
  const [pdf, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url&no-inline"),
  ])
  pdf.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdf.getDocument({ data: bytes, isEvalSupported: false, useWasm: false })
  try {
    const document = await task.promise
    return {
      name: file.name,
      pages: document.numPages,
      close: () => task.destroy(),
      read: async (index) => {
        const page = await document.getPage(index + 1)
        try {
          const { items } = await page.getTextContent()
          return items
            .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
            .join("")
            .trim()
        } finally {
          page.cleanup()
        }
      },
    }
  } catch (error) {
    await task.destroy()
    throw error
  }
}
