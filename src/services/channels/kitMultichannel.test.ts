// O MESMO kit em canais diferentes, só pelo contrato genérico (ChannelAdapter):
// a quantidade vem da camada central; o canal não participa de composição.
import { describe, expect, it, vi } from 'vitest'
import { syncListing, type ListingRow, type ListingsServiceDeps } from './listings.service'
import { MemoryRepo } from './memoryListingsRepo.testutil'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }))

const KIT_PRODUCT = 50
const KIT_VARIATION = 500
const PROVIDERS = ['mercadolivre', 'shopee', 'amazon', 'tiktok_shop']

function setup() {
  const repo = new MemoryRepo()
  repo.rows = PROVIDERS.map((provider, i) => ({
    id: i + 1, company_id: 1, integration_id: i + 1, provider, product_id: KIT_PRODUCT, product_variation_id: KIT_VARIATION,
    seller_sku: 'KIT', offer_key: null, external_listing_id: `${provider}-1`, external_variant_id: null, external_product_id: null,
    external_ids: {}, local_status: provider === 'shopee' ? 'paused' : 'active', channel_price: 30, metadata: {},
    max_quantity: provider === 'amazon' ? 1 : null,
  }) as unknown as ListingRow & { publish_attempt_id: null })
  let available = 3
  const calls: string[] = []
  const snapshot = { externalStatus: 'active', externalSubStatus: [], externalIds: {}, warnings: [], price: 30 }
  const deps = {
    repo,
    resolveChannel: async (_c: number, target?: { provider: string; integrationId: number }) => ({
      provider: target?.provider ?? 'mercadolivre', integrationId: target?.integrationId ?? 1, companyId: 1, isTestAccount: true,
    }),
    adapterFor: (ctx: { provider: string }) => ({
      fetchListing: async () => snapshot,
      updateQuantity: async (_ref: unknown, q: number) => { calls.push(`${ctx.provider}:${q}`); return snapshot },
      pauseListing: async () => { calls.push(`${ctx.provider}:pause`); return snapshot },
      activateListing: async () => { calls.push(`${ctx.provider}:activate`); return snapshot },
    }),
    source: { loadProduct: async () => ({ id: KIT_PRODUCT, active: true, basePrice: 30, variations: [{ id: KIT_VARIATION, active: true }] }) },
    availability: async () => new Map([[KIT_VARIATION, { sellable_quantity: available, manual_enabled: true }]]),
  } as unknown as ListingsServiceDeps
  const sync = async () => {
    calls.length = 0
    process.env.SHOPEE_LISTINGS_ALLOW_PUBLISH = 'true'
    for (const r of repo.rows) await syncListing(1, r.id, deps, { quantityOnly: true })
    return [...calls]
  }
  return { sync, repo, setAvailable: (n: number) => { available = n } }
}

describe('um kit em vários canais', () => {
  it('cada canal recebe a mesma disponibilidade central; o limite é só daquela oferta', async () => {
    const t = setup()
    expect(await t.sync()).toEqual(['mercadolivre:3', 'shopee:3', 'amazon:1', 'tiktok_shop:3'])
  })

  it('zera e volta com o estoque, sem pausar nem reativar (pausa manual preservada)', async () => {
    const t = setup()
    t.setAvailable(0)
    expect(await t.sync()).toEqual(PROVIDERS.map((p) => `${p}:0`))
    t.setAvailable(5)
    expect(await t.sync()).toEqual(['mercadolivre:5', 'shopee:5', 'amazon:1', 'tiktok_shop:5'])
    expect(t.repo.rows.map((r) => r.synced_quantity)).toEqual([5, 5, 1, 5])
  })
})
