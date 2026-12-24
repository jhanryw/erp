import { describe, expect, it, vi } from 'vitest'
import { archiveForeignListings, stampListingOwner, type AccountListing, type AccountSwitchRepo } from './accountSwitch.service'
import { isForeignListing } from './accountIdentity'
import { runOrderRecovery, type OrderRecoveryRepo, type RecoveryIntegration, type RecoveryState } from './orderRecovery.service'
import { syncListing } from './listings.service'
import { runStockChannelFanout } from './stockFanout.service'

const TEST_SELLER = '3712586716'
const REAL_SELLER = '3286749775'

function accountRepo(rows: AccountListing[]) {
  const updates: number[] = []
  const repo: AccountSwitchRepo = {
    listPublished: async () => rows.filter((r) => r.external_listing_id),
    update: async (_c, id, patch) => { updates.push(id); Object.assign(rows.find((r) => r.id === id)!, patch) },
  }
  return { repo, updates }
}

const row = (id: number, external: string | null, status = 'active'): AccountListing =>
  ({ id, local_status: status, external_listing_id: external, external_ids: {}, metadata: {} })

describe('troca de conta TEST → real', () => {
  it('arquiva só os publicados da conta anterior, preserva rascunhos e desfaz ao voltar', async () => {
    const rows = [row(1, 'MLB1'), row(2, 'MLB2', 'paused'), row(3, null, 'draft')]
    const { repo, updates } = accountRepo(rows)
    await stampListingOwner(1, 5, TEST_SELLER, repo)
    expect(await archiveForeignListings(1, 5, REAL_SELLER, repo)).toEqual({ archived: 2, restored: 0 })
    expect(rows.map((r) => r.local_status)).toEqual(['closed', 'closed', 'draft'])
    expect(rows[0].external_listing_id).toBe('MLB1')
    expect(updates).not.toContain(3)
    expect(await archiveForeignListings(1, 5, TEST_SELLER, repo)).toEqual({ archived: 0, restored: 2 })
    expect(rows.map((r) => r.local_status)).toEqual(['active', 'paused', 'draft'])
  })

  it('mesma conta reconectada não muda nada', async () => {
    const rows = [row(1, 'MLB1')]
    const { repo } = accountRepo(rows)
    await stampListingOwner(1, 5, REAL_SELLER, repo)
    expect(await archiveForeignListings(1, 5, REAL_SELLER, repo)).toEqual({ archived: 0, restored: 0 })
  })

  it('anúncio de outra conta não é sincronizado nem toca o canal', async () => {
    const listing = { id: 1, company_id: 1, integration_id: 5, provider: 'mercadolivre', external_listing_id: 'MLB1', local_status: 'active', external_ids: { seller_id: TEST_SELLER } }
    const adapter = { updateQuantity: vi.fn() }
    await expect(syncListing(1, 1, {
      repo: { get: async () => listing, update: vi.fn() } as never,
      resolveChannel: async () => ({ provider: 'mercadolivre', integrationId: 5, companyId: 1, sellerId: REAL_SELLER, isTestAccount: true }) as never,
      adapterFor: () => adapter as never,
      source: {} as never,
      availability: async () => new Map(),
    })).rejects.toMatchObject({ code: 'not_connected' })
    expect(adapter.updateQuantity).not.toHaveBeenCalled()
    expect(isForeignListing(listing, { integrationId: 5, sellerId: TEST_SELLER })).toBe(false)
  })
})

describe('recuperação de pedidos sem webhook', () => {
  const START = '2026-12-24T12:00:00.000Z'

  function world(orders: Array<{ id: number; date_created: string; last_updated: string }>, state: RecoveryState | null = null) {
    const integration: RecoveryIntegration = { id: 5, company_id: 1, external_account_id: REAL_SELLER, state }
    const known = new Map<string, string>()
    const queued: string[] = []
    const repo: OrderRecoveryRepo = {
      listIntegrations: async () => [integration],
      saveState: async (_c, _i, s) => { integration.state = s },
      knownOrders: async () => known,
    }
    const search = vi.fn(async (_i: RecoveryIntegration, q: { from: string; to: string; offset: number; limit: number; status?: 'cancelled' }) => {
      const hit = orders.filter((o) => o.last_updated >= q.from && o.last_updated <= q.to)
      return { total: hit.length, results: hit.slice(q.offset, q.offset + q.limit) }
    })
    const inbound = { enqueue: vi.fn(async (e: { dedupKey: string }) => { queued.push(e.dedupKey); return { result: 'queued' } }) }
    const run = (at: string, env: Record<string, string> = {}) =>
      runOrderRecovery({ repo, inbound, search, now: () => new Date(at), env: { MERCADOLIVRE_ORDERS_SINCE: START, ...env } })
    return { integration, known, queued, search, inbound, run, orders }
  }

  const order = (id: number, at: string) => ({ id, date_created: at, last_updated: at })

  it('não avança o marcador com página incompleta ou pedido repetido', async () => {
    for (const second of [[], 'repetida'] as const) {
      const w = world(Array.from({ length: 60 }, (_, n) => order(100 + n, '2026-12-24T13:00:00.000Z')))
      w.search.mockImplementation(async (_i, q) => ({ total: 60, results: q.offset === 0 ? w.orders.slice(0, 50) : second === 'repetida' ? w.orders.slice(0, 10) : [] }))
      const r = await w.run('2026-12-24T18:00:00.000Z')
      expect(r.errors[0]).toContain('leitura incompleta')
      expect(w.integration.state?.cursor).toBe(START)
    }
  })

  it('não avança o marcador se o pedido não pôde ser enfileirado; resultado vazio avança', async () => {
    const w = world([order(10, '2026-12-24T13:00:00.000Z')])
    w.inbound.enqueue.mockResolvedValueOnce({ result: 'unknown_account' })
    expect((await w.run('2026-12-24T18:00:00.000Z')).errors).toHaveLength(1)
    expect(w.integration.state).toBeNull()
    const empty = world([])
    await empty.run('2026-12-24T18:00:00.000Z')
    expect(empty.integration.state?.cursor).toBe('2026-12-24T18:00:00.000Z')
  })

  it('enfileira o pedido perdido, avança o marcador e não repete o que já foi importado', async () => {
    const w = world([order(10, '2026-12-24T13:00:00.000Z')])
    expect((await w.run('2026-12-24T18:00:00.000Z')).enqueued).toBe(1)
    expect(w.queued).toEqual(['orders_v2:/orders/10'])
    expect(w.integration.state?.cursor).toBe('2026-12-24T18:00:00.000Z')
    w.known.set('10', '2026-12-24T13:00:00.000Z')
    w.integration.state = { ...w.integration.state!, cursor: '2026-12-24T13:30:00.000Z' }
    expect((await w.run('2026-12-24T18:20:00.000Z')).enqueued).toBe(0)
  })

  it('cancelamento posterior volta para a fila', async () => {
    const w = world([order(10, '2026-12-24T13:00:00.000Z')])
    w.known.set('10', '2026-12-24T13:00:00.000Z')
    w.orders[0].last_updated = '2026-12-24T17:00:00.000Z'
    expect((await w.run('2026-12-24T18:00:00.000Z')).enqueued).toBe(1)
  })

  it('pede os cancelados à parte e recupera o que a busca geral omite', async () => {
    const w = world([])
    w.search.mockImplementation(async (_i, q) => (q.status === 'cancelled'
      ? { total: 1, results: [order(77, '2026-12-24T13:00:00.000Z')] }
      : { total: 0, results: [] }))
    expect((await w.run('2026-12-24T18:00:00.000Z')).enqueued).toBe(1)
    expect(w.queued).toEqual(['orders_v2:/orders/77'])
  })

  it('não importa pedido anterior ao início da operação', async () => {
    const w = world([{ id: 9, date_created: '2026-12-20T10:00:00.000Z', last_updated: '2026-12-24T13:00:00.000Z' }])
    expect((await w.run('2026-12-24T18:00:00.000Z')).enqueued).toBe(0)
  })

  it('pagina, respeita o intervalo e não avança o marcador quando a API falha', async () => {
    const w = world(Array.from({ length: 120 }, (_, n) => order(100 + n, '2026-12-24T13:00:00.000Z')))
    expect((await w.run('2026-12-24T18:00:00.000Z')).enqueued).toBe(120)
    expect((await w.run('2026-12-24T18:05:00.000Z')).skipped).toBe(1)
    w.search.mockRejectedValueOnce(new Error('rate_limited'))
    const r = await w.run('2026-12-24T19:00:00.000Z')
    expect(r.errors).toHaveLength(1)
    expect(w.integration.state?.cursor).toBe('2026-12-24T18:00:00.000Z')
  })

  it('sem data configurada começa no primeiro ciclo; conta nova ignora o marcador antigo', async () => {
    const w = world([order(10, '2026-12-24T13:00:00.000Z')], { seller_id: TEST_SELLER, start_at: START, cursor: START, last_run_at: START })
    const r = await w.run('2026-12-24T18:00:00.000Z', { MERCADOLIVRE_ORDERS_SINCE: '' })
    expect(r.enqueued).toBe(0)
    expect(w.integration.state).toMatchObject({ seller_id: REAL_SELLER, start_at: '2026-12-24T18:00:00.000Z' })
  })
})

describe('corte da fila histórica para a Nuvemshop', () => {
  const run = async (env: Record<string, string>) => {
    const pushNuvemshop = vi.fn(async () => {})
    const result = await runStockChannelFanout('t', 10, {
      processAvailability: async () => ({ ok: true, changedVariationIds: [1, 2, 3] }),
      pushNuvemshop, changedSince: async () => [3], listPending: async () => [], env,
    })
    return { pushNuvemshop, result }
  }

  it('sem corte mantém o comportamento atual', async () => {
    expect((await run({})).pushNuvemshop).toHaveBeenCalledWith([1, 2, 3])
  })
  it('com corte envia só o que mudou depois dele', async () => {
    expect((await run({ STOCK_FANOUT_NUVEMSHOP_SINCE: '2026-12-24T00:00:00Z' })).pushNuvemshop).toHaveBeenCalledWith([3])
  })
  it('data inválida não envia nada', async () => {
    const r = await run({ STOCK_FANOUT_NUVEMSHOP_SINCE: 'ontem' })
    expect(r.pushNuvemshop).not.toHaveBeenCalled()
    expect(r.result.errors[0]).toContain('inválida')
  })
})
