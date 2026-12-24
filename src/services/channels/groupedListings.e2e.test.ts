/**
 * Integração de ponta a ponta: publicação agrupada → pedido do canal → baixa
 * física → recálculo dos kits dependentes, com os serviços e RPCs REAIS.
 * Só o Mercado Livre é simulado.
 *
 * Só roda com um banco DESCARTÁVEL atrás de PostgREST (nunca produção):
 *   E2E_SUPABASE_URL=http://localhost:54399 E2E_SERVICE_ROLE_KEY=... \
 *   E2E_DATABASE_URL=postgres://127.0.0.1:55439/postgres npx vitest run groupedListings.e2e
 * Pré-requisito: empresa 'homolog-local' com a família de teste (5 cores × P/M).
 */
import { execFileSync } from 'node:child_process'
import { describe, it, expect, beforeAll } from 'vitest'
import { createAdminClient } from '@/lib/supabase/admin'
import { encryptSecret } from '@/lib/security/secretCipher'
import { setMercadoLivreLogSink } from '@/lib/integrations/mercadolivre/log'
import { setTestCipherEnv } from '@/lib/integrations/mercadolivre/fakeMercadoLivre.testutil'
import { FakeMlMarket } from '@/lib/integrations/mercadolivre/fakeMlMarket.testutil'
import { orderFixture } from '@/lib/integrations/mercadolivre/mlOrders.testutil'
import { emptyConfig, type GroupConfig, type GroupModality, type GroupMode } from '@/lib/channels/grouping'
import { getVariationAvailability } from '@/services/inventory/availability.service'
import { generateKitMatrix, previewKitMatrix, loadFamilyCatalog } from '@/services/catalog/familyCatalog.service'
import { getListingGroup, publishListingGroup, saveListingGroup } from './listingGroups.service'
import { processMercadoLivreOrder } from './channelOrders.service'
import { runStockChannelFanout } from './stockFanout.service'

const URL_ = process.env.E2E_SUPABASE_URL
const local = (u: string | undefined) => !!u && /\/\/(localhost|127\.0\.0\.1)[:/]/.test(u)
const USER = '11111111-1111-4111-8111-111111111111'

describe.skipIf(!local(URL_) || !local(process.env.E2E_DATABASE_URL))('agrupado → pedido → estoque (banco descartável)', () => {
  const api = new FakeMlMarket()
  let admin: any
  let company: number
  let integration: number
  let family: number
  let session: { companyId: number; userId: string }
  let orderSeq = 3_000_000

  const sql = (q: string) => execFileSync('psql', [process.env.E2E_DATABASE_URL!, '-X', '-Atc', q], { encoding: 'utf8' }).trim()
  /** Saldo físico por SKU de componente. */
  const stock = () => Object.fromEntries(sql(
    `select pv.sku_variation, sum(sb.quantity) from stock_balances sb join product_variations pv on pv.id=sb.product_variation_id where pv.sku_variation like 'IL-%' group by 1 order by 1`,
  ).split('\n').map((l) => { const [k, v] = l.split('|'); return [k, Number(v)] }))
  const costs = () => sql(`select md5(string_agg(t::text, ',' order by t::text)) from (select id, base_cost, base_price from products) t`)
  const delta = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => [k, b[k] - a[k]]))

  beforeAll(async () => {
    setTestCipherEnv()
    Object.assign(process.env, {
      NEXT_PUBLIC_SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: process.env.E2E_SERVICE_ROLE_KEY,
      MERCADOLIVRE_CLIENT_ID: 'APPID123', MERCADOLIVRE_CLIENT_SECRET: 'local-fake',
      MERCADOLIVRE_REDIRECT_URI: 'http://localhost/callback', MERCADOLIVRE_API_URL: 'https://api.mercadolibre.com',
    })
    const real = globalThis.fetch
    api.groupByFamilyName = true
    // Nada sai para o Mercado Livre real: o host é atendido pelo simulador.
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input instanceof Request ? input.url : input)
      return u.startsWith('https://api.mercadolibre.com') ? api.fetch(u, init) : real(input, init)
    }) as typeof fetch
    setMercadoLivreLogSink(() => {})
    admin = createAdminClient()

    company = Number(sql(`select id from companies where slug='homolog-local'`))
    family = Number(sql(`select id from product_color_groups where company_id=${company} limit 1`))
    integration = Number(sql(`select id from company_integrations where company_id=${company} and provider='mercadolivre'`))
    session = { companyId: company, userId: USER }
    const pair = api.issue()
    sql(`delete from channel_listings where company_id=${company}`)
    sql(`update company_integrations set external_account_id='${api.me.id}', status='active', created_by='${USER}',
      credential_expires_at=now()+interval '1 day', settings='{"site_id":"MLB","nickname":"E2E","is_test_user":true}' where id=${integration}`)
    for (const [key, value] of [['access_token', pair.access_token], ['refresh_token', pair.refresh_token]]) {
      const e = encryptSecret(value)
      const { error } = await admin.from('integration_secrets').insert({ integration_id: integration, company_id: company, key, ciphertext: e.ciphertext, key_version: e.keyVersion })
      expect(error).toBeNull()
    }

    // Kits reais pela mesma rotina da tela da família.
    const catalog = await loadFamilyCatalog(company, family)
    if (!catalog.ok) throw new Error(catalog.error)
    const colors = catalog.data.colors
    const id = (name: string) => colors.find((c) => c.name === name)!.id
    const request = {
      sizeIds: catalog.data.sizes.map((s) => s.id!),
      singleColor: { colorIds: colors.map((c) => c.id), quantities: [3] },
      fixed: [{ label: 'Trio', recipe: ['Preta', 'Nude', 'Branca'].map((n) => ({ colorId: id(n), quantity: 1 })) }],
      mixed: { quantities: [3] },
      prices: { '3': 59.9 },
    }
    const plan = await previewKitMatrix(company, family, request)
    if (!plan.ok) throw new Error(plan.error)
    const made = await generateKitMatrix(company, USER, family, request, plan.data.kits.map((k) => k.signature))
    if (!made.ok) throw new Error(made.error)
    expect(made.data.results.filter((r) => r.error)).toEqual([])

    sql(`do $$ declare r record; m bigint; begin
      for r in select id from products where company_id=${company} and product_kind='kit' loop
        insert into media (company_id, storage_key, visibility, mime_type, file_size, created_source, extension, status, original_filename)
        values (${company}, 'e2e/kit-'||r.id||'.jpg', 'public', 'image/jpeg', 100, 'upload', 'jpg', 'ready', 'f.jpg') returning id into m;
        insert into media_usages (media_id, entity_type, entity_id, role, position, company_id) values (m, 'product', r.id::text, 'primary', 0, ${company});
      end loop; end $$;`)
  }, 120_000)

  async function group(modality: GroupModality, mode: GroupMode, familyName: string, pick: (label: string) => boolean, over: Partial<GroupConfig> = {}) {
    const { getListingGroupOptions } = await import('./listingGroups.service')
    const opts = await getListingGroupOptions(company, family)
    const pool = opts.candidates.filter((c) => c.pieces === 3 && c.modality === modality)
    const id = await saveListingGroup(session, {
      familyId: family, name: familyName, modality, pieces: 3, mode,
      config: {
        ...emptyConfig(), category_id: 'MLB1234', family_name: familyName,
        option_keys: [...new Set(pool.filter((c) => pick(c.optionLabel)).map((c) => c.optionKey))],
        size_ids: [...new Set(pool.map((c) => c.sizeId!))],
        common_attributes: [{ id: 'BRAND', value_name: 'Santtorini' }, { id: 'MODEL', value_name: 'IL' }, { id: 'EMPTY_GTIN_REASON', value_id: '17055160' }],
        ...over,
      },
    }, null)
    await publishListingGroup(session, id)
    return getListingGroup(company, id)
  }

  /** Quantidade no canal × disponibilidade calculada pelo ERP, para todos os anúncios vivos. */
  async function assertChannelMatchesStock() {
    const rows = sql(`select product_variation_id, external_listing_id, coalesce(max_quantity::text,'') from channel_listings where company_id=${company} and external_listing_id is not null`)
      .split('\n').map((l) => l.split('|'))
    const av = await getVariationAvailability(company, rows.map((r) => Number(r[0])), 'online_priority')
    if (!av.ok) throw new Error(av.error)
    for (const [variation, listing, cap] of rows) {
      const sellable = av.data.get(Number(variation))!.sellable_quantity
      expect([listing, api.item(listing)!.available_quantity]).toEqual([listing, cap ? Math.min(sellable, Number(cap)) : sellable])
    }
  }

  const order = (listing: string, status: 'paid' | 'cancelled', orderId: number, quantity = 1) => {
    api.orders.set(String(orderId), { ...orderFixture({
      id: orderId, status, total_amount: 59.9 * quantity, paid_amount: 59.9 * quantity, shipping: null, seller: { id: api.me.id }, tags: status === 'paid' ? ['paid'] : [],
      order_items: [{ item: { id: listing, title: 'x', variation_id: null, seller_sku: null }, quantity, unit_price: 59.9, sale_fee: 8, listing_type_id: 'gold_special' }],
      payments: [{ id: orderId, status: status === 'paid' ? 'approved' : 'refunded', payment_type: 'credit_card', payment_method_id: 'visa', installments: 1, transaction_amount: 59.9 * quantity, total_paid_amount: 59.9 * quantity, shipping_cost: 0, marketplace_fee: 8, date_approved: '2026-12-24T10:00:00.000-03:00', currency_id: 'BRL' }],
    }) })
    return processMercadoLivreOrder(company, integration, String(orderId))
  }

  let single: Awaited<ReturnType<typeof group>>
  let sorted: Awaited<ReturnType<typeof group>>

  it('publica: separado por cor, cores escolhidas, fixo e sortido', async () => {
    single = await group('single_color', 'by_option', 'Kit 3 IL', () => true)
    expect(single.partitions).toHaveLength(5)
    expect(single.partitions.map((p) => [p.state, p.total])).toEqual(Array(5).fill(['confirmed', 2]))
    expect(new Set(single.partitions.flatMap((p) => p.externalGroupIds)).size).toBe(5)

    // Cores escolhidas, agrupadas, como OUTRA oferta (Premium) das mesmas variações.
    const custom = await group('single_color', 'grouped', 'Kit 3 IL Selecao', (l) => l === 'Preta' || l === 'Branca', { listing_type_id: 'gold_pro' })
    expect(custom.items).toHaveLength(4)
    expect(custom.partitions).toEqual([expect.objectContaining({ state: 'confirmed', total: 4 })])

    const fixed = await group('fixed', 'grouped', 'Kit 3 IL Trio', () => true)
    sorted = await group('mixed', 'grouped', 'Kit 3 IL Variado', () => true)
    expect([fixed, sorted].map((g) => g.partitions[0].state)).toEqual(['confirmed', 'confirmed'])
    await assertChannelMatchesStock()
  }, 180_000)

  it('pedido de cor única: baixa exata, idempotente, dependentes recalculados, cancelamento devolve tudo', async () => {
    await runStockChannelFanout('e2e-0')
    const before = stock()
    const cost = costs()
    const preta = single.items.find((i) => i.optionLabel === 'Preta' && i.size === 'M')!

    expect((await order(preta.externalListingId!, 'paid', ++orderSeq, 2)).action).toBe('imported')
    expect(delta(before, stock())).toEqual({ 'IL-preta-M': -6 })

    // Reprocessar o mesmo pedido (notificação repetida) não baixa de novo.
    expect((await order(preta.externalListingId!, 'paid', orderSeq, 2)).action).toBe('costs_synced')
    expect((await order(preta.externalListingId!, 'paid', orderSeq, 2)).action).toBe('costs_synced')
    expect(delta(before, stock())).toEqual({ 'IL-preta-M': -6 })
    expect(Number(sql(`select count(*) from channel_orders where external_order_id='${orderSeq}'`))).toBe(1)
    expect(Number(sql(`select count(*) from sales s join channel_orders o on o.sale_id=s.id where o.external_order_id='${orderSeq}'`))).toBe(1)

    const fan = await runStockChannelFanout('e2e-1')
    expect(fan.listingsFailed).toBe(0)
    expect(fan.listingsSynced).toBeGreaterThan(0)
    await assertChannelMatchesStock()

    expect((await order(preta.externalListingId!, 'cancelled', orderSeq, 2)).action).toBe('cancelled')
    expect((await order(preta.externalListingId!, 'cancelled', orderSeq, 2)).action).toBe('cancelled')
    expect(stock()).toEqual(before)
    expect(costs()).toBe(cost)
    await runStockChannelFanout('e2e-2')
    await assertChannelMatchesStock()
  }, 120_000)

  it('pedido de kit SORTIDO: 3 peças das cores com mais estoque, e cancelamento devolve nas mesmas', async () => {
    const before = stock()
    const m = sorted.items.find((i) => i.size === 'M')!
    expect((await order(m.externalListingId!, 'paid', ++orderSeq)).action).toBe('imported')
    const used = delta(before, stock())
    expect(Object.values(used).reduce((a, b) => a + b, 0)).toBe(-3)
    expect(Object.keys(used).every((k) => k.endsWith('-M'))).toBe(true)
    expect(used['IL-preta-M']).toBeLessThan(0) // maior saldo sai primeiro
    console.log('composição baixada no sortido:', used)
    const snapshot = sql(`select sum(c.quantity) from sale_item_components c join channel_orders o on o.sale_id=c.sale_id where o.external_order_id='${orderSeq}'`)
    expect(Number(snapshot)).toBe(3)

    expect((await order(m.externalListingId!, 'paid', orderSeq)).action).toBe('costs_synced')
    expect(delta(before, stock())).toEqual(used)
    await runStockChannelFanout('e2e-3')
    await assertChannelMatchesStock()

    expect((await order(m.externalListingId!, 'cancelled', orderSeq)).action).toBe('cancelled')
    expect(stock()).toEqual(before)
    await runStockChannelFanout('e2e-4')
    await assertChannelMatchesStock()
  }, 120_000)

  it('empresa isolada: outra empresa não lê nem publica o agrupamento', async () => {
    await expect(getListingGroup(company + 999, single.group.id)).rejects.toThrow(/não encontrado/)
    await expect(publishListingGroup({ companyId: company + 999, userId: USER }, single.group.id)).rejects.toThrow(/não encontrado/)
  })
})
