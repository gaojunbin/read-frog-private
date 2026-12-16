import type { ReactNode } from "react"
import type { ReadingFile } from "./reading-file"
import { IconChevronLeft, IconChevronRight, IconFileText, IconLoader2 } from "@tabler/icons-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "react-router"
import { Button } from "@/components/ui/base-ui/button"
import { translateTextForDocument } from "@/utils/host/translate/translate-variants"
import { i18n } from "@/utils/i18n"
import { PageLayout } from "../../components/page-layout"
import { collectPdf, openReadingFile } from "./reading-file"

const prefix = "options.fileTranslation.reader"
interface Page {
  source: string
  translation?: string
}

function Book({ book }: { book: ReadingFile }) {
  const [index, setIndex] = useState(0)
  const [pages, setPages] = useState<Record<number, Page>>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const current = pages[index]
  useEffect(() => {
    if (current || busy) return undefined
    let cancelled = false
    void book
      .read(index)
      .then((source) => {
        if (!cancelled) {
          setFailed(false)
          setPages((previous) => ({ ...previous, [index]: { source } }))
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [book, current, index, busy])

  useEffect(() => () => controller.current?.abort(), [])

  async function translate(all: boolean) {
    const job = new AbortController()
    controller.current = job
    setBusy(true)
    setFailed(false)
    try {
      for (let page = all ? 0 : index; page < (all ? book.pages : index + 1); page++) {
        if (job.signal.aborted) return
        if (pages[page]?.translation !== undefined && all) continue
        setIndex(page)
        const source = pages[page]?.source ?? (await book.read(page))
        const parts: string[] = []
        for (const part of source.match(/[\s\S]{1,1800}(?:\s|$)|[\s\S]{1,1800}/gu) ?? []) {
          if (job.signal.aborted) return
          parts.push((await translateTextForDocument(part)) || part)
        }
        if (job.signal.aborted) return
        setPages((previous) => ({ ...previous, [page]: { source, translation: parts.join("\n") } }))
      }
    } catch {
      if (!job.signal.aborted) setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-4">
      <h2 className="font-medium wrap-anywhere">{book.name}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={i18n.t(`${prefix}.previous`)}
          disabled={busy || !index}
          onClick={() => setIndex(index - 1)}
        >
          <IconChevronLeft />
        </Button>
        <span className="text-sm tabular-nums" aria-live="polite">
          {index + 1} / {book.pages}
        </span>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={i18n.t(`${prefix}.next`)}
          disabled={busy || index + 1 >= book.pages}
          onClick={() => setIndex(index + 1)}
        >
          <IconChevronRight />
        </Button>
        {busy ? (
          <Button variant="outline" onClick={() => controller.current?.abort()}>
            <IconLoader2 className="animate-spin" />
            {i18n.t(`${prefix}.stop`)}
          </Button>
        ) : (
          <>
            <Button disabled={!current?.source} onClick={() => void translate(false)}>
              {i18n.t(`${prefix}.page`)}
            </Button>
            {book.pages > 1 && (
              <Button variant="outline" onClick={() => void translate(true)}>
                {i18n.t(`${prefix}.all`)}
              </Button>
            )}
          </>
        )}
      </div>
      {failed && (
        <p role="alert" className="text-destructive">
          {i18n.t(`${prefix}.failed`)}
        </p>
      )}
      {current && (
        <div className="grid gap-6 text-base leading-relaxed wrap-anywhere whitespace-pre-wrap @2xl:grid-cols-2">
          <div dir="auto">{current.source || i18n.t(`${prefix}.empty`)}</div>
          <div dir="auto" className="text-primary">
            {current.translation}
          </div>
        </div>
      )}
    </section>
  )
}

export function PrivateReader({ viewerButton }: { viewerButton: ReactNode }) {
  const [search] = useSearchParams()
  const handoff = search.get("handoff")
  const input = useRef<HTMLInputElement>(null)
  const [book, setBook] = useState<ReadingFile>()
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  const claim = useRef<{ id: string; file: Promise<File> } | null>(null)

  const open = useCallback(async (file: Promise<File>) => {
    const id = ++generation.current
    setFailed(false)
    setLoading(true)
    setBook(undefined)
    try {
      const next = await openReadingFile(await file)
      if (id === generation.current) setBook(next)
      else await next.close?.()
    } catch {
      if (id === generation.current) setFailed(true)
    } finally {
      if (id === generation.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (handoff) {
      if (claim.current?.id !== handoff) claim.current = { id: handoff, file: collectPdf(handoff) }
      void open(claim.current.file)
    }
    const sequence = generation
    return () => {
      sequence.current++
    }
  }, [handoff, open])
  useEffect(
    () => () => {
      void book?.close?.()
    },
    [book],
  )

  return (
    <PageLayout
      title={i18n.t("options.fileTranslation.title")}
      description={i18n.t(`${prefix}.description`)}
      innerClassName="space-y-6"
    >
      <input
        ref={input}
        type="file"
        accept=".pdf,.epub"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void open(Promise.resolve(file))
          event.target.value = ""
        }}
      />
      <Button id="pdf" variant="outline" disabled={loading} onClick={() => input.current?.click()}>
        {loading ? <IconLoader2 className="animate-spin" /> : <IconFileText />}
        <span id="ebooks">{i18n.t(`${prefix}.open`)}</span>
      </Button>
      {failed && (
        <p role="alert" className="text-destructive">
          {i18n.t(`${prefix}.invalid`)}
        </p>
      )}
      {book && <Book book={book} />}
      {viewerButton}
    </PageLayout>
  )
}
