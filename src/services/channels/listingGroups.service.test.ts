import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import {
  deleteListingGroup, getListingGroup, publishListingGroup, saveListingGroup, verifyListingGroup,
  type GroupItemRow, type GroupRow, type GroupsRepo, type ListingGroupsDeps, type NewGroupItem,
} from './listingGroups.service'
import { listOffers, runBulk, type CatalogOffersDeps } from './catalogOffers.service'
import type { CatalogProfile } from '@/lib/catalog/offerPlanner'
import { ListingError, syncListing, type AvailabilityInfo, type ChannelContext, type ProductSource } from './listings.service'
import { MemoryRepo } from './memoryListingsRepo.testutil'
import { createMercadoLivreAdapter } from '@/lib/integrations/mercadolivre/adapter'
import { setMercadoLivreLogSink } from '@/lib/integrations/mercadolivre/log'
import { FakeMlDb, TEST_CONFIG, setTestCipherEnv } from '@/lib/integrations/mercadolivre/fakeMercadoLivre.testutil'
import { FakeMlMarket } from '@/lib/integrations/mercadolivre/fakeMlMarket.testutil'
import { normalizeAttribute } from '@/lib/integrations/mercadolivre/catalog'
import { emptyConfig, itemReadiness, type GroupCandidate, type GroupConfig, type GroupModality, type GroupPhoto } from '@/lib/channels/grouping'

beforeAll(() => setTestCipherEnv())

const COMPANY = 10
const USER = '00000000-0000-0000-0000-000000000001'
const session = { companyId: COMPANY, userId: USER }
const COLORS = ['Azul Claro', 'Bege', 'Branco', 'Marrom', 'Preto', 'Rosê']
const SIZES = [{ id: 1, name: 'P/M' }, { id: 2, name: 'G/GG' }]
const url = (n: string) => `https://x.supabase.co/storage/v1/object/public/media-public/${n}.jpg`

class MemoryGroups implements GroupsRepo {
  groups: GroupRow[] = []
  rows: GroupItemRow[] = []
  private nextGroup = 1
  private nextItem = 1
  async create(row: Omit<GroupRow, 'id'>) { const g = { ...row, id: this.nextGroup++ }; this.groups.push(g); return g }
  async get(companyId: number, id: number) { return this.groups.find((g) => g.id === id && g.company_id === companyId) ?? null }
  async listAll(companyId: number) { return this.groups.filter((g) => g.company_id === companyId) }
  async list(companyId: number, familyId: number) { return this.groups.filter((g) => g.company_id === companyId && g.family_id === familyId) }
  async update(companyId: number, id: number, patch: Partial<GroupRow>) { Object.assign((await this.get(companyId, id))!, patch) }
  async remove(_c: number, id: number) { this.groups = this.groups.filter((g) => g.id !== id); this.rows = this.rows.filter((r) => r.group_id !== id) }
  async items(companyId: number, groupId: number) { return this.rows.filter((r) => r.company_id === companyId && r.group_id === groupId) }
  async addItems(companyId: number, groupId: number, items: NewGroupItem[]) {
    for (const i of items) this.rows.push({ ...i, id: this.nextItem++, group_id: groupId, company_id: companyId, channel_listing_id: null, last_error: null, last_attempt_at: null })
  }
  async removeItems(_c: number, ids: number[]) { this.rows = this.rows.filter((r) => !ids.includes(r.id)) }
  async patchItem(_c: number, id: number, patch: Partial<GroupItemRow>) { Object.assign(this.rows.find((r) => r.id === id)!, patch) }
}

let db: FakeMlDb
let api: FakeMlMarket
let listings: MemoryRepo
let groups: MemoryGroups
let integrationId: number
let candidates: GroupCandidate[]
let products: ProductSource[]
let photos: GroupPhoto[]
let stock: Map<number, AvailabilityInfo>
let model: 'user_products' | 'legacy'
let testAccount: boolean

/** Cadastra um produto (1 cor/composição) com uma variação por tamanho. */
function addProduct(productId: number, modality: GroupModality, pieces: number, optionKey: string, label: string, color: string | null, name = `Kit ${pieces} ${label}`) {
  products.push({
    id: productId, name, base_price: pieces * 20, active: true, brand: 'Santtorini', model: 'Invisible Low', is_kit: pieces > 1, kitPieces: pieces > 1 ? pieces : null,
    variations: SIZES.map((s) => ({ id: productId * 10 + s.id, sku: `SKU-${productId}-${s.id}`, price_override: null, active: true, color, size: s.name })),
  })
  for (const s of SIZES) {
    const variationId = productId * 10 + s.id
    candidates.push({
      productId, productName: name, variationId, sku: `SKU-${productId}-${s.id}`, modality, pieces, optionKey, optionLabel: label,
      colorId: null, color, sizeId: s.id, size: s.name, available: 5, active: true,
    })
    stock.set(variationId, { sellable_quantity: 5, manual_enabled: true })
  }
  photos.push({ publicId: `p${productId}`, url: url(`p${productId}`), kind: pieces > 1 ? 'kit' : 'unit', productId, variationId: null, optionKey, label })
}

beforeEach(() => {
  db = new FakeMlDb()
  api = new FakeMlMarket()
  api.groupByFamilyName = true
  const pair = api.issue()
  integrationId = db.seedConnected(COMPANY, String(api.me.id), { access: pair.access_token, refresh: pair.refresh_token, expiresAt: new Date(Date.now() + 3600_000) })
  listings = new MemoryRepo()
  groups = new MemoryGroups()
  candidates = []; products = []; photos = []; stock = new Map()
  model = 'user_products'
  testAccount = true
  COLORS.forEach((color, i) => addProduct(100 + i, 'single_color', 3, `c${i}`, color, color))
  COLORS.slice(0, 3).forEach((color, i) => addProduct(200 + i, 'unit', 1, `c${i}`, color, color, `Calcinha ${color}`))
  addProduct(300, 'fixed', 3, 'kit300', 'Kit Preto+Bege+Branco', 'Preto')
  addProduct(400, 'mixed', 3, 'kit400', 'Kit 3 Sortido', null)
  setMercadoLivreLogSink(() => {})
})
afterEach(() => setMercadoLivreLogSink(null))

const ctx = (): ChannelContext => ({
  provider: 'mercadolivre', integrationId, companyId: COMPANY, sellerId: String(api.me.id), siteId: 'MLB', currencyId: 'BRL',
  model, accountLabel: 'LOJA_TESTE', isTestAccount: testAccount,
})

function deps(): ListingGroupsDeps {
  return {
    repo: listings,
    groups,
    source: {
      loadProduct: async (_c, id) => products.find((p) => p.id === id) ?? null,
      loadPictures: async () => [],
    },
    availability: async (_c, ids) => new Map(ids.filter((id) => stock.has(id)).map((id) => [id, stock.get(id)!])),
    resolveChannel: async () => ctx(),
    adapterFor: (c) => createMercadoLivreAdapter({
      integrationId: c.integrationId, companyId: c.companyId, sellerId: c.sellerId, model: 'user_products',
      deps: { config: TEST_CONFIG, store: db.store(), fetchImpl: api.fetch, sleep: async () => {} },
    }),
    loadFamily: async (_c, familyId) => ({ id: familyId, name: 'Invisible Low', candidates }),
    loadPhotos: async () => photos,
    loadCategory: async () => ({
      maxTitleLength: 60,
      attributes: [
        ...api.categoryAttributes,
        ...(api.requireSizeGrid
          ? [{ id: 'SIZE_GRID_ID', value_type: 'grid_id', tags: { required: true } }, { id: 'SIZE_GRID_ROW_ID', value_type: 'grid_row_id', tags: { required: true } }]
          : []),
      ].map(normalizeAttribute),
    }),
    conditionalRequired: async () => [],
  }
}

const config = (over: Partial<GroupConfig> = {}): GroupConfig => ({
  ...emptyConfig(),
  option_keys: COLORS.map((_, i) => `c${i}`),
  size_ids: [1, 2],
  category_id: 'MLB1234',
  family_name: 'Kit 3 Calcinhas Invisible Low Sem Costura',
  common_attributes: [{ id: 'BRAND', value_name: 'Santtorini' }, { id: 'MODEL', value_name: 'Invisible Low' }],
  ...over,
})

const save = (cfg: GroupConfig, over: Partial<{ modality: GroupModality; pieces: number; mode: 'grouped' | 'by_option' }> = {}, id: number | null = null) =>
  saveListingGroup(session, { familyId: 7, name: 'Oferta', modality: 'single_color', pieces: 3, mode: 'grouped', config: cfg, ...over }, id, deps())
const view = (id: number) => getListingGroup(COMPANY, id, deps())
const publish = (id: number, itemIds?: number[]) => publishListingGroup(session, id, { itemIds }, deps())
const posts = () => api.calls.filter((c) => c.method === 'POST' && new URL(c.url).pathname === '/items')

describe('cenário Invisible Low — kit 3, seis cores × P/M e G/GG', () => {
  it('pré-visualiza 12 combinações sem publicar nada', async () => {
    const v = await view(await save(config()))
    expect(v.items).toHaveLength(12)
    expect(v.errors).toEqual([])
    expect(v.items.flatMap((i) => i.blockers)).toEqual([])
    expect(v.missing).toEqual([])
    expect(posts()).toHaveLength(0)
    expect(v.items.every((i) => i.pictures.length === 1 && i.pictures[0].kind === 'kit')).toBe(true)
  })

  it('agrupado: 12 itens, mesmo nome, cor e tamanho próprios, uma família confirmada', async () => {
    const id = await save(config({ price: 59.9 }))
    const { results, stopped } = await publish(id)
    expect(stopped).toBe(false)
    expect(results.filter((r) => r.status === 'published')).toHaveLength(12)
    const items = [...api.items.values()]
    expect(new Set(items.map((i) => i.family_name))).toEqual(new Set(['Kit 3 Calcinhas Invisible Low Sem Costura']))
    const combos = items.map((i) => `${i.attributes.find((a) => a.id === 'COLOR')?.value_name}|${i.attributes.find((a) => a.id === 'SIZE')?.value_name}`)
    expect(new Set(combos).size).toBe(12)
    expect(items.every((i) => i.price === 59.9 && i.available_quantity === 5)).toBe(true)
    const v = await view(id)
    expect(v.partitions).toEqual([expect.objectContaining({ state: 'confirmed', published: 12, total: 12 })])
    // cada anúncio aponta para a variação do kit certo (é por ela que o pedido baixa o estoque)
    for (const item of v.items) {
      const row = listings.rows.find((r) => r.external_listing_id === item.externalListingId)!
      expect(row.product_variation_id).toBe(item.variationId)
      expect(api.item(item.externalListingId!)!.attributes).toContainEqual({ id: 'SELLER_SKU', value_name: item.sku })
    }
    // o preço do ERP não muda
    expect(products[0].base_price).toBe(60)
  })

  it('separado por cor: um agrupamento por cor, cada um com os dois tamanhos', async () => {
    const id = await save(config(), { mode: 'by_option' })
    await publish(id)
    const v = await view(id)
    expect(v.partitions).toHaveLength(6)
    expect(v.partitions.every((p) => p.state === 'confirmed' && p.total === 2)).toBe(true)
    expect(new Set(v.partitions.flatMap((p) => p.externalGroupIds)).size).toBe(6)
    expect(v.partitions[0].familyName).toBe('Kit 3 Calcinhas Invisible Low Sem Costura Azul Claro')
    expect(v.warnings).toEqual([])
  })

  it('cores personalizadas: só as escolhidas', async () => {
    const id = await save(config({ option_keys: ['c4', 'c2', 'c1'] }))
    await publish(id)
    expect(posts()).toHaveLength(6)
    expect((await view(id)).items.map((i) => i.optionLabel).filter((v, i, a) => a.indexOf(v) === i)).toEqual(['Preto', 'Branco', 'Bege'])
  })

  it('unidade, fixo e sortido publicam nas próprias modalidades', async () => {
    const unit = await save(config({ option_keys: ['c0', 'c1', 'c2'], family_name: 'Calcinha Invisible Low' }), { modality: 'unit', pieces: 1 })
    const fixed = await save(config({ option_keys: ['kit300'], family_name: 'Kit 3 Fixo Invisible' }), { modality: 'fixed' })
    const sorted = await save(config({ option_keys: ['kit400'], family_name: 'Kit 3 Sortido Invisible' }), { modality: 'mixed' })
    await publish(unit); await publish(fixed); await publish(sorted)
    expect(posts()).toHaveLength(6 + 2 + 2)
    const sortedItems = [...api.items.values()].filter((i) => i.family_name === 'Kit 3 Sortido Invisible')
    expect(sortedItems.some((i) => i.attributes.some((a) => a.id === 'COLOR'))).toBe(false)
  })

  it('sortido nunca promete cor, nem no nome nem no atributo', async () => {
    const id = await save(config({
      option_keys: ['kit400'], family_name: 'Kit 3 Preto Sortido',
      option_attributes: { kit400: [{ id: 'COLOR', value_name: 'Preto' }] },
    }), { modality: 'mixed' })
    const v = await view(id)
    expect(v.errors.join(' ')).toContain('não pode prometer a cor')
    expect(v.items[0].blockers.join(' ')).toContain('não pode informar uma cor')
    await expect(publish(id)).rejects.toThrow(ListingError)
    expect(posts()).toHaveLength(0)
  })
})

describe('proteções antes de publicar', () => {
  it('cor ou tamanho no nome agrupado bloqueia tudo', async () => {
    const id = await save(config({ family_name: 'Kit 3 Preto P/M' }))
    await expect(publish(id)).rejects.toThrow(/cor "Preto"|tamanho "P\/M"/)
    expect(posts()).toHaveLength(0)
  })

  it('conta legada e conta real bloqueada não publicam', async () => {
    const id = await save(config())
    model = 'legacy'
    await expect(publish(id)).rejects.toThrow(/legado/)
    model = 'user_products'
    testAccount = false
    await expect(publish(id)).rejects.toThrow(/REAL/)
    expect(posts()).toHaveLength(0)
  })

  it('teto vale já na criação e o fan-out continua respeitando', async () => {
    const id = await save(config({ max_quantity: 2 }))
    await publish(id)
    expect([...api.items.values()].every((i) => i.available_quantity === 2)).toBe(true)
    expect(listings.rows.every((r) => r.max_quantity === 2)).toBe(true)
    const row = listings.rows[0]
    stock.set(row.product_variation_id, { sellable_quantity: 1, manual_enabled: true })
    await syncListing(COMPANY, row.id, deps())
    expect(api.item(row.external_listing_id!)!.available_quantity).toBe(1)
  })

  it('sem estoque, sem foto ou foto de unidade como principal ficam bloqueados; o resto publica', async () => {
    stock.set(1001, { sellable_quantity: 0, manual_enabled: true })
    photos = photos.filter((p) => p.productId !== 101)
    const unitPhoto = photos.find((p) => p.productId === 200)!
    const id = await save(config({ option_keys: ['c0', 'c1', 'c2'], option_pictures: { c2: [unitPhoto.publicId] } }))
    const before = await view(id)
    expect(before.items.filter((i) => i.blockers.length)).toHaveLength(5)
    const { results } = await publish(id)
    expect(results.filter((r) => r.status === 'published')).toHaveLength(1)
    const after = await view(id)
    expect(after.partitions[0].state).toBe('partial')
    expect(after.items.filter((i) => i.state === 'failed')).toHaveLength(5)

    // corrigindo e confirmando o uso, completa sem recriar o que já existe
    stock.set(1001, { sellable_quantity: 3, manual_enabled: true })
    photos.push({ publicId: 'p101', url: url('p101'), kind: 'kit', productId: 101, variationId: null, optionKey: 'c1', label: 'Bege' })
    await save(config({ option_keys: ['c0', 'c1', 'c2'], option_pictures: { c2: [unitPhoto.publicId] }, allow_unit_main_photo: true }), {}, id)
    await publish(id)
    expect(posts()).toHaveLength(6)
    expect((await view(id)).partitions[0].state).toBe('confirmed')
  })

  it('foto escolhida é reutilizada em todas as combinações, sem duplicar mídia', async () => {
    const id = await save(config({ option_keys: ['c0', 'c1'], common_pictures: ['p105'] }))
    await publish(id)
    expect([...api.items.values()].every((i) => i.pictures.length === 1 && i.pictures[0].source === url('p105'))).toBe(true)
  })

  it('categoria com tabela de medidas: exige tabela e linha por tamanho antes de publicar', async () => {
    api.requireSizeGrid = true
    const without = await save(config({ option_keys: ['c0'] }))
    expect((await view(without)).items[0].blockers.join(' ')).toContain('SIZE_GRID_ID, SIZE_GRID_ROW_ID')
    await publish(without)
    expect(posts()).toHaveLength(0)
    await save(config({
      option_keys: ['c0'],
      common_attributes: [...config().common_attributes, { id: 'SIZE_GRID_ID', value_name: '5001' }],
      size_attributes: {
        '1': [{ id: 'SIZE', value_name: 'M' }, { id: 'SIZE_GRID_ROW_ID', value_name: '5001:2' }],
        '2': [{ id: 'SIZE', value_name: 'G' }, { id: 'SIZE_GRID_ROW_ID', value_name: '5001:3' }],
      },
    }), {}, without)
    const { results } = await publish(without)
    expect(results.map((r) => r.status)).toEqual(['published', 'published'])
    const rows = [...api.items.values()].map((i) => i.attributes.find((a) => a.id === 'SIZE_GRID_ROW_ID')?.value_name)
    expect(rows.sort()).toEqual(['5001:2', '5001:3'])
  })

  it('erro da última tentativa é histórico: com a configuração corrigida a oferta está apta', async () => {
    const id = await save(config({ option_keys: ['c0'] }))
    await groups.patchItem(COMPANY, groups.rows[0].id, { last_error: 'Atributos obrigatórios sem valor: SIZE_GRID_ID.' })
    const [item] = (await view(id)).items
    expect(item).toMatchObject({ state: 'failed', blockers: [], error: 'Atributos obrigatórios sem valor: SIZE_GRID_ID.' })
    expect(itemReadiness(item, false)).toBe('ready')
    expect(itemReadiness({ ...item, blockers: ['Sem estoque'] }, false)).toBe('blocked')
    expect(itemReadiness(item, true)).toBe('blocked')
  })

  it('atributo obrigatório ausente e anúncio duplicado são apontados na pré-visualização', async () => {
    const first = await save(config({ option_keys: ['c0'] }))
    await publish(first)
    const other = await save(config({ option_keys: ['c0'], offer_key: 'outra', common_attributes: [] , family_name: 'Outra Oferta' }))
    products.find((p) => p.id === 100)!.brand = null
    const blockers = (await view(other)).items[0].blockers.join(' ')
    expect(blockers).toContain('duplicado')
    expect(blockers).toContain('BRAND')
  })
})

describe('falha parcial, retentativa e conferência', () => {
  /** Falha o n-ésimo anúncio (uma vez). O `match` é consultado mais de uma vez por requisição: não conta chamadas. */
  const failOnPost = (n: number, status: number) => {
    let fired = false
    api.overrides.push({
      match: (method, u) => !fired && method === 'POST' && u.pathname === '/items' && api.items.size === n - 1,
      response: () => {
        fired = true
        return new Response(JSON.stringify({ message: status === 400 ? 'recusado' : 'instável', error: 'x', status }), { status })
      },
    })
  }

  it('recusa definitiva deixa só aquela combinação pendente; repetir não duplica', async () => {
    failOnPost(3, 400)
    const id = await save(config())
    const first = await publish(id)
    expect(first.results.filter((r) => r.status === 'published')).toHaveLength(11)
    expect((await view(id)).items.filter((i) => i.state === 'failed')).toHaveLength(1)
    const second = await publish(id)
    expect(second.results).toHaveLength(1)
    expect(second.results[0].status).toBe('published')
    expect(api.items.size).toBe(12)
    expect(listings.rows).toHaveLength(12)
  })

  it('resposta perdida (5xx): reconcilia por SKU antes de reenviar', async () => {
    failOnPost(1, 500)
    const id = await save(config({ option_keys: ['c0'], size_ids: [1] }))
    await publish(id)
    expect((await view(id)).items[0].state).toBe('failed')
    await publish(id)
    const searches = api.calls.filter((c) => new URL(c.url).pathname.endsWith('/items/search'))
    expect(searches.length).toBeGreaterThan(0)
    expect(api.items.size).toBe(1)
  })

  it('anúncio criado e resposta perdida: a retentativa vincula o existente, sem segundo POST', async () => {
    const real = api.fetch
    let lost = false
    api.fetch = async (input, init) => {
      const res = await real(input, init)
      if (!lost && init?.method === 'POST' && new URL(input).pathname === '/items') {
        lost = true
        return new Response('{"message":"timeout"}', { status: 504 })
      }
      return res
    }
    const id = await save(config({ option_keys: ['c0'], size_ids: [1] }))
    await publish(id)
    expect(api.items.size).toBe(1)
    const retry = await publish(id)
    expect(retry.results[0].status).toBe('reconciled')
    expect(posts()).toHaveLength(1)
    expect((await view(id)).items[0].state).toBe('published')
  })

  it('canal não agrupa: acusa divergência, não declara sucesso e não exclui nada', async () => {
    api.groupByFamilyName = false
    const id = await save(config({ option_keys: ['c0'] }))
    await publish(id)
    const v = await verifyListingGroup(COMPANY, id, deps())
    expect(v.partitions[0].state).toBe('divergent')
    expect(v.errors.join(' ')).toContain('NÃO agrupou')
    expect(api.calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('depois de publicar, não muda nome/tipo/composição nem exclui o agrupamento', async () => {
    const id = await save(config({ option_keys: ['c0', 'c1'] }))
    const ids = (await view(id)).items.map((i) => i.id)
    await publish(id, ids.slice(0, 2))
    await expect(save(config({ option_keys: ['c0', 'c1'], listing_type_id: 'gold_pro' }), {}, id)).rejects.toThrow(/não mudam/)
    await expect(save(config({ option_keys: ['c1'] }), {}, id)).rejects.toThrow(/não podem sair/)
    await expect(deleteListingGroup(COMPANY, id, deps())).rejects.toThrow(/publicados/)
    await save(config({ option_keys: ['c0', 'c1'], family_name: 'Nome Novo' }), {}, id)
    const v = await view(id)
    expect(v.items.filter((i) => i.state === 'pending').every((i) => i.blockers.join(' ').includes('mesmo nome'))).toBe(true)
  })
})

describe('aplicar padrões da família', () => {
  const grid = { id: 'SIZE_GRID_ID', value_name: '5001' }
  const rows = (a: string, b?: string) => ({
    '1': [{ id: 'SIZE', value_name: 'M' }, { id: 'SIZE_GRID_ROW_ID', value_name: a }],
    '2': [{ id: 'SIZE', value_name: 'G' }, ...(b ? [{ id: 'SIZE_GRID_ROW_ID', value_name: b }] : [])],
  })
  const profile = (over: Partial<CatalogProfile> = {}): CatalogProfile => ({ common_attributes: [grid], size_attributes: rows('5001:2', '5001:3'), ...over })
  const apply = (id: number, p: CatalogProfile, preview = false) => runBulk(session, [id], { type: 'apply_defaults' }, { preview },
    { ...deps(), loadProfiles: async () => ({ family: p, byPieces: {}, available: true }) } as CatalogOffersDeps)
  const partial = async () => {
    api.requireSizeGrid = true
    const id = await save(config({ common_attributes: [...config().common_attributes, grid], size_attributes: rows('5001:2') }))
    await publish(id)
    expect(posts()).toHaveLength(6)
    return id
  }

  it('oferta parcialmente publicada: completa o que falta sem tocar no publicado', async () => {
    const id = await partial()
    const listed = structuredClone(listings.rows.filter((r) => r.external_listing_id))
    const writes = () => api.calls.filter((c) => c.method !== 'GET' && !c.url.includes('oauth')).length
    const before = writes()
    const [result] = await apply(id, profile())
    expect(result).toMatchObject({ ok: true, defaults: { status: 'updated', missing: null, optional: null } })
    expect(result.message).toContain('6 publicado(s) preservado(s)')
    expect(writes()).toBe(before)
    expect(listings.rows.filter((r) => r.external_listing_id)).toEqual(listed)
    await publish(id)
    expect(posts()).toHaveLength(12)
    expect((await view(id)).partitions[0].published).toBe(12)
  })

  it('pré-visualização não grava e aponta o tamanho sem linha', async () => {
    const id = await partial()
    const stored = structuredClone(groups.groups[0].config)
    const [result] = await apply(id, profile({ size_attributes: rows('5001:2') }), true)
    expect(result.defaults).toEqual({ status: 'updated', missing: 'sem linha da tabela para o(s) tamanho(s) G/GG', optional: null })
    expect(groups.groups[0].config).toEqual(stored)
  })

  it('tudo publicado, ou categoria diferente da publicada: ignorada sem alterar', async () => {
    const id = await partial()
    const stored = structuredClone(groups.groups[0].config)
    const [conflict] = await apply(id, profile({ category_id: 'MLB9999' }))
    expect(conflict).toMatchObject({ ok: false, defaults: { status: 'ignored' } })
    expect(groups.groups[0].config).toEqual(stored)
    await apply(id, profile()); await publish(id)
    const [done] = await apply(id, profile())
    expect(done).toMatchObject({ ok: true, defaults: { status: 'ignored', missing: null } })
  })

  it('trocar a tabela nunca deixa linha da anterior, e a pré-validação bloqueia se sobrar', async () => {
    api.requireSizeGrid = true
    const id = await save(config({ common_attributes: [...config().common_attributes, grid], size_attributes: rows('5001:2', '5001:3') }))
    const [result] = await apply(id, { common_attributes: [{ id: 'SIZE_GRID_ID', value_name: '6000' }] })
    expect(result.defaults?.missing).toContain('P/M, G/GG')
    expect(groups.groups[0].config.size_attributes['1']).toEqual([{ id: 'SIZE', value_name: 'M' }])

    groups.groups[0].config.size_attributes = rows('5001:2', '5001:3')
    expect((await view(id)).items[0].blockers.join(' ')).toContain('pertence a outra tabela')
    await publish(id)
    expect(posts()).toHaveLength(0)
  })

  it('fotos efetivas dos publicados não mudam com os padrões nem com a edição dos rascunhos', async () => {
    const id = await partial()
    photos.push({ publicId: 'nova', url: url('nova'), kind: 'kit', productId: 300, variationId: null, optionKey: 'kit300', label: 'nova' })
    const urls = async () => (await view(id)).items.map((i) => [i.state, i.pictures.map((p) => p.url)] as const)
    const before = (await urls()).filter(([s]) => s === 'published')
    await apply(id, profile({ common_pictures: ['nova'] }))
    const after = await urls()
    expect(after.filter(([s]) => s === 'published')).toEqual(before)
    expect(after.filter(([s]) => s !== 'published').every(([, u]) => u.includes(url('nova')))).toBe(true)

    // edição pela tela da oferta: também não alcança o publicado, e o cliente não grava o registro
    const stored = groups.groups[0].config
    await save({ ...stored, common_pictures: ['p101'], published_pictures: {} }, {}, id)
    expect((await urls()).filter(([s]) => s === 'published')).toEqual(before)

    // "Fotos" sem galeria no padrão reenvia a configuração publicada, não a dos rascunhos
    const sentFrom = api.calls.length
    await runBulk(session, [id], { type: 'pictures' }, {}, { ...deps(), loadProfiles: async () => ({ family: {}, byPieces: {}, available: true }) } as CatalogOffersDeps)
    const bodies = api.calls.slice(sentFrom).filter((c) => c.method === 'PUT').map((c) => c.body ?? '')
    expect(bodies).toHaveLength(6)
    expect(bodies.some((b) => b.includes('nova'))).toBe(false)
    expect(bodies.filter((b) => b.includes('p101'))).toHaveLength(1) // só o anúncio da própria cor
  })

  it('tabela opcional não preenchida é informativa, não impedimento', async () => {
    api.requireSizeGrid = true
    const id = await save(config({ option_keys: ['c0'] }))
    const optional: CatalogOffersDeps = {
      ...deps(), loadProfiles: async () => ({ family: {}, byPieces: {}, available: true }),
      loadCategory: async () => ({ maxTitleLength: 60, attributes: [
        ...api.categoryAttributes, { id: 'SIZE_GRID_ID', value_type: 'grid_id', tags: {} }, { id: 'SIZE_GRID_ROW_ID', value_type: 'grid_row_id', tags: {} },
      ].map(normalizeAttribute) }),
    }
    const [result] = await runBulk(session, [id], { type: 'apply_defaults' }, {}, optional)
    expect(result.defaults).toEqual({ status: 'updated', missing: null, optional: 'sem tabela de medidas' })
    expect(result.message).toContain('não impede publicar')
  })

  it('sem tabela no padrão: informa que continua sem tabela', async () => {
    api.requireSizeGrid = true
    const id = await save(config())
    const [result] = await apply(id, {})
    expect(result.defaults).toEqual({ status: 'updated', missing: 'sem tabela de medidas', optional: null })
  })
})

describe('finalização Mercado Livre — cor principal, kits, bloqueio de conta e parciais', () => {
  // Valores oficiais de MAIN_COLOR em MLB4954 (GET /categories/MLB4954/attributes, 2026-12-26).
  const MAIN = [['2450295', 'Preto'], ['2450293', 'Azul'], ['2450307', 'Vermelho'], ['2450311', 'Violeta'], ['2450291', 'Marrom'], ['2450314', 'Verde'],
    ['2450327', 'Laranja'], ['2450278', 'Azul celeste'], ['2450312', 'Rosa'], ['2450289', 'Dourado'], ['2450303', 'Prateado'], ['2450296', 'Amarelo'],
    ['2450294', 'Cinza'], ['2450308', 'Branco'], ['46671867', 'Multicolorido'], ['2450281', 'Bege']].map(([id, name]) => ({ id, name }))
  const mlDeps = (): CatalogOffersDeps => ({
    ...deps(),
    loadCategory: async () => ({
      maxTitleLength: 60,
      attributes: [
        ...api.categoryAttributes,
        { id: 'MAIN_COLOR', name: 'Cor principal', value_type: 'list', tags: { variation_attribute: true }, values: MAIN },
        { id: 'PANTIES_NUMBER_BY_PACK', name: 'Quantidade de calcinhas por kit', value_type: 'number', tags: {} },
        { id: 'IS_KIT', name: 'É kit', value_type: 'boolean', tags: { hidden: true }, values: [{ id: '242084', name: 'Não' }, { id: '242085', name: 'Sim' }] },
      ].map(normalizeAttribute),
    }),
    loadProfiles: async () => ({ family: {}, byPieces: {}, available: true }),
  })
  beforeEach(() => { api.validCategories.add('MLB4954') })
  const send = (id: number) => publishListingGroup(session, id, {}, mlDeps())
  const look = (id: number) => getListingGroup(COMPANY, id, mlDeps())
  const make = (over: Partial<GroupConfig>, opts: Partial<{ modality: GroupModality; pieces: number }> = {}) =>
    save(config({ category_id: 'MLB4954', description: 'Kit com 3 peças.', ...over }), opts)
  const attr = (item: { attributes: Array<{ id: string; value_id?: string | null; value_name?: string | null }> }, id: string) => item.attributes.find((a) => a.id === id)
  const byColor = (color: string) => [...api.items.values()].find((i) => attr(i, 'COLOR')?.value_name === color)!

  it('MAIN_COLOR vai com o id oficial e COLOR mantém o nome comercial', async () => {
    await send(await make({}))
    const expected: Record<string, [string, string]> = {
      'Azul Claro': ['2450293', 'Azul'], Bege: ['2450281', 'Bege'], Branco: ['2450308', 'Branco'],
      Marrom: ['2450291', 'Marrom'], Preto: ['2450295', 'Preto'], 'Rosê': ['2450312', 'Rosa'],
    }
    for (const [color, [id, name]] of Object.entries(expected)) {
      expect(attr(byColor(color), 'MAIN_COLOR')).toEqual({ id: 'MAIN_COLOR', value_id: id, value_name: name })
    }
  })

  it('escolha manual por cor vence a sugestão; valor inexistente bloqueia antes de chamar o canal', async () => {
    const ok = await make({ option_keys: ['c0'], option_attributes: { c0: [{ id: 'MAIN_COLOR', value_id: '2450278', value_name: 'Azul celeste' }] } })
    await send(ok)
    expect(attr(byColor('Azul Claro'), 'MAIN_COLOR')?.value_id).toBe('2450278')
    const bad = await make({ option_keys: ['c1'], offer_key: 'bad', option_attributes: { c1: [{ id: 'MAIN_COLOR', value_name: 'Furta-cor' }] } })
    expect((await look(bad)).items[0].blockers.join(' ')).toContain('Cor principal "Furta-cor" não é aceita')
  })

  it('sortido vai como Multicolorido, sem cor específica', async () => {
    await send(await make({ option_keys: ['kit400'], family_name: 'Kit 3 Sortido Invisible' }, { modality: 'mixed' }))
    const item = [...api.items.values()][0]
    expect(attr(item, 'MAIN_COLOR')?.value_id).toBe('46671867')
  })

  it.each([3, 5, 7, 10])('kit %i informa as peças e available_quantity é a quantidade de KITS', async (n) => {
    addProduct(600 + n, 'single_color', n, 'c4', 'Preto', 'Preto', `Kit ${n} Preto`)
    await send(await make({ option_keys: ['c4'], family_name: `Kit ${n} Invisible Low`, description: null,
      common_attributes: [...config().common_attributes, { id: 'PANTIES_NUMBER_BY_PACK', value_name: '1' }] }, { pieces: n }))
    const posted = [...api.items.values()].filter((i) => i.family_name === `Kit ${n} Invisible Low`)
    expect(posted).toHaveLength(2)
    for (const item of posted) {
      expect(attr(item, 'PANTIES_NUMBER_BY_PACK')?.value_name).toBe(String(n))
      expect(attr(item, 'IS_KIT')?.value_id).toBe('242085')
      expect(item.available_quantity).toBe(5)
    }
    const validated = api.calls.find((c) => c.url.endsWith('/items/validate'))
    expect(validated).toBeDefined()
    expect(listings.rows[0].metadata.description).toContain(`Quantidade: ${n} peças`)
  })

  it('nome de kit sem a quantidade não publica', async () => {
    await expect(send(await make({ family_name: 'Kit Invisible Low' }))).rejects.toThrow(/quantidade/)
    expect(posts()).toHaveLength(0)
  })

  it('oferta de cor exclusiva pode ter a cor no nome: publica, com aviso', async () => {
    const id = await make({ option_keys: ['c4'], family_name: 'Kit 3 Invisible Low Preto' })
    expect((await look(id)).errors).toEqual([])
    expect((await look(id)).warnings.join(' ')).toContain('contém a cor "Preto"')
    await send(id)
    expect(posts()).toHaveLength(2)
  })

  it('com várias cores, uma cor no nome continua bloqueada', async () => {
    await expect(send(await make({ family_name: 'Kit 3 Invisible Low Preto' }))).rejects.toThrow(/cor "Preto"/)
  })

  it('uma galeria por cor e quantidade serve os dois tamanhos, na oferta exclusiva e na de todas as cores', async () => {
    const gallery = { c4: ['p104'] }
    const only = await look(await make({ option_keys: ['c4'], option_pictures: gallery }))
    const all = await look(await make({ offer_key: 'all', option_pictures: gallery }))
    for (const items of [only.items, all.items.filter((i) => i.optionKey === 'c4')]) {
      expect(items.map((i) => i.pictures.map((p) => p.url))).toEqual([[url('p104')], [url('p104')]])
    }
  })

  it('403 de conta impedida: para no primeiro item e guarda causa, status e ids', async () => {
    api.accountBlock = ['address_pending']
    const { results, stopped } = await send(await make({}))
    expect(stopped).toBe(true)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ status: 'failed', reason: 'account_blocked' })
    expect(listings.rows[0].metadata.last_attempt).toMatchObject({
      http_status: 403, code: 'User is unable to list.', causes: ['address_pending'], request_id: 'req-abc-123', correlation_id: 'corr-9',
    })
    expect(listings.rows[0].last_error).toContain('address_pending')
    // histórico, não bloqueio permanente: liberada a conta, publica
    api.accountBlock = null
    await send(groups.groups[0].id)
    expect([...api.items.values()]).toHaveLength(12)
  })

  it('status.list.allow = false na conta: nada é enviado', async () => {
    const id = await make({})
    const blocked = { ...mlDeps(), resolveChannel: async () => ({ ...ctx(), listingBlock: ['address_pending'] }) }
    await expect(publishListingGroup(session, id, {}, blocked)).rejects.toThrow(/impedida de publicar \(address_pending\)/)
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('parcial: corrigir a cor completa os recusados sem recriar publicados nem vínculos', async () => {
    const id = await make({ option_attributes: { c0: [{ id: 'MAIN_COLOR', value_name: 'Furta-cor' }] } })
    await send(id)
    const published = listings.rows.filter((r) => r.external_listing_id).map((r) => [r.id, r.external_listing_id])
    expect(published).toHaveLength(10)
    const [offer] = await listOffers(COMPANY, mlDeps())
    expect(offer.items.filter((i) => i.listingId == null)).toHaveLength(2)

    const preview = await runBulk(session, [id], { type: 'publish' }, { preview: true }, mlDeps())
    expect(preview.every((r) => !r.ok && r.message.startsWith('Pendência atual'))).toBe(true)
    await runBulk(session, [id], { type: 'attributes', attributes: [{ id: 'MAIN_COLOR', value_id: '2450293', value_name: 'Azul' }], color: 'Azul Claro' }, {}, mlDeps())
    await runBulk(session, [id], { type: 'retry' }, {}, mlDeps())

    expect(posts()).toHaveLength(12)
    expect(listings.rows).toHaveLength(12)
    for (const [rowId, external] of published) expect(listings.rows.find((r) => r.id === rowId)!.external_listing_id).toBe(external)
    // publicados não recebem nenhum PUT
    expect(api.calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
  })

  it('vínculo de tentativa recusada aparece na oferta (não como avulso) e é reaproveitado', async () => {
    api.accountBlock = ['address_pending']
    const id = await make({ option_keys: ['c0'] })
    await send(id)
    const [offer] = await listOffers(COMPANY, mlDeps())
    expect(offer.items[0]).toMatchObject({ listingId: null, draftListingId: listings.rows[0].id })
    api.accountBlock = null
    await send(id)
    expect(listings.rows).toHaveLength(2)
  })

  it('cor sem galeria não herda a foto escolhida para outra cor do mesmo produto', async () => {
    const shared = { productId: 100, variationId: null, kind: 'kit' as const, label: '' }
    photos = [{ ...shared, publicId: 'preta', url: url('preta'), optionKey: 'c0' }]
    const [first, second] = (await look(await make({ option_keys: ['c0', 'c1'], option_pictures: { c1: ['preta'] } }))).items
      .filter((i) => i.sizeId === 1)
    expect(first.pictures).toHaveLength(0)
    expect(second.pictures).toHaveLength(1)
  })

  it('pacote de envio sem unidade é pendência; completo não gera aviso', async () => {
    const pack = (v: string[]) => ['HEIGHT', 'WIDTH', 'LENGTH', 'WEIGHT'].map((d, i) => ({ id: `SELLER_PACKAGE_${d}`, value_name: v[i] }))
    const bad = await make({ option_keys: ['c0'], common_attributes: [...config().common_attributes, ...pack(['5', '20 cm', '25 cm', '200 g'])] })
    expect((await look(bad)).items[0].blockers.join(' ')).toContain('SELLER_PACKAGE_HEIGHT')
    const good = await make({ option_keys: ['c0'], offer_key: 'ok', common_attributes: [...config().common_attributes, ...pack(['5 cm', '20 cm', '25 cm', '200 g'])] })
    expect((await look(good)).items[0].warnings.join(' ')).not.toContain('Pacote')
  })
})
