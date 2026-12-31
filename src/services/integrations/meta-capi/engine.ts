/**
 * Regras de enfileiramento e envio da Meta CAPI. Sem acesso direto ao banco:
 * tudo passa por `MetaCapiStore` (implementação Supabase em store.ts), o que
 * permite testar idempotência, concorrência e falhas sem banco.
 */

import { classifySale, type ActionSource, type ExclusionReason, type SaleRecord } from '@/lib/meta-capi/eligibility'
import { buildEventId, buildPurchaseEvent, type MetaEvent } from '@/lib/meta-capi/payload'
import { sendEvents, type MetaResult, type SendResponse } from '@/lib/meta-capi/client'

export type EventSource = 'auto' | 'history' | 'test'
export type EventStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'skipped' | 'too_old'

export interface NewEvent {
  company_id: number
  sale_id: number
  event_id: string
  source: EventSource
  status: EventStatus
  action_source: ActionSource
  event_time: string
  value: number
  last_error: string | null
  available_at: string
}

export interface LedgerRow {
  id: number
  sale_id: number
  status: EventStatus
  source: EventSource
  attempts: number
}

export interface EventPatch {
  status?: EventStatus
  source?: EventSource
  attempts?: number
  available_at?: string
  locked_at?: null
  locked_by?: null
  last_error?: string | null
  fbtrace_id?: string | null
  sent_at?: string | null
  value?: number
  action_source?: ActionSource
}

export interface MetaCapiStore {
  /** Vendas da empresa; `from`/`to` filtram por created_at, `ids` por id. */
  loadSales(companyId: number, filter?: { from?: string; to?: string; ids?: number[] }): Promise<SaleRecord[]>
  listLedger(companyId: number): Promise<LedgerRow[]>
  /** Insere ignorando vendas que já têm linha. Devolve quantas entraram. */
  insertIgnore(rows: NewEvent[]): Promise<number>
  claim(companyId: number, sources: EventSource[], limit: number, workerId: string): Promise<LedgerRow[]>
  update(companyId: number, ids: number[], patch: EventPatch): Promise<void>
}

export interface MetaConfig {
  companyId: number
  datasetId: string
  token: string
  automationEnabled: boolean
  /** Momento em que a automação foi ligada; vendas anteriores nunca são automáticas. */
  activatedAt: string | null
}

/** Carência antes do envio automático, para absorver cancelamentos. */
export const AUTO_DELAY_MS = 60 * 60_000
export const MAX_ATTEMPTS = 6
const RETRY_DELAYS_MIN = [1, 5, 30, 120, 360]
const CHUNK = 100
const CLAIM_LIMIT = 500
/** Maior janela aceita pela Meta: não faz sentido varrer além disso. */
const MAX_LOOKBACK_MS = 62 * 86_400_000

const LABEL_SKIP: Partial<Record<ExclusionReason, string>> = {
  insufficient_data: 'Sem telefone ou e-mail válido.',
}

// ─── Prévia e histórico ──────────────────────────────────────────────────────

export interface Preview {
  found: number
  eligible: number
  eligibleValue: number
  alreadySent: number
  alreadyQueued: number
  previouslyFailed: number
  excluded: Record<ExclusionReason, number>
  byActionSource: Record<ActionSource, number>
  periodFrom: string | null
  periodTo: string | null
}

const emptyExcluded = (): Record<ExclusionReason, number> => ({
  cancelled: 0, returned: 0, unpaid: 0, marketplace: 0, nuvemshop: 0, unknown_channel: 0,
  ambiguous_site: 0, exchange: 0, zero_value: 0, insufficient_data: 0, too_old: 0,
})

async function analyzeHistory(store: MetaCapiStore, companyId: number, now: Date) {
  const [sales, ledger] = await Promise.all([store.loadSales(companyId), store.listLedger(companyId)])
  const bySale = new Map(ledger.map((r) => [r.sale_id, r]))
  const preview: Preview = {
    found: sales.length, eligible: 0, eligibleValue: 0, alreadySent: 0, alreadyQueued: 0,
    previouslyFailed: 0, excluded: emptyExcluded(), byActionSource: { physical_store: 0, chat: 0 },
    periodFrom: null, periodTo: null,
  }
  const toInsert: NewEvent[] = []
  const toRevive: number[] = []

  for (const sale of sales) {
    const row = bySale.get(sale.id)
    if (row?.status === 'sent') { preview.alreadySent++; continue }
    if (row?.status === 'pending' || row?.status === 'processing') { preview.alreadyQueued++; continue }
    if (row?.status === 'failed') { preview.previouslyFailed++; continue }

    const result = classifySale(sale, now)
    if (!result.eligible) { preview.excluded[result.reason]++; continue }

    preview.eligible++
    preview.eligibleValue = Math.round((preview.eligibleValue + result.value) * 100) / 100
    preview.byActionSource[result.actionSource]++
    if (!preview.periodFrom || sale.createdAt < preview.periodFrom) preview.periodFrom = sale.createdAt
    if (!preview.periodTo || sale.createdAt > preview.periodTo) preview.periodTo = sale.createdAt

    if (row) toRevive.push(row.id)
    else toInsert.push({
      company_id: companyId, sale_id: sale.id, event_id: buildEventId(companyId, sale.id),
      source: 'history', status: 'pending', action_source: result.actionSource,
      event_time: sale.createdAt, value: result.value, last_error: null, available_at: now.toISOString(),
    })
  }
  return { preview, toInsert, toRevive }
}

export async function previewHistory(store: MetaCapiStore, companyId: number, now = new Date()): Promise<Preview> {
  return (await analyzeHistory(store, companyId, now)).preview
}

/** Idempotente: a unicidade por venda no banco absorve cliques repetidos ou simultâneos. */
export async function enqueueHistory(store: MetaCapiStore, companyId: number, now = new Date()) {
  const { preview, toInsert, toRevive } = await analyzeHistory(store, companyId, now)
  let enqueued = toInsert.length ? await store.insertIgnore(toInsert) : 0
  if (toRevive.length) {
    await store.update(companyId, toRevive, {
      status: 'pending', source: 'history', attempts: 0, last_error: null, available_at: now.toISOString(),
    })
    enqueued += toRevive.length
  }
  return { enqueued, preview }
}

// ─── Automático ──────────────────────────────────────────────────────────────

/**
 * Enfileira as vendas novas. Lê a própria tabela de vendas (não a fila de
 * eventos antiga), então cobre qualquer caminho de criação e nada anterior à
 * ativação é alcançado.
 */
export async function enqueueNewSales(store: MetaCapiStore, config: MetaConfig, now = new Date()): Promise<number> {
  if (!config.automationEnabled || !config.activatedAt) return 0
  const from = new Date(Math.max(new Date(config.activatedAt).getTime(), now.getTime() - MAX_LOOKBACK_MS)).toISOString()
  const to = new Date(now.getTime() - AUTO_DELAY_MS).toISOString()
  if (from >= to) return 0

  const [sales, ledger] = await Promise.all([
    store.loadSales(config.companyId, { from, to }),
    store.listLedger(config.companyId),
  ])
  const known = new Set(ledger.map((r) => r.sale_id))
  const rows: NewEvent[] = []
  for (const sale of sales) {
    if (known.has(sale.id)) continue
    const result = classifySale(sale, now)
    // Canais excluídos e vendas canceladas não geram linha; venda direta sem
    // identificação fica registrada como ignorada (pode ser reprocessada).
    if (!result.eligible && !LABEL_SKIP[result.reason]) continue
    rows.push({
      company_id: config.companyId, sale_id: sale.id, event_id: buildEventId(config.companyId, sale.id),
      source: 'auto', status: result.eligible ? 'pending' : 'skipped', action_source: result.actionSource,
      event_time: sale.createdAt, value: result.value,
      last_error: result.eligible ? null : LABEL_SKIP[result.reason]!, available_at: now.toISOString(),
    })
  }
  return rows.length ? store.insertIgnore(rows) : 0
}

// ─── Envio ───────────────────────────────────────────────────────────────────

export interface CycleResult {
  claimed: number
  sent: number
  skipped: number
  retried: number
  failed: number
  authError: string | null
}

export type Sender = (events: MetaEvent[], testEventCode?: string | null) => Promise<MetaResult<SendResponse>>

export const graphSender = (config: MetaConfig): Sender =>
  (events, testEventCode) => sendEvents(config.datasetId, config.token, events, testEventCode)

interface Ready { row: LedgerRow; event: MetaEvent; value: number }

export async function processQueue(
  store: MetaCapiStore,
  config: MetaConfig,
  send: Sender,
  workerId: string,
  now = new Date(),
): Promise<CycleResult> {
  const result: CycleResult = { claimed: 0, sent: 0, skipped: 0, retried: 0, failed: 0, authError: null }
  const sources: EventSource[] = config.automationEnabled ? ['auto', 'history', 'test'] : ['history', 'test']
  const rows = await store.claim(config.companyId, sources, CLAIM_LIMIT, workerId)
  result.claimed = rows.length
  if (!rows.length) return result

  // Relê a venda: pode ter sido cancelada ou alterada depois de enfileirada.
  const sales = await store.loadSales(config.companyId, { ids: rows.map((r) => r.sale_id) })
  const byId = new Map(sales.map((s) => [s.id, s]))
  const ready: Ready[] = []

  for (const row of rows) {
    const sale = byId.get(row.sale_id)
    const check = sale ? classifySale(sale, now) : null
    if (!sale || !check || !check.eligible) {
      const reason = check && !check.eligible ? check.reason : null
      await store.update(config.companyId, [row.id], {
        status: reason === 'too_old' ? 'too_old' : 'skipped',
        last_error: reason ? `Não enviada: ${reason}` : 'Venda não encontrada.',
        locked_at: null, locked_by: null,
      })
      result.skipped++
      continue
    }
    ready.push({ row, value: check.value, event: buildPurchaseEvent(sale, check.actionSource, check.value) })
  }

  // Eventos recentes e antigos em lotes separados: a Meta recusa a requisição
  // inteira se um evento estiver fora do prazo.
  const recentLimit = Math.floor(now.getTime() / 1000) - 7 * 86_400
  const groups = [
    ready.filter((r) => r.event.event_time > recentLimit),
    ready.filter((r) => r.event.event_time <= recentLimit),
  ]
  const queue: Ready[][] = []
  for (const group of groups) {
    for (let i = 0; i < group.length; i += CHUNK) queue.push(group.slice(i, i + CHUNK))
  }

  const markSent = async (items: Ready[], trace: string | undefined) => {
    for (const item of items) {
      await store.update(config.companyId, [item.row.id], {
        status: 'sent', sent_at: now.toISOString(), value: item.value, action_source: item.event.action_source,
        fbtrace_id: trace ?? null, last_error: null, locked_at: null, locked_by: null,
      })
    }
    result.sent += items.length
  }

  const retryLater = async (items: Ready[], message: string) => {
    for (const { row } of items) {
      const exhausted = row.attempts >= MAX_ATTEMPTS
      const delay = RETRY_DELAYS_MIN[Math.min(row.attempts - 1, RETRY_DELAYS_MIN.length - 1)] ?? 1
      await store.update(config.companyId, [row.id], {
        status: exhausted ? 'failed' : 'pending',
        available_at: new Date(now.getTime() + delay * 60_000).toISOString(),
        last_error: message, locked_at: null, locked_by: null,
      })
      if (exhausted) result.failed++
      else result.retried++
    }
  }

  while (queue.length) {
    const chunk = queue.shift()!
    const response = await send(chunk.map((c) => c.event))

    if (response.ok) {
      if (response.data.events_received >= chunk.length) await markSent(chunk, response.data.fbtrace_id)
      else await retryLater(chunk, `A Meta confirmou ${response.data.events_received} de ${chunk.length} eventos.`)
    } else if (response.kind === 'auth') {
      // Token/permissão: devolve tudo à fila sem gastar tentativa e para.
      result.authError = response.message
      for (const item of [chunk, ...queue].flat()) {
        await store.update(config.companyId, [item.row.id], {
          status: 'pending', attempts: item.row.attempts - 1, last_error: response.message,
          locked_at: null, locked_by: null,
        })
      }
      break
    } else if (response.kind === 'transient') {
      await retryLater(chunk, response.message)
    } else if (chunk.length > 1) {
      // Um evento ruim não pode derrubar o lote: reenvia um a um.
      queue.unshift(...chunk.map((c) => [c]))
    } else {
      await store.update(config.companyId, [chunk[0].row.id], {
        status: 'failed', last_error: response.message, locked_at: null, locked_by: null,
      })
      result.failed++
    }
  }
  return result
}

// ─── Reprocessamento e teste ─────────────────────────────────────────────────

/** Devolve falhas e ignoradas à fila; a elegibilidade é reavaliada no envio. */
export async function retryFailed(store: MetaCapiStore, companyId: number, now = new Date()): Promise<number> {
  const ids = (await store.listLedger(companyId))
    .filter((r) => r.status === 'failed' || r.status === 'skipped')
    .map((r) => r.id)
  if (ids.length) {
    await store.update(companyId, ids, {
      status: 'pending', source: 'history', attempts: 0, last_error: null, available_at: now.toISOString(),
    })
  }
  return ids.length
}

/**
 * Envia a venda elegível mais recente com o código de teste da Meta. A Meta NÃO
 * descarta eventos de teste, então a venda é real e fica marcada como enviada.
 */
export async function sendTestEvent(
  store: MetaCapiStore,
  config: MetaConfig,
  send: Sender,
  testEventCode: string,
  now = new Date(),
): Promise<{ ok: boolean; message: string }> {
  const [sales, ledger] = await Promise.all([store.loadSales(config.companyId), store.listLedger(config.companyId)])
  const known = new Set(ledger.map((r) => r.sale_id))
  const candidate = sales
    .filter((s) => !known.has(s.id))
    .map((sale) => ({ sale, check: classifySale(sale, now) }))
    .filter((c) => c.check.eligible)
    .sort((a, b) => b.sale.createdAt.localeCompare(a.sale.createdAt))[0]
  if (!candidate) return { ok: false, message: 'Nenhuma venda elegível ainda não enviada.' }

  const { sale, check } = candidate
  // Reserva a venda antes de enviar ('processing' não é reivindicável).
  const inserted = await store.insertIgnore([{
    company_id: config.companyId, sale_id: sale.id, event_id: buildEventId(config.companyId, sale.id),
    source: 'test', status: 'skipped', action_source: check.actionSource, event_time: sale.createdAt,
    value: check.value, last_error: 'Teste em andamento.', available_at: now.toISOString(),
  }])
  if (!inserted) return { ok: false, message: 'Esta venda acabou de ser enfileirada. Tente novamente.' }
  const row = (await store.listLedger(config.companyId)).find((r) => r.sale_id === sale.id)!

  const response = await send([buildPurchaseEvent(sale, check.actionSource, check.value)], testEventCode)
  if (!response.ok) {
    await store.update(config.companyId, [row.id], { status: 'failed', last_error: response.message })
    return { ok: false, message: response.message }
  }
  await store.update(config.companyId, [row.id], {
    status: 'sent', attempts: 1, sent_at: now.toISOString(), last_error: null,
    fbtrace_id: response.data.fbtrace_id ?? null,
  })
  return { ok: true, message: `Venda ${sale.saleNumber} enviada com o código de teste.` }
}
