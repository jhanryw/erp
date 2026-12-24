/**
 * Cenários de aceitação do catálogo comercial com dados no formato de produção
 * (6 cores × P/M e G/GG; kits 2, 3, 5, 7 e 10), serviços e RPCs REAIS; só o
 * Mercado Livre é simulado. Só roda contra banco DESCARTÁVEL local (mesmas
 * variáveis E2E_* de groupedListings.e2e.test.ts).
 */
import { execFileSync } from 'node:child_process'
import { describe, it, expect, beforeAll } from 'vitest'
import { createAdminClient } from '@/lib/supabase/admin'
import { encryptSecret } from '@/lib/security/secretCipher'
import { setMercadoLivreLogSink } from '@/lib/integrations/mercadolivre/log'
import { setTestCipherEnv } from '@/lib/integrations/mercadolivre/fakeMercadoLivre.testutil'
import { FakeMlMarket } from '@/lib/integrations/mercadolivre/fakeMlMarket.testutil'
import { orderFixture } from '@/lib/integrations/mercadolivre/mlOrders.testutil'
import type { OfferSelection } from '@/lib/catalog/offerPlanner'
import { getVariationAvailability } from '@/services/inventory/availability.service'
import { loadSoldComponents } from '@/services/inventory/saleComponents'
import { generateKitMatrix, previewKitMatrix, loadFamilyCatalog } from '@/services/catalog/familyCatalog.service'
import { editCommercialKit, loadCommercialKits, saveProfile } from '@/services/catalog/catalogCommercial.service'
import { listProductsForAdmin } from '@/services/wholesale/adminList'
import { canDeleteProduct, deleteProductCascade } from '@/services/produtos.service'
import { createFamilyOffers, listOffers, planFamilyOffers, runBulk } from './catalogOffers.service'
import { getListingGroupOptions, getListingGroup } from './listingGroups.service'
import { processMercadoLivreOrder } from './channelOrders.service'
import { runStockChannelFanout } from './stockFanout.service'

const URL_ = process.env.E2E_SUPABASE_URL
const local = (u: string | undefined) => !!u && /\/\/(localhost|127\.0\.0\.1)[:/]/.test(u)
const USER = '11111111-1111-4111-8111-111111111111'

describe.skipIf(!local(URL_) || !local(process.env.E2E_DATABASE_URL))('catálogo comercial (banco descartável)', () => {
  const api = new FakeMlMarket()
  let admin: any
  let company: number
  let integration: number
  let family: number
  let session: { companyId: number; userId: string }

  const sql = (q: string) => execFileSync('psql', [process.env.E2E_DATABASE_URL!, '-X', '-Atc', q], { encoding: 'utf8' }).trim()
  /** Impressão do que NÃO pode mudar: saldos, custos, SKUs e composição. */
  const physical = () => sql(`select md5(concat(
    (select string_agg(t::text, ',' order by t::text) from stock_balances t),
    (select string_agg(concat(id, sku, base_cost), ',' order by id) from products),
    (select string_agg(concat(id, sku_variation, product_id), ',' order by id) from product_variations),
    (select string_agg(t::text, ',' order by t::text) from product_kit_components t)))`)
  const balance = (sku: string) => Number(sql(`select coalesce(sum(sb.quantity),0) from stock_balances sb join product_variations v on v.id=sb.product_variation_id where v.sku_variation='${sku}'`))

  async function matrix(quantities: number[], extra: { fixed?: boolean } = {}) {
    const catalog = await loadFamilyCatalog(company, family)
    if (!catalog.ok) throw new Error(catalog.error)
    const colors = catalog.data.colors
    const id = (n: string) => colors.find((c) => c.name === n)!.id
    const request = {
      sizeIds: catalog.data.sizes.map((s) => s.id!),
      singleColor: { colorIds: colors.map((c) => c.id), quantities },
      mixed: { quantities },
      fixed: extra.fixed ? [{ label: 'Neutro', recipe: [{ colorId: id('Preta'), quantity: 4 }, { colorId: id('Branca'), quantity: 2 }, { colorId: id('Bege'), quantity: 2 }] }] : [],
      prices: Object.fromEntries([2, 3, 5, 7, 8, 10].map((n) => [String(n), n * 20])),
    }
    const plan = await previewKitMatrix(company, family, request)
    if (!plan.ok) throw new Error(plan.error)
    const made = await generateKitMatrix(company, USER, family, request, plan.data.kits.map((k) => k.signature))
    if (!made.ok) throw new Error(made.error)
    expect(made.data.results.filter((r) => r.error)).toEqual([])
  }
  const addPhotos = () => sql(`do $$ declare r record; m bigint; begin
    for r in select id from products p where company_id=${company} and not exists (select 1 from media_usages u where u.entity_type='product' and u.entity_id=p.id::text) loop
      insert into media (company_id, storage_key, visibility, mime_type, file_size, created_source, extension, status, original_filename)
      values (${company}, 'e2e/p-'||r.id||'.jpg', 'public', 'image/jpeg', 100, 'upload', 'jpg', 'ready', 'f.jpg') returning id into m;
      insert into media_usages (media_id, entity_type, entity_id, role, position, company_id) values (m, 'product', r.id::text, 'primary', 0, ${company});
    end loop; end $$;`)

  beforeAll(async () => {
    setTestCipherEnv()
    Object.assign(process.env, {
      NEXT_PUBLIC_SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: process.env.E2E_SERVICE_ROLE_KEY,
      MERCADOLIVRE_CLIENT_ID: 'APPID123', MERCADOLIVRE_CLIENT_SECRET: 'local-fake',
      MERCADOLIVRE_REDIRECT_URI: 'http://localhost/callback', MERCADOLIVRE_API_URL: 'https://api.mercadolibre.com',
    })
    const real = globalThis.fetch
    api.groupByFamilyName = true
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
    await matrix([2, 3, 5, 7, 10])
    addPhotos()
  }, 180_000)

  const selection = (over: Partial<OfferSelection> = {}): OfferSelection => ({
    pieces: [1, 2, 3, 5, 7, 10], all: true, byColor: [], custom: [], mixed: false, fixed: false, combined: false, sizeIds: [], listingTypes: ['gold_special'], ...over,
  })
  const colorKey = (name: string) => sql(`select id from variation_values where value='${name}'`)

  it('cenários 1 e 9: um kit comercial por quantidade, sem mover nada; todas as quantidades chegam à tela de anúncios', async () => {
    expect(Number(sql(`select count(*) from kit_specs`))).toBe(35)
    const before = physical()
    const res = await loadCommercialKits(company, family)
    if (!res.ok) throw new Error(res.error)
    expect(res.data.kits.map((k) => k.pieces)).toEqual([2, 3, 5, 7, 10])
    const kit3 = res.data.kits[1]
    expect(kit3.options.map((o) => o.label)).toEqual(['Azul Claro', 'Bege', 'Branca', 'Marrom', 'Preta', 'Rosê', 'Sortido'])
    expect(kit3.variations).toHaveLength(14)
    const options = await getListingGroupOptions(company, family)
    expect([...new Set(options.candidates.map((c) => c.pieces))].sort((a, b) => a - b)).toEqual([1, 2, 3, 5, 7, 10])
    expect(physical()).toBe(before)
  }, 60_000)

  it('lista Produtos: um registro por kit comercial; registros técnicos intactos e acessíveis; busca por SKU interno', async () => {
    const before = physical()
    const kitProducts = Number(sql(`select count(*) from kit_specs where company_id=${company}`))
    const all = async (filters: Parameters<typeof listProductsForAdmin>[2] = {}) => listProductsForAdmin(admin, company, filters)
    const commercial = await all()
    const kits = commercial.products.filter((p) => p.kit)
    expect(kits.map((k) => k.kit!.pieces).sort((a, b) => a - b)).toEqual([2, 3, 5, 7, 10])
    expect(kits.reduce((t, k) => t + k.kit!.memberIds.length, 0)).toBe(kitProducts)
    expect(new Set(kits.map((k) => k.name)).size).toBe(5)
    const technical = await all({ technical: true })
    expect(technical.total).toBe(commercial.total - kits.length + kitProducts)
    expect(technical.products.some((p) => p.kit)).toBe(false)
    const sku = sql(`select v.sku_variation from product_variations v join kit_specs k on k.product_id=v.product_id where k.pieces=3 order by v.id limit 1`)
    const bySku = await all({ search: sku })
    expect(bySku.products.map((p) => p.kit?.pieces)).toEqual([3])
    expect(bySku.products[0].kit!.memberIds.length).toBeGreaterThan(1)
    expect(physical()).toBe(before)
  })

  it('kit de família não é excluído; após uma exclusão como a de produção, a matriz recria os kits', async () => {
    const ids = () => sql(`select string_agg(product_id::text, ',' order by product_id) from kit_specs where company_id=${company} `).split(',').map(Number)
    const skus = () => sql(`select string_agg(v.sku_variation, ',' order by v.sku_variation) from product_variations v join kit_specs k on k.product_id=v.product_id where k.company_id=${company}`)
    const before = ids()
    const skusBefore = skus()
    const guard = await canDeleteProduct(before[0])
    expect(guard).toMatchObject({ ok: false, status: 409 })

    // Estado de produção: só os kits somem (composição e especificação em cascata).
    const standard = sql(`select count(*) from products where company_id=${company} and product_kind='standard'`)
    for (const id of before) {
      const variationIds = sql(`select id from product_variations where product_id=${id}`).split('\n').map(Number)
      expect(await deleteProductCascade(id, variationIds)).toMatchObject({ ok: true })
    }
    expect(sql(`select count(*) from kit_specs where company_id=${company}`)).toBe('0')
    expect(sql(`select count(*) from products where company_id=${company} and product_kind='standard'`)).toBe(standard)

    await matrix([2, 3, 5, 7, 10])
    const after = ids()
    expect(after).toHaveLength(before.length)
    expect(after.some((id) => before.includes(id))).toBe(false)
    expect(skus()).toBe(skusBefore)
    addPhotos()
    const kits = await loadCommercialKits(company, family)
    if (!kits.ok) throw new Error(kits.error)
    expect(kits.data.kits.map((k) => k.pieces)).toEqual(expect.arrayContaining([2, 3, 5, 7, 10]))
  }, 180_000)

  it('cenário 2: Kit 8 com cores, sortido e composição fixa, sem alterar estoque', async () => {
    const stockBefore = sql(`select string_agg(t::text, ',' order by t::text) from stock_balances t`)
    await matrix([8], { fixed: true })
    addPhotos()
    const res = await loadCommercialKits(company, family)
    if (!res.ok) throw new Error(res.error)
    const kit8 = res.data.kits.find((k) => k.pieces === 8)!
    expect(kit8.options.map((o) => o.label)).toEqual(['Azul Claro', 'Bege', 'Branca', 'Marrom', 'Preta', 'Rosê', 'Sortido', 'Neutro'])
    expect(sql(`select string_agg(t::text, ',' order by t::text) from stock_balances t`)).toBe(stockBefore)
    // Idempotente: repetir não duplica.
    const n = sql(`select count(*) from products`)
    await matrix([8], { fixed: true })
    expect(sql(`select count(*) from products`)).toBe(n)
  }, 120_000)

  it('cenário 3: seis ofertas agrupadas em rascunho, com padrões informados uma vez; nada publicado', async () => {
    for (const [pieces, config] of [[0, { category_id: 'MLB1234', common_attributes: [{ id: 'BRAND', value_name: 'Santtorini' }, { id: 'MODEL', value_name: 'IL' }, { id: 'EMPTY_GTIN_REASON', value_id: '17055160' }] }]] as const) {
      expect((await saveProfile(session, { familyId: family, pieces, channel: 'mercadolivre', config: config as any })).ok).toBe(true)
    }
    const plan = await planFamilyOffers(company, family, selection())
    expect(plan.map((o) => [o.pieces, o.status, o.combinations])).toEqual([1, 2, 3, 5, 7, 10].map((p) => [p, 'ready', 12]))
    const made = await createFamilyOffers(session, family, selection(), plan.map((o) => o.key))
    expect(made.map((r) => r.status)).toEqual(Array(6).fill('created'))
    expect((await createFamilyOffers(session, family, selection(), plan.map((o) => o.key))).map((r) => r.status)).toEqual(Array(6).fill('exists'))
    expect((await listOffers(company)).map((o) => [o.counts.draft, o.counts.active])).toEqual(Array(6).fill([12, 0]))
    expect(api.items.size).toBe(0)
  }, 120_000)

  it('cenários 4, 5 e 6: alternativas do Kit 3, Premium independente, preços em massa e publicação simulada', async () => {
    const alt = selection({ pieces: [3], all: false, mixed: true, byColor: [colorKey('Preta'), colorKey('Branca')], custom: [{ label: 'Cores neutras', colorKeys: ['Preta', 'Branca', 'Bege'].map(colorKey) }] })
    const plan = await planFamilyOffers(company, family, alt)
    expect(plan.map((o) => o.format).sort()).toEqual(['color', 'color', 'custom', 'mixed'])
    expect((await createFamilyOffers(session, family, alt, plan.map((o) => o.key))).map((r) => r.status)).toEqual(Array(4).fill('created'))
    const premium = selection({ pieces: [3], listingTypes: ['gold_pro'] })
    const pPlan = await planFamilyOffers(company, family, premium)
    await createFamilyOffers(session, family, premium, pPlan.map((o) => o.key))

    let offers = await listOffers(company)
    const classic3 = offers.find((o) => o.pieces === 3 && o.listingType === 'gold_special' && o.title === 'Kit 3 Invisible Low (teste)')!
    const premium3 = offers.find((o) => o.listingType === 'gold_pro')!
    // Preço em massa: pré-visualização não grava.
    const preview = await runBulk(session, [premium3.id], { type: 'price', operation: { type: 'percent', value: 10 } }, { preview: true })
    expect(preview[0]).toMatchObject({ before: 60, after: 66 })
    expect((await listOffers(company)).find((o) => o.id === premium3.id)!.items[0].price).toBe(60)
    await runBulk(session, [premium3.id], { type: 'price', operation: { type: 'percent', value: 10 } })
    offers = await listOffers(company)
    expect(offers.find((o) => o.id === premium3.id)!.items[0].price).toBe(66)
    expect(offers.find((o) => o.id === classic3.id)!.items[0].price).toBe(60)
    expect(Number(sql(`select base_price from products p join kit_specs k on k.product_id=p.id where k.pieces=3 limit 1`))).toBe(60)

    const view = await getListingGroup(company, classic3.id)
    expect(view.errors).toEqual([])
    const results = await runBulk(session, [classic3.id], { type: 'publish' })
    expect(results.filter((r) => !r.ok)).toEqual([])
    const after = (await listOffers(company)).find((o) => o.id === classic3.id)!
    expect([after.counts.active, after.grouping]).toEqual([12, 'confirmed'])
    // Coexistência: "somente Preta" no mesmo tipo é sinalizada, não publicada em duplicidade.
    const preta = offers.find((o) => o.title.endsWith('Preta') && o.listingType === 'gold_special')!
    const dup = await runBulk(session, [preta.id], { type: 'publish' })
    expect(dup.every((r) => !r.ok && /duplicado/.test(r.message))).toBe(true)

    // Cenário 11: rascunho para outro canal, sem identificadores e não publicável.
    await runBulk(session, [classic3.id], { type: 'replicate', provider: 'shopee' })
    const shopee = (await listOffers(company)).find((o) => o.provider === 'shopee')!
    expect([shopee.counts.draft, shopee.items.every((i) => i.externalListingId === null)]).toEqual([12, true])
    expect((await runBulk(session, [shopee.id], { type: 'publish' }))[0]).toMatchObject({ ok: false })
  }, 180_000)

  it('cenário 7: 10 pretas P/M → 2 kits de 3 + 1 unidade na loja → todas as disponibilidades recalculadas', async () => {
    const sku = 'IL-preta-PM'
    const variation = Number(sql(`select id from product_variations where sku_variation='${sku}'`))
    const res = await loadCommercialKits(company, family)
    if (!res.ok) throw new Error(res.error)
    const dependents = [variation, ...[2, 3, 5, 7, 10].map((n) => res.data.kits.find((k) => k.pieces === n)!.variations.find((v) => v.optionLabel === 'Preta' && v.size === 'P/M')!.variationId)]
    const read = async () => {
      const av = await getVariationAvailability(company, dependents, 'online_priority')
      if (!av.ok) throw new Error(av.error)
      return dependents.map((id) => av.data.get(id)!.sellable_quantity)
    }
    expect(await read()).toEqual([10, 5, 3, 2, 1, 1])

    const offer = (await listOffers(company)).find((o) => o.counts.active === 12)!
    const item = offer.items.find((i) => i.option === 'Preta' && i.size === 'P/M')!
    api.orders.set('7000001', { ...orderFixture({
      id: 7000001, status: 'paid', total_amount: 120, paid_amount: 120, shipping: null, seller: { id: api.me.id }, tags: ['paid'],
      order_items: [{ item: { id: item.externalListingId!, title: 'x', variation_id: null, seller_sku: null }, quantity: 2, unit_price: 60, sale_fee: 8, listing_type_id: 'gold_special' }],
      payments: [{ id: 1, status: 'approved', payment_type: 'credit_card', payment_method_id: 'visa', installments: 1, transaction_amount: 120, total_paid_amount: 120, shipping_cost: 0, marketplace_fee: 8, date_approved: '2026-12-24T10:00:00.000-03:00', currency_id: 'BRL' }],
    }) })
    expect((await processMercadoLivreOrder(company, integration, '7000001')).action).toBe('imported')
    // Venda de balcão: mesmo RPC do PDV, na unidade.
    sql(`select rpc_create_sale(p_customer_id => null, p_seller_id => '${USER}', p_payment_method => 'pix'::payment_method, p_sale_origin => null,
      p_discount_amount => 0, p_cashback_used => 0, p_shipping_charged => 0, p_notes => 'balcão',
      p_items => jsonb_build_array(jsonb_build_object('product_variation_id', ${variation}, 'quantity', 1, 'unit_price', 20, 'unit_cost', 0)),
      p_system_user_id => '${USER}', p_stock_mode => 'online_priority')`)
    expect(balance(sku)).toBe(3)
    expect(await read()).toEqual([3, 1, 1, 0, 0, 0])

    const fan = await runStockChannelFanout('e2e')
    expect(fan.listingsFailed).toBe(0)
    expect(api.item(item.externalListingId!)!.available_quantity).toBe(1)
    const after = (await listOffers(company)).find((o) => o.id === offer.id)!
    expect(after.counts.outdated).toBe(0)

    // Separação: o pedido mostra o componente físico (6 peças).
    const sale = Number(sql(`select sale_id from channel_orders where external_order_id='7000001'`))
    expect([...(await loadSoldComponents(company, [sale])).get(sale)!.values()]).toEqual([`6× ${sku}`])
  }, 120_000)

  it('central: operações em anúncios publicados, individuais e em massa, sem fingir o que o canal não faz', async () => {
    const offer = (await listOffers(company)).find((o) => o.counts.active + o.counts.paused === 12)!
    const stock = sql(`select string_agg(t::text, ',' order by t::text) from stock_balances t`)
    const [one, two] = offer.items.filter((i) => i.available > 0)
    const ml = (id: string) => api.item(id)!
    const run = (action: Parameters<typeof runBulk>[2], itemIds?: number[]) => runBulk(session, [offer.id], action, { itemIds })
    const row = async (itemId: number) => (await listOffers(company)).find((o) => o.id === offer.id)!.items.find((i) => i.itemId === itemId)!

    // Individual: só o item pedido; pausa manual sobrevive à reposição/sincronização.
    expect((await run({ type: 'pause' }, [one.itemId])).map((r) => r.ok)).toEqual([true])
    expect([ml(one.externalListingId!).status, ml(two.externalListingId!).status]).toEqual(['paused', 'active'])
    await run({ type: 'sync' }, [one.itemId])
    expect((await row(one.itemId)).status).toBe('paused')
    await run({ type: 'activate' }, [one.itemId])
    expect((await row(one.itemId)).status).toBe('active')

    // Descrição, atributos e fotos chegam ao canal.
    expect((await run({ type: 'description', value: 'Novo texto' })).filter((r) => !r.ok)).toEqual([])
    expect(ml(one.externalListingId!).description).toBe('Novo texto')
    expect((await run({ type: 'attributes', attributes: [{ id: 'MODEL', value_name: 'IL2' }] })).filter((r) => !r.ok)).toEqual([])
    expect(ml(two.externalListingId!).attributes.find((a) => a.id === 'MODEL')?.value_name).toBe('IL2')
    expect(ml(two.externalListingId!).attributes.some((a) => a.id === 'SELLER_SKU')).toBe(true)
    expect((await run({ type: 'pictures' })).filter((r) => !r.ok)).toEqual([])
    expect(ml(one.externalListingId!).pictures.length).toBeGreaterThan(0)

    // O que o canal não permite falha com o motivo.
    const title = await run({ type: 'title', value: 'Outro nome' })
    expect(title).toEqual([expect.objectContaining({ ok: false, message: expect.stringMatching(/User Products/) })])
    expect((await run({ type: 'attributes', attributes: [{ id: 'COLOR', value_name: 'Azul' }] }, [one.itemId])).every((r) => !r.ok)).toBe(true)

    // Falha registrada e reprocessada.
    const listing = Number(sql(`select id from channel_listings where external_listing_id='${two.externalListingId}'`))
    sql(`update channel_listings set last_error='falha simulada' where id=${listing}`)
    expect((await run({ type: 'retry' })).filter((r) => !r.ok)).toEqual([])
    expect((await row(two.itemId)).error).toBeNull()

    // Encerrar é definitivo: não reativa, não volta pelo fan-out e não é republicado em massa.
    const preview = await runBulk(session, [offer.id], { type: 'close' }, { preview: true, itemIds: [one.itemId] })
    expect(preview[0].message).toMatch(/definitivo/)
    expect(ml(one.externalListingId!).status).toBe('active')
    expect((await run({ type: 'close' }, [one.itemId])).map((r) => r.ok)).toEqual([true])
    expect([ml(one.externalListingId!).status, (await row(one.itemId)).status]).toEqual(['closed', 'encerrado'])
    const published = api.items.size
    await run({ type: 'publish' })
    await run({ type: 'activate' })
    sql(`update channel_listings set stock_sync_pending=true where external_listing_id='${one.externalListingId}'`)
    expect((await runStockChannelFanout('e2e')).listingsFailed).toBe(0)
    expect([api.items.size, ml(one.externalListingId!).status]).toEqual([published, 'closed'])
    expect(sql(`select string_agg(t::text, ',' order by t::text) from stock_balances t`)).toBe(stock)
  }, 180_000)

  it('edição do kit comercial não toca estoque nem custo; outra empresa não enxerga', async () => {
    const before = physical()
    expect((await editCommercialKit(company, family, 3, { type: 'erp_price', price: 64.9 })).ok).toBe(true)
    expect(physical()).toBe(before)
    expect(Number(sql(`select count(distinct base_price) from products p join kit_specs k on k.product_id=p.id where k.pieces=3`))).toBe(1)
    expect((await editCommercialKit(company + 999, family, 3, { type: 'erp_price', price: 1 })).ok).toBe(false)
    expect((await saveProfile({ companyId: company + 999, userId: USER }, { familyId: family, pieces: 3, channel: '', config: { name: 'x' } })).ok).toBe(false)
    expect(await listOffers(company + 999)).toEqual([])
  }, 60_000)

})
