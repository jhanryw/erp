import { beforeEach, describe, expect, it } from 'vitest'
import type { SaleRecord } from '@/lib/meta-capi/eligibility'
import type { MetaEvent } from '@/lib/meta-capi/payload'
import {
  enqueueHistory, enqueueNewSales, MAX_ATTEMPTS, previewHistory, processQueue, retryFailed, sendTestEvent,
  type EventPatch, type EventSource, type MetaCapiStore, type MetaConfig, type NewEvent, type Sender,
} from './engine'

const NOW = new Date('2026-12-30T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
const HOUR = 3_600_000
const DAY = 24 * HOUR
const later = (ms: number) => new Date(NOW.getTime() + ms)

function sale(id: number, patch: Partial<SaleRecord> = {}): SaleRecord {
  return {
    id, companyId: 1, saleNumber: `SNT-${id}`, status: 'paid', total: 100, paymentMethod: 'pix', salesChannel: 'pos',
    saleOrigin: 'store', notes: null, createdAt: ago(2 * HOUR), deliveryMode: 'pickup', hasNuvemshopOrder: false,
    payments: [{ method: 'pix', netAmount: 100 }], refundedAmount: 0,
    customer: { id, name: 'Ana Lima', cpf: null, phone: '84991234567', email: null, city: null, state: null, zip: null, isAnonymous: false },
    ...patch,
  }
}

type Row = NewEvent & { id: number; attempts: number; sent_at?: string | null; fbtrace_id?: string | null }

class FakeStore implements MetaCapiStore {
  rows: Row[] = []
  private seq = 0
  constructor(public sales: SaleRecord[]) {}
  async loadSales(_c: number, f: { from?: string; to?: string; ids?: number[] } = {}) {
    return this.sales.filter((s) =>
      (!f.ids || f.ids.includes(s.id)) && (!f.from || s.createdAt >= f.from) && (!f.to || s.createdAt <= f.to))
  }
  async listLedger() { return this.rows.map((r) => ({ ...r })) }
  async insertIgnore(rows: NewEvent[]) {
    let n = 0
    for (const r of rows) {
      if (this.rows.some((x) => x.sale_id === r.sale_id)) continue
      this.rows.push({ ...r, id: ++this.seq, attempts: 0 }); n++
    }
    return n
  }
  async claim(_c: number, sources: EventSource[], limit: number, _w: string) {
    const now = this.clock.toISOString()
    const picked = this.rows.filter((r) => r.status === 'pending' && sources.includes(r.source) && r.available_at <= now).slice(0, limit)
    for (const r of picked) { r.status = 'processing'; r.attempts++ }
    return picked.map((r) => ({ ...r }))
  }
  async update(_c: number, ids: number[], patch: EventPatch) {
    for (const r of this.rows) if (ids.includes(r.id)) Object.assign(r, patch)
  }
  clock = NOW
}

const config: MetaConfig = { companyId: 1, datasetId: '1', token: 't', automationEnabled: true, activatedAt: ago(10 * DAY) }

let sent: MetaEvent[][]
const accept: Sender = async (events) => { sent.push(events); return { ok: true, data: { events_received: events.length, fbtrace_id: 'tr' } } }
const failWith = (kind: 'transient' | 'auth' | 'permanent'): Sender => async (events) => { sent.push(events); return { ok: false, kind, message: `erro ${kind}` } }
const flat = () => sent.flat()
const run = (store: FakeStore, send: Sender = accept, at = NOW, cfg = config) => { store.clock = at; return processQueue(store, cfg, send, 'w', at) }

beforeEach(() => { sent = [] })

describe('histórico', () => {
  const sales = () => [
    sale(1), sale(2, { createdAt: ago(30 * DAY) }), sale(3, { salesChannel: 'mercadolivre' }),
    sale(4, { status: 'cancelled' }), sale(5, { customer: null }), sale(6, { createdAt: ago(100 * DAY) }),
  ]

  it('prévia conta elegíveis, excluídas, valores e período sem gravar nada', async () => {
    const store = new FakeStore(sales())
    const p = await previewHistory(store, 1, NOW)
    expect(p).toMatchObject({ found: 6, eligible: 2, eligibleValue: 200, alreadySent: 0, periodFrom: ago(30 * DAY), periodTo: ago(2 * HOUR) })
    expect(p.excluded).toMatchObject({ marketplace: 1, cancelled: 1, insufficient_data: 1, too_old: 1 })
    expect(store.rows).toHaveLength(0)
  })

  it('envia só as elegíveis, com a data original, e não repete', async () => {
    const store = new FakeStore(sales())
    expect((await enqueueHistory(store, 1, NOW)).enqueued).toBe(2)
    await run(store)
    expect(flat().map((e) => e.event_id).sort()).toEqual(['erp:1:sale:1', 'erp:1:sale:2'])
    expect(flat().find((e) => e.event_id.endsWith(':2'))!.event_time).toBe(Math.floor(Date.parse(ago(30 * DAY)) / 1000))
    expect((await enqueueHistory(store, 1, NOW)).enqueued).toBe(0)
    await run(store)
    expect(flat()).toHaveLength(2)
    expect(await previewHistory(store, 1, NOW)).toMatchObject({ eligible: 0, alreadySent: 2 })
  })

  it('cliques simultâneos não duplicam', async () => {
    const store = new FakeStore(sales())
    const [a, b] = await Promise.all([enqueueHistory(store, 1, NOW), enqueueHistory(store, 1, NOW)])
    expect(a.enqueued + b.enqueued).toBe(2)
    await Promise.all([run(store), run(store)])
    expect(flat()).toHaveLength(2)
  })

  it('separa recentes de antigas em requisições diferentes', async () => {
    const store = new FakeStore([sale(1), sale(2, { createdAt: ago(30 * DAY) })])
    await enqueueHistory(store, 1, NOW)
    await run(store)
    expect(sent.map((c) => c.length)).toEqual([1, 1])
  })

  it('interrupção no meio: o que sobrou é enviado no ciclo seguinte, em lotes', async () => {
    const store = new FakeStore(Array.from({ length: 620 }, (_, i) => sale(i + 1)))
    await enqueueHistory(store, 1, NOW)
    await run(store)
    expect(flat()).toHaveLength(500)
    await run(store)
    expect(flat()).toHaveLength(620)
    expect(Math.max(...sent.map((c) => c.length))).toBe(100)
  })
})

describe('automático', () => {
  it('só vendas criadas depois da ativação e após a carência de 1 h', async () => {
    const store = new FakeStore([
      sale(1, { createdAt: ago(20 * DAY) }), sale(2, { createdAt: ago(2 * HOUR) }), sale(3, { createdAt: ago(10 * 60_000) }),
    ])
    expect(await enqueueNewSales(store, config, NOW)).toBe(1)
    expect(store.rows.map((r) => r.sale_id)).toEqual([2])
    expect(await enqueueNewSales(store, config, later(HOUR))).toBe(1)
    expect(store.rows.map((r) => r.sale_id).sort()).toEqual([2, 3])
  })

  it('desligada não enfileira nem envia os automáticos já na fila', async () => {
    const store = new FakeStore([sale(1)])
    const off = { ...config, automationEnabled: false }
    expect(await enqueueNewSales(store, off, NOW)).toBe(0)
    await enqueueNewSales(store, config, NOW)
    await run(store, accept, NOW, off)
    expect(flat()).toHaveLength(0)
  })

  it('canal excluído não gera linha; sem identificação fica registrada como ignorada', async () => {
    const store = new FakeStore([sale(1, { salesChannel: 'nuvemshop' }), sale(2, { customer: null })])
    await enqueueNewSales(store, config, NOW)
    expect(store.rows).toMatchObject([{ sale_id: 2, status: 'skipped' }])
    await run(store)
    expect(flat()).toHaveLength(0)
  })

  it('usa a mesma linha do histórico: nada é enviado duas vezes', async () => {
    const store = new FakeStore([sale(1), sale(2)])
    await enqueueHistory(store, 1, NOW)
    expect(await enqueueNewSales(store, config, NOW)).toBe(0)
    await run(store)
    expect(await enqueueNewSales(store, config, NOW)).toBe(0)
    await run(store)
    expect(flat()).toHaveLength(2)
  })

  it('vendas simultâneas geram um evento cada', async () => {
    const store = new FakeStore([sale(1), sale(2), sale(3)])
    await Promise.all([enqueueNewSales(store, config, NOW), enqueueNewSales(store, config, NOW)])
    await run(store)
    expect(new Set(flat().map((e) => e.event_id)).size).toBe(3)
    expect(flat()).toHaveLength(3)
  })

  it('cancelada depois de enfileirada não é enviada; valor alterado é o atual', async () => {
    const store = new FakeStore([sale(1), sale(2)])
    await enqueueNewSales(store, config, NOW)
    store.sales[0].status = 'cancelled'
    store.sales[1].payments = [{ method: 'pix', netAmount: 80 }]
    await run(store)
    expect(flat().map((e) => e.custom_data.value)).toEqual([80])
    expect(store.rows).toMatchObject([{ status: 'skipped' }, { status: 'sent', value: 80 }])
  })
})

describe('falhas', () => {
  const queued = async (n = 1) => {
    const store = new FakeStore(Array.from({ length: n }, (_, i) => sale(i + 1)))
    await enqueueHistory(store, 1, NOW)
    return store
  }

  it('falha temporária / rate limit: espera e tenta de novo, sem duplicar', async () => {
    const store = await queued()
    expect(await run(store, failWith('transient'))).toMatchObject({ retried: 1 })
    expect(await run(store)).toMatchObject({ claimed: 0 }) // ainda em espera
    expect(await run(store, accept, later(2 * 60_000))).toMatchObject({ sent: 1 })
    expect(store.rows[0]).toMatchObject({ status: 'sent', attempts: 2 })
  })

  it(`desiste após ${MAX_ATTEMPTS} tentativas e permite reprocessar`, async () => {
    const store = await queued()
    for (let i = 1; i <= MAX_ATTEMPTS; i++) await run(store, failWith('transient'), later(i * DAY))
    expect(store.rows[0].status).toBe('failed')
    expect(await retryFailed(store, 1, later(8 * DAY))).toBe(1)
    await run(store, accept, later(8 * DAY))
    expect(store.rows[0].status).toBe('sent')
  })

  it('token inválido: para, não gasta tentativa e mantém na fila', async () => {
    const store = await queued(150)
    const r = await run(store, failWith('auth'))
    expect(r.authError).toBe('erro auth')
    expect(sent).toHaveLength(1)
    expect(store.rows.every((x) => x.status === 'pending' && x.attempts === 0)).toBe(true)
  })

  it('um evento recusado não derruba o lote', async () => {
    const store = await queued(3)
    const picky: Sender = async (events) => events.some((e) => e.event_id.endsWith(':2'))
      ? { ok: false, kind: 'permanent', message: 'inválido' }
      : accept(events)
    expect(await run(store, picky)).toMatchObject({ sent: 2, failed: 1 })
    expect(store.rows.map((r) => r.status)).toEqual(['sent', 'failed', 'sent'])
  })

  it('confirmação parcial da Meta não marca como enviado', async () => {
    const store = await queued(2)
    expect(await run(store, async () => ({ ok: true, data: { events_received: 1 } }))).toMatchObject({ sent: 0, retried: 2 })
  })

  it('venda que passou do prazo na fila vira "fora do prazo"', async () => {
    const store = await queued()
    await run(store, accept, later(70 * DAY))
    expect(store.rows[0].status).toBe('too_old')
    expect(flat()).toHaveLength(0)
  })
})

describe('evento de teste', () => {
  it('envia a venda elegível mais recente com o código e não reenvia depois', async () => {
    const store = new FakeStore([sale(1, { createdAt: ago(3 * DAY) }), sale(2)])
    let code: string | null | undefined
    const r = await sendTestEvent(store, config, async (e, c) => { code = c; return accept(e) }, 'TEST9', NOW)
    expect(r.ok).toBe(true)
    expect(code).toBe('TEST9')
    expect(flat()[0].event_id).toBe('erp:1:sale:2')
    await enqueueHistory(store, 1, NOW)
    await run(store)
    expect(flat().map((e) => e.event_id)).toEqual(['erp:1:sale:2', 'erp:1:sale:1'])
  })
})
