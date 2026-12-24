/**
 * Recuperação de pedidos do Mercado Livre sem depender de webhook.
 *
 * Só DESCOBRE pedidos (GET /orders/search por data de atualização) e os põe na
 * mesma fila das notificações (inbound_events). Importação, baixa de estoque,
 * cancelamento e idempotência continuam no caminho já existente.
 *
 * Marcador persistente: company_integrations.settings.order_recovery. Pedidos
 * criados antes de start_at nunca são importados.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { searchOrders, type OrderSearchPage } from '@/lib/integrations/mercadolivre/orders'
import { createSupabaseInboundRepo, type InboundRepo } from './inboundEvents.service'

const PAGE_SIZE = 50
/** Acima disto a janela é reduzida (o restante fica para a próxima rodada). */
const MAX_PER_RUN = 500

export interface RecoveryState {
  seller_id: string
  start_at: string
  cursor: string
  last_run_at: string
}

export interface RecoveryIntegration {
  id: number
  company_id: number
  external_account_id: string
  state: RecoveryState | null
}

export interface OrderRecoveryRepo {
  listIntegrations(): Promise<RecoveryIntegration[]>
  saveState(companyId: number, integrationId: number, state: RecoveryState): Promise<void>
  /** external_order_id → updated_at_external dos pedidos que não precisam ser relidos. */
  knownOrders(companyId: number, integrationId: number, externalOrderIds: string[]): Promise<Map<string, string>>
}

export interface OrderRecoveryDeps {
  repo?: OrderRecoveryRepo
  inbound?: Pick<InboundRepo, 'enqueue'>
  search?: (integration: RecoveryIntegration, query: { from: string; to: string; offset: number; limit: number; status?: 'cancelled' }) => Promise<OrderSearchPage>
  now?: () => Date
  env?: Record<string, string | undefined>
}

export interface OrderRecoveryResult {
  integrations: number
  skipped: number
  found: number
  enqueued: number
  errors: string[]
}

const minutes = (v: string | undefined, fallback: number) => {
  const n = Number(v)
  return v != null && v !== '' && Number.isFinite(n) && n >= 0 ? n : fallback
}

export async function runOrderRecovery(deps: OrderRecoveryDeps = {}): Promise<OrderRecoveryResult> {
  const env = deps.env ?? process.env
  const now = (deps.now ?? (() => new Date()))()
  const repo = deps.repo ?? createSupabaseOrderRecoveryRepo()
  const inbound = deps.inbound ?? createSupabaseInboundRepo()
  const search = deps.search ?? ((i, q) => searchOrders({ integrationId: i.id, companyId: i.company_id }, { sellerId: i.external_account_id, ...q }))
  const interval = minutes(env.MERCADOLIVRE_ORDER_RECOVERY_INTERVAL_MINUTES, 10) * 60_000
  const overlap = minutes(env.MERCADOLIVRE_ORDER_RECOVERY_OVERLAP_MINUTES, 60) * 60_000
  const configured = env.MERCADOLIVRE_ORDERS_SINCE?.trim()
  if (configured && Number.isNaN(Date.parse(configured))) throw new Error('MERCADOLIVRE_ORDERS_SINCE inválida (use ISO 8601).')

  const out: OrderRecoveryResult = { integrations: 0, skipped: 0, found: 0, enqueued: 0, errors: [] }

  for (const i of await repo.listIntegrations()) {
    // Trocou de conta: o marcador da anterior não vale para a nova.
    const saved = i.state?.seller_id === i.external_account_id ? i.state : null
    if (saved && now.getTime() - Date.parse(saved.last_run_at) < interval) {
      out.skipped++
      continue
    }
    out.integrations++
    try {
      const startAt = configured ? new Date(configured).toISOString() : saved?.start_at ?? now.toISOString()
      const cursor = saved?.cursor ?? startAt
      const from = Math.max(Date.parse(startAt), Date.parse(cursor) - overlap)
      let to = now.getTime()
      let nextCursor = cursor
      if (from < to) {
        const fetchPage = (offset: number, status?: 'cancelled') =>
          search(i, { from: new Date(from).toISOString(), to: new Date(to).toISOString(), offset, limit: PAGE_SIZE, ...(status ? { status } : {}) })
        const handled = new Set<string>()
        /** Lê todas as páginas; false = leitura incompleta (marcador não pode avançar). */
        const scan = async (page: OrderSearchPage, status?: 'cancelled') => {
          const total = page.total
          const ids = new Set<string>()
          let stable = true
          for (let offset = 0; ; ) {
            for (const o of page.results) ids.add(String(o.id))
            const eligible = page.results.filter((o) => !handled.has(String(o.id)) && o.date_created != null && Date.parse(o.date_created) >= Date.parse(startAt))
            out.found += eligible.length
            const known = eligible.length ? await repo.knownOrders(i.company_id, i.id, eligible.map((o) => String(o.id))) : new Map<string, string>()
            for (const o of eligible) {
              const id = String(o.id)
              handled.add(id)
              const seen = known.get(id)
              if (seen && o.last_updated && Date.parse(seen) >= Date.parse(o.last_updated)) continue
              const r = await inbound.enqueue({
                provider: 'mercadolivre', externalAccountId: i.external_account_id, topic: 'orders_v2', resource: `/orders/${id}`,
                dedupKey: `orders_v2:/orders/${id}`, externalEventId: null, payload: { source: 'recovery', resource: `/orders/${id}` },
              })
              if (r.result === 'queued') out.enqueued++
              // Sem integração resolvida o pedido se perderia se o marcador avançasse.
              else if (r.result === 'unknown_account') throw new Error(`pedido ${id} não enfileirado: conta desconhecida`)
            }
            offset += PAGE_SIZE
            if (offset >= total || page.results.length === 0) break
            page = await fetchPage(offset, status)
            if (page.total !== total) stable = false
          }
          // Total mudou, página vazia no meio ou pedido repetido entre páginas.
          if (stable && ids.size >= total) return true
          out.errors.push(`integração ${i.id}: leitura incompleta (${ids.size} de ${total}), marcador mantido`)
          return false
        }

        let page = await fetchPage(0)
        while (page.total > MAX_PER_RUN && to - from > 60_000) {
          to = from + Math.floor((to - from) / 2)
          page = await fetchPage(0)
        }
        // A busca do vendedor pode omitir cancelados sem o filtro explícito.
        const all = await scan(page)
        const cancelled = await scan(await fetchPage(0, 'cancelled'), 'cancelled')
        if (all && cancelled) nextCursor = new Date(to).toISOString()
      }
      await repo.saveState(i.company_id, i.id, { seller_id: i.external_account_id, start_at: startAt, cursor: nextCursor, last_run_at: now.toISOString() })
    } catch (err) {
      // Marcador não avança: a próxima rodada cobre a mesma janela.
      out.errors.push(`integração ${i.id}: ${err instanceof Error ? err.message : 'erro'}`)
    }
  }
  return out
}

export function createSupabaseOrderRecoveryRepo(): OrderRecoveryRepo {
  const admin = createAdminClient() as any
  return {
    async listIntegrations() {
      const { data, error } = await admin.from('company_integrations')
        .select('id, company_id, external_account_id, settings')
        .eq('provider', 'mercadolivre').eq('status', 'active').not('external_account_id', 'is', null)
      if (error) throw new Error(error.message)
      return (data ?? []).map((r: any) => ({ id: r.id, company_id: r.company_id, external_account_id: r.external_account_id, state: r.settings?.order_recovery ?? null }))
    },
    async saveState(companyId, integrationId, state) {
      const { data, error: readError } = await admin.from('company_integrations')
        .select('settings').eq('id', integrationId).eq('company_id', companyId).maybeSingle()
      if (readError) throw new Error(readError.message)
      const { error } = await admin.from('company_integrations')
        .update({ settings: { ...(data?.settings ?? {}), order_recovery: state } })
        .eq('id', integrationId).eq('company_id', companyId)
      if (error) throw new Error(error.message)
    },
    async knownOrders(companyId, integrationId, ids) {
      const { data, error } = await admin.from('channel_orders')
        .select('external_order_id, updated_at_external, processing_state')
        .eq('company_id', companyId).eq('integration_id', integrationId).in('external_order_id', ids)
        .neq('processing_state', 'pending')
      if (error) throw new Error(error.message)
      return new Map<string, string>((data ?? []).filter((r: any) => r.updated_at_external).map((r: any) => [r.external_order_id, r.updated_at_external]))
    },
  }
}
