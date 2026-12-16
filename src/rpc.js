import { implement } from "@orpc/server"
import { BodyLimitPlugin, RPCHandler } from "@orpc/server/node"
import { contract } from "@read-frog/api-contract"
import { hostedAi } from "./ai.js"
import { chatTools } from "./chat-tools.js"
import { initializeNotebooks, notebooks } from "./notebooks.js"
import { study } from "./study.js"
import { vocabulary } from "./vocab.js"
import { services } from "./services.js"
import { transcripts } from "./transcript.js"

export function createRpc(store, config) {
  const api = implement(contract)
  initializeNotebooks(store.db)
  const router = {
    ...notebooks(api, store),
    ...study(api, store),
    ...services(api, store, config),
    videoTranscript: transcripts(api.videoTranscript, store, config.services.transcript),
    vocab: vocabulary(api.vocab, store),
    hostedAi: hostedAi(api.hostedAi, store, config),
    billing: {
      status: api.billing.status.handler(({ context }) => {
        const { id, plan, planUntil } = context.account()
        const end = planUntil && plan !== "free" ? new Date(planUntil) : null
        return {
          plan,
          status: plan === "free" ? null : "active",
          currentPeriodEnd: end,
          interval: null,
          cancelAt: end,
          accessSource: plan === "free" ? null : "pass",
          scheduledChange: null,
          paymentDue: null,
          unlimitedNotebaseNotes: true,
          notebaseNoteLimit: 1000,
          notebaseNoteCount: store.db.prepare("SELECT count(*) AS n FROM notes WHERE account = ?").get(id).n,
        }
      }),
    },
    featureAccess: {
      status: api.featureAccess.status.handler(({ context, input }) => {
        const { plan } = context.account()
        return { featureKey: input.featureKey, allowed: input.featureKey === "difficult_words" && plan !== "free" }
      }),
    },
  }
  router.chatTools = chatTools(store, router)
  return new RPCHandler(router, { plugins: [new BodyLimitPlugin({ maxBodySize: 16 * 1024 * 1024 })] })
}
