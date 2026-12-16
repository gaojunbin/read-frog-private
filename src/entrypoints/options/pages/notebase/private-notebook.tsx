import { IconChevronLeft, IconPencil, IconPlus, IconTrash } from "@tabler/icons-react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useSearchParams } from "react-router"
import { Button, buttonVariants } from "@/components/ui/base-ui/button"
import { Input } from "@/components/ui/base-ui/input"
import { Textarea } from "@/components/ui/base-ui/textarea"
import { ACCOUNT_ROUTE } from "@/env/private"
import { useReviewSession } from "@/hooks/use-review-due-count"
import { getRandomUUID } from "@/utils/crypto-polyfill"
import { i18n } from "@/utils/i18n"
import { orpc, orpcClient } from "@/utils/orpc/client"
import { PageLayout } from "../../components/page-layout"

const messages = "options.notebase.private"
const glossary = "options.advanced.glossary"
const ratings = ["again", "hard", "good", "easy"] as const
const limit = 20
type Note = Awaited<ReturnType<typeof orpcClient.notebaseRow.get>>
type Field = Awaited<ReturnType<typeof orpcClient.notebase.getSchema>>["notebaseColumns"][number]
type Flashcard = Awaited<ReturnType<typeof orpcClient.card.get>>

function fieldText(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value) : ""
}

function useWrite() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["privateStudy"] }),
        client.invalidateQueries({ queryKey: orpc.srs.scheduleStatusStats.key() }),
        client.invalidateQueries({ queryKey: orpc.notebase.list.key() }),
        client.invalidateQueries({ queryKey: orpc.stats.key() }),
      ])
    },
    meta: { suppressToast: true },
  })
}

function Failure() {
  return (
    <p role="alert" className="text-sm text-destructive">
      {i18n.t(`${messages}.failed`)}
    </p>
  )
}

function Editor({
  book,
  fields,
  note,
  close,
}: {
  book: string
  fields: Field[]
  note?: Note
  close: () => void
}) {
  const write = useWrite()
  const [id] = useState(getRandomUUID)
  return (
    <form
      className="space-y-3 rounded-xl border p-4"
      onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const cells = Object.fromEntries(
          fields.map((field) => {
            const text = fieldText(data.get(field.id)).trim()
            return [field.id, field.config.type === "number" ? (text ? Number(text) : null) : text]
          }),
        )
        if (note) {
          write.mutate(
            () =>
              orpcClient.notebaseRow.update({
                notebaseRowId: note.id,
                data: { cells, expectedUpdatedAt: note.updatedAt.toISOString() },
              }),
            { onSuccess: close },
          )
        } else {
          write.mutate(
            () => orpcClient.notebaseRow.create({ notebaseId: book, data: { id, cells } }),
            { onSuccess: close },
          )
        }
      }}
    >
      {fields.map((field) => {
        const props = {
          name: field.id,
          defaultValue: fieldText(note?.cells[field.id]),
          required: field.isPrimary,
        }
        return (
          <label className="block space-y-1 text-sm" key={field.id}>
            <span>{field.name}</span>
            {field.config.type === "number" ? (
              <Input {...props} type="number" step="any" />
            ) : (
              <Textarea {...props} dir="auto" />
            )}
          </label>
        )
      })}
      {write.isError && <Failure />}
      <div className="flex gap-2">
        <Button type="submit" disabled={write.isPending}>
          {i18n.t("noteSuggestion.save")}
        </Button>
        <Button type="button" variant="outline" disabled={write.isPending} onClick={close}>
          {i18n.t("noteEdit.cancel")}
        </Button>
      </div>
    </form>
  )
}

function Notes({
  account,
  book,
  removeBook,
}: {
  account: string
  book: string
  removeBook: () => void
}) {
  const [offset, setOffset] = useState(0)
  const [editing, setEditing] = useState<Note | "new">()
  const write = useWrite()
  const schema = useQuery({
    queryKey: ["privateStudy", account, "schema", book],
    queryFn: () => orpcClient.notebase.getSchema({ id: book }),
  })
  const notes = useQuery({
    queryKey: ["privateStudy", account, "notes", book, offset],
    queryFn: () => orpcClient.notebaseRow.list({ notebaseId: book, offset, limit }),
  })
  if (schema.isError || notes.isError) return <Failure />
  if (!schema.data || !notes.data) return <p>{i18n.t(`${glossary}.loading`)}</p>
  const fields = schema.data.notebaseColumns
  if (editing)
    return (
      <Editor
        book={book}
        fields={fields}
        note={editing === "new" ? undefined : editing}
        close={() => {
          if (editing === "new") setOffset(0)
          setEditing(undefined)
        }}
      />
    )
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button onClick={() => setEditing("new")} disabled={write.isPending}>
          <IconPlus />
          {i18n.t(`${messages}.add`)}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={write.isPending}
          onClick={() => {
            if (window.confirm(i18n.t(`${messages}.deleteBook`))) {
              write.mutate(() => orpcClient.notebase.delete({ id: book }), {
                onSuccess: removeBook,
              })
            }
          }}
        >
          {i18n.t(`${messages}.removeBook`)}
        </Button>
      </div>
      {write.isError && <Failure />}
      <ol className="divide-y">
        {notes.data.items.map((note) => (
          <li className="flex items-start gap-2 py-4" key={note.id}>
            <div className="min-w-0 flex-1 space-y-1 wrap-anywhere whitespace-pre-wrap">
              {fields.map((field) => (
                <p
                  dir="auto"
                  key={field.id}
                  className={field.isPrimary ? "font-medium" : "text-sm text-muted-foreground"}
                >
                  {fieldText(note.cells[field.id])}
                </p>
              ))}
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={write.isPending}
              aria-label={i18n.t(`${messages}.edit`)}
              onClick={() => setEditing(note)}
            >
              <IconPencil />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={write.isPending}
              aria-label={i18n.t(`${glossary}.delete`)}
              onClick={() => {
                if (window.confirm(i18n.t(`${messages}.deleteNote`))) {
                  write.mutate(() => orpcClient.notebaseRow.delete({ notebaseRowId: note.id }), {
                    onSuccess: () => {
                      if (notes.data?.items.length === 1) setOffset(Math.max(offset - limit, 0))
                    },
                  })
                }
              }}
            >
              <IconTrash />
            </Button>
          </li>
        ))}
      </ol>
      {notes.data.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {i18n.t("options.notebase.save.selection.description")}
        </p>
      )}
      {(offset > 0 || notes.data.hasMore) && (
        <div className="flex gap-2">
          <Button variant="outline" disabled={!offset} onClick={() => setOffset(offset - limit)}>
            {i18n.t(`${glossary}.previous`)}
          </Button>
          <Button
            variant="outline"
            disabled={!notes.data.hasMore}
            onClick={() => setOffset(offset + limit)}
          >
            {i18n.t(`${glossary}.next`)}
          </Button>
        </div>
      )}
    </div>
  )
}

function Review({ card, timezone }: { card: Flashcard; timezone: string }) {
  const [revealed, reveal] = useState(false)
  const [started] = useState(Date.now)
  const [id] = useState(getRandomUUID)
  const write = useWrite()
  return (
    <section className="space-y-7 rounded-2xl border px-6 py-10 text-center">
      <h2 dir="auto" className="text-2xl font-medium wrap-anywhere whitespace-pre-wrap">
        {card.front}
      </h2>
      {revealed ? (
        <>
          <p dir="auto" className="border-t pt-6 text-lg wrap-anywhere whitespace-pre-wrap">
            {card.back}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {ratings.map((rating) => (
              <Button
                key={rating}
                variant={rating === "good" ? "default" : "outline"}
                disabled={write.isPending}
                onClick={() => {
                  write.mutate(() =>
                    orpcClient.srs.review({
                      cardId: card.id,
                      id,
                      rating,
                      durationMs: Math.min(180000, Math.max(0, Date.now() - started)),
                      timezone,
                    }),
                  )
                }}
              >
                {i18n.t(`${messages}.${rating}`)}
              </Button>
            ))}
          </div>
          {write.isError && <Failure />}
        </>
      ) : (
        <Button onClick={() => reveal(true)}>{i18n.t(`${messages}.reveal`)}</Button>
      )}
    </section>
  )
}

function Library({ account, timezone }: { account: string; timezone: string }) {
  const [search, setSearch] = useSearchParams()
  const reviewing = search.has("review")
  const write = useWrite()
  const books = useQuery({
    queryKey: ["privateStudy", account, "books"],
    queryFn: () => orpcClient.notebase.list({}),
  })
  const counts = useQuery({
    queryKey: ["privateStudy", account, "due", timezone],
    queryFn: () => orpcClient.srs.scheduleStatusStats({ timezone }),
    refetchInterval: 60_000,
  })
  const cards = useQuery({
    queryKey: ["privateStudy", account, "cards"],
    queryFn: () => orpcClient.card.list({}),
    enabled: reviewing,
    refetchInterval: 60_000,
  })
  if (books.isError || counts.isError) return <Failure />
  if (!books.data || !counts.data) return <p>{i18n.t(`${glossary}.loading`)}</p>
  const book = books.data.find((item) => item.id === search.get("id")) ?? books.data[0]
  const total = Object.values(counts.data).reduce(
    (sum, q) => sum + q.new + q.learning + q.review,
    0,
  )
  if (reviewing) {
    const card = cards.data?.items.find((item) => {
      const queue = counts.data?.[item.notebaseId]
      const status = item.scheduleStatus
      return (
        queue &&
        (status === "new" || status === "learning" || status === "review") &&
        queue[status] > 0
      )
    })
    return (
      <div className="space-y-5">
        <Button variant="ghost" onClick={() => setSearch({})}>
          <IconChevronLeft />
          {i18n.t("options.notebase.yours.title")}
        </Button>
        {cards.isError ? (
          <Failure />
        ) : !cards.data ? (
          <p>{i18n.t(`${glossary}.loading`)}</p>
        ) : card ? (
          <Review card={card} key={card.id} timezone={timezone} />
        ) : (
          <p>{i18n.t(`${messages}.caughtUp`)}</p>
        )}
      </div>
    )
  }

  return (
    <>
      <div id="notebase-review" className="flex flex-wrap items-center justify-between gap-3">
        <p>
          {i18n.t(
            total === 1 ? "options.notebase.review.dueOne" : "options.notebase.review.dueOther",
            [total],
          )}
        </p>
        <Button disabled={!total} onClick={() => setSearch({ review: "1" })}>
          {i18n.t("options.notebase.review.start")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t pt-6">
        {book && (
          <select
            className="h-9 max-w-full rounded-lg border bg-background px-2 text-sm"
            aria-label={i18n.t("options.notebase.yours.title")}
            value={book.id}
            onChange={(event) => setSearch({ id: event.target.value })}
          >
            {books.data.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        )}
        <form
          className="flex min-w-0 flex-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const name = fieldText(new FormData(form).get("name")).trim()
            if (!name) return
            const id = getRandomUUID()
            write.mutate(
              () =>
                orpcClient.notebase.create({
                  name,
                  id,
                  options: {
                    initialColumns: [
                      { name: i18n.t(`${messages}.front`), config: { type: "string" } },
                      { name: i18n.t(`${messages}.back`), config: { type: "string" } },
                    ],
                  },
                }),
              {
                onSuccess: () => {
                  form.reset()
                  setSearch({ id })
                },
              },
            )
          }}
        >
          <Input
            required
            name="name"
            maxLength={120}
            placeholder={i18n.t(`${messages}.name`)}
            aria-label={i18n.t(`${messages}.name`)}
          />
          <Button type="submit" variant="outline" disabled={write.isPending}>
            {i18n.t(`${messages}.create`)}
          </Button>
        </form>
      </div>
      {write.isError && <Failure />}
      {book && (
        <Notes key={book.id} account={account} book={book.id} removeBook={() => setSearch({})} />
      )}
      <Link id="notebase-save" className="text-sm text-link" to="/custom-actions">
        {i18n.t("options.notebase.save.selection.title")} ·{" "}
        {i18n.t("options.selectionToolbar.customActions.title")}
      </Link>
    </>
  )
}

export function PrivateNotebook() {
  const { user, status, timezone } = useReviewSession({ freshTimezone: false })
  return (
    <PageLayout
      title={i18n.t("options.notebase.title")}
      description={i18n.t("options.notebase.pageDescription")}
      innerClassName="space-y-5"
    >
      {status === "error" ? (
        <Failure />
      ) : status === "loading" ? (
        <p>{i18n.t(`${glossary}.loading`)}</p>
      ) : user ? (
        <Library account={user.id} timezone={timezone} key={user.id} />
      ) : (
        <Link className={buttonVariants()} to={ACCOUNT_ROUTE}>
          {i18n.t("account.login")}
        </Link>
      )}
    </PageLayout>
  )
}
