import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createAdminClient } from '@/lib/supabase/admin'
import { createFakeAdmin, type FakeTables } from '@/services/wholesale/fakeSupabase.testutil'
import { clearFamilyWidgetCache, getFamilyWidgetPayload, type FamilyWidgetDeps } from './familyWidget.service'
import { findNuvemshopMappingsByRemoteProduct, listNuvemshopMappingsForCompany } from './mappings.service'
import { getProductFamily } from '@/services/catalog/productFamilies'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

// Cadeia REAL: produto_map → produto do ERP → grupo → irmãos → produto_map dos irmãos.
// Só a loja (API Nuvemshop) e a resolução do tenant são substituídas.
let tables: FakeTables
const CREDS = { storeId: '999', accessToken: 'x' }

function product(id: number, name: string, color: string | null, group: number | null, extra: Record<string, unknown> = {}) {
  tables.products.push({ id, name, company_id: 1, active: true, wholesale_enabled: false, color_group_id: group, ...extra })
  tables.product_variations.push({ id: id * 10, product_id: id, sku_variation: `S${id}`, active: true })
  if (color) {
    tables.product_variation_attributes.push({ product_variation_id: id * 10, variation_type_id: 1, variation_value_id: id })
    tables.variation_values.push({ id, value: color })
  }
  tables.produto_map.push({ id: id * 100, produto_id: id, source: 'nuvemshop', product_variation_id: null, external_id: String(5000 + id), external_variant_id: null, last_stock_synced_at: null })
  tables.produto_map.push({ id: id * 100 + 1, produto_id: id, source: 'nuvemshop', product_variation_id: id * 10, external_id: String(5000 + id), external_variant_id: String(9000 + id), last_stock_synced_at: null })
}

const remote = (id: number, over: Record<string, unknown> = {}) => ({
  id, name: { pt: `Nuance do Fio ${id}` }, variants: [{ id: id * 10, stock: 4 }],
  images: [{ id: 1, src: `https://cdn.exemplo/${id}.jpg`, position: 1 }], canonical_url: `https://loja.exemplo/produtos/nuance-${id}/`, published: true, ...over,
}) as any

function deps(getRemote: FamilyWidgetDeps['getRemoteProduct']): FamilyWidgetDeps {
  return {
    resolveContext: vi.fn(async () => ({ ok: true, data: { companyId: 1, storeId: '999', integrationId: null, source: 'legacy_env', credentials: CREDS } })) as any,
    findMappings: findNuvemshopMappingsByRemoteProduct,
    listMappings: listNuvemshopMappingsForCompany,
    getFamily: getProductFamily,
    getRemoteProduct: getRemote,
    now: () => 1_000,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  clearFamilyWidgetCache()
  tables = {
    variation_types: [{ id: 1, name: 'Cor' }], variation_values: [], product_variation_attributes: [],
    products: [], product_variations: [], produto_map: [],
    product_color_groups: [{ id: 7, company_id: 1, name: 'Nuance do Fio' }],
  }
  ;(createAdminClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => createFakeAdmin(tables))
  product(1, 'Nuance do Fio Preto', 'Preto', 7)
  product(2, 'Nuance do Fio Branco', 'Branco', 7)
  product(3, 'Nuance do Fio Vermelho', 'Vermelho', 7)
  product(4, 'Produto Solto', 'Azul', null)
})

describe('/api/public/familia — cadeia completa sobre dados simulados', () => {
  it('pelo id do produto NA NUVEMSHOP (5001) acha o produto do ERP e devolve os demais do grupo', async () => {
    const getRemote = vi.fn(async (id: string) => remote(Number(id)))
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5001' }, deps(getRemote))
    expect(out.items.map((i) => i.color)).toEqual(['Branco', 'Vermelho'])
    expect(out.items.map((i) => i.url)).toEqual(['https://loja.exemplo/produtos/nuance-5002/', 'https://loja.exemplo/produtos/nuance-5003/'])
    expect(out.items[0].image).toBe('https://cdn.exemplo/5002.jpg')
    expect(getRemote.mock.calls.map((c) => c[0]).sort()).toEqual(['5002', '5003']) // nunca consulta o próprio produto nem o solto
  })

  it('o mesmo resultado vale a partir de qualquer cor do grupo', async () => {
    const getRemote = vi.fn(async (id: string) => remote(Number(id)))
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5003' }, deps(getRemote))
    expect(out.items.map((i) => i.color)).toEqual(['Branco', 'Preto'])
  })

  it('produto SEM grupo → nada; produto que não existe no mapeamento → nada', async () => {
    const getRemote = vi.fn(async (id: string) => remote(Number(id)))
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5004' }, deps(getRemote))).items).toEqual([])
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '424242' }, deps(getRemote))).items).toEqual([])
    expect(getRemote).not.toHaveBeenCalled()
  })

  it('irmão indisponível (sem estoque), não publicado, inativo no ERP ou sem mapeamento → não aparece', async () => {
    tables.products.find((p) => p.id === 3)!.active = false          // inativo no ERP
    const getRemote = vi.fn(async (id: string) => id === '5002' ? remote(5002, { variants: [{ id: 1, stock: 0 }] }) : remote(Number(id)))
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5001' }, deps(getRemote))).items).toEqual([])

    clearFamilyWidgetCache()
    tables.products.find((p) => p.id === 3)!.active = true
    const getRemote2 = vi.fn(async (id: string) => remote(Number(id), id === '5003' ? { published: false } : {}))
    const second = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5001' }, deps(getRemote2))
    expect(second.items.map((i) => i.color)).toEqual(['Branco'])

    clearFamilyWidgetCache()
    tables.produto_map = tables.produto_map.filter((r) => r.produto_id !== 2)  // Branco nunca foi publicado
    const third = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5001' }, deps(async (id) => remote(Number(id))))
    expect(third.items.map((i) => i.color)).toEqual(['Vermelho'])
  })

  it('a resposta pública NÃO contém dado interno (ids do ERP, SKU, preço, custo, estoque, ids de variante)', async () => {
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5001' }, deps(async (id) => remote(Number(id))))
    const text = JSON.stringify(out)
    for (const forbidden of ['S2', 'S3', 'sku', 'price', 'cost', 'stock', 'company', 'color_group', 'variation', '9002', 'token']) {
      expect(text.toLowerCase()).not.toContain(forbidden.toLowerCase())
    }
    expect(Object.keys(out.items[0]).sort()).toEqual(['color', 'image', 'name', 'url'])
  })

  it('grupo de outra empresa nunca vaza: produto da empresa 2 com o mesmo grupo não aparece', async () => {
    tables.products.push({ id: 50, name: 'Outra empresa', company_id: 2, active: true, wholesale_enabled: false, color_group_id: 7 })
    tables.produto_map.push({ id: 5000, produto_id: 50, source: 'nuvemshop', product_variation_id: null, external_id: '5050', external_variant_id: null, last_stock_synced_at: null })
    const getRemote = vi.fn(async (id: string) => remote(Number(id)))
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5001' }, deps(getRemote))
    expect(getRemote.mock.calls.map((c) => c[0])).not.toContain('5050')
    expect(out.items).toHaveLength(2)
  })

  it('a resposta de "não mapeado" fica em cache curto e o cache tem teto (id vem da URL pública)', async () => {
    const d = deps(async (id) => remote(Number(id)))
    for (let i = 0; i < 700; i++) await getFamilyWidgetPayload({ storeId: '999', remoteProductId: String(800000 + i) }, d)
    expect(d.findMappings).toBeDefined()
    const probe = vi.fn(findNuvemshopMappingsByRemoteProduct)
    await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '800699' }, { ...d, findMappings: probe as any })
    expect(probe).not.toHaveBeenCalled() // ainda no cache (entradas recentes preservadas)
    await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '800000' }, { ...d, findMappings: probe as any })
    expect(probe).toHaveBeenCalledTimes(1) // a mais antiga foi descartada pelo teto
  })
})
