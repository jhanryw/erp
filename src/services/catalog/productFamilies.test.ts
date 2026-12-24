import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createAdminClient } from '@/lib/supabase/admin'
import { createFakeAdmin, type FakeTables } from '@/services/wholesale/fakeSupabase.testutil'
import { getProductFamily, getProductFamilies, getRelatedProducts, loadProductColors } from './productFamilies'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

const A = 1
const B = 2
let tables: FakeTables

function addProduct(id: number, name: string, color: string | null, opts: { company?: number; group?: number | null; active?: boolean } = {}) {
  tables.products.push({ id, name, company_id: opts.company ?? A, active: opts.active ?? true, wholesale_enabled: false, color_group_id: opts.group ?? null })
  tables.product_variations.push({ id: id * 10, product_id: id, sku_variation: `S${id}`, active: true })
  if (color) {
    tables.product_variation_attributes.push({ product_variation_id: id * 10, variation_type_id: 1, variation_value_id: id })
    tables.variation_values.push({ id, value: color })
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  tables = {
    variation_types: [{ id: 1, name: 'Cor' }], variation_values: [], product_variation_attributes: [],
    products: [], product_variations: [],
    product_color_groups: [{ id: 7, company_id: A, name: 'Nuance do Fio' }, { id: 8, company_id: B, name: 'Outro' }],
  }
  ;(createAdminClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => createFakeAdmin(tables))
})

describe('família de produtos (neutra de canal)', () => {
  it('devolve todos os produtos do grupo com a cor de cada um, ordenados por cor', async () => {
    addProduct(1, 'Nuance do Fio Preto', 'Preto', { group: 7 })
    addProduct(2, 'Nuance do Fio Branco', 'Branco', { group: 7 })
    addProduct(3, 'Nuance do Fio Vermelho', 'Vermelho', { group: 7 })
    const family = await getProductFamily(A, 2)
    expect(family?.groupId).toBe(7)
    expect(family?.name).toBe('Nuance do Fio')
    expect(family?.members.map((m) => [m.productId, m.color])).toEqual([[2, 'Branco'], [1, 'Preto'], [3, 'Vermelho']])
  })

  it('cada cor segue um produto independente: ids distintos, nenhum dado de variação/estoque vaza', async () => {
    addProduct(1, 'Nuance do Fio Preto', 'Preto', { group: 7 })
    addProduct(2, 'Nuance do Fio Branco', 'Branco', { group: 7 })
    const family = await getProductFamily(A, 1)
    expect(new Set(family!.members.map((m) => m.productId)).size).toBe(2)
    expect(Object.keys(family!.members[0]).sort()).toEqual(['active', 'color', 'name', 'productId', 'wholesaleEnabled'])
  })

  it('getRelatedProducts exclui o próprio produto e, por padrão, os inativos', async () => {
    addProduct(1, 'Preto', 'Preto', { group: 7 })
    addProduct(2, 'Branco', 'Branco', { group: 7 })
    addProduct(3, 'Vermelho', 'Vermelho', { group: 7, active: false })
    expect((await getRelatedProducts(A, 1)).map((m) => m.productId)).toEqual([2])
    expect((await getRelatedProducts(A, 1, { onlyActive: false })).map((m) => m.productId).sort()).toEqual([2, 3])
  })

  it('produto sem grupo → null e lista vazia', async () => {
    addProduct(1, 'Solto', 'Preto')
    expect(await getProductFamily(A, 1)).toBeNull()
    expect(await getRelatedProducts(A, 1)).toEqual([])
  })

  it('isolamento entre empresas: grupo de outra empresa nunca aparece', async () => {
    addProduct(1, 'Preto A', 'Preto', { group: 7 })
    addProduct(2, 'Preto B', 'Preto', { company: B, group: 8 })
    expect(await getProductFamily(B, 1)).toBeNull()
    const f = await getProductFamily(A, 1)
    expect(f?.members.map((m) => m.productId)).toEqual([1])
  })

  it('consulta em lote devolve a família de cada produto sem uma consulta por produto', async () => {
    addProduct(1, 'Preto', 'Preto', { group: 7 })
    addProduct(2, 'Branco', 'Branco', { group: 7 })
    addProduct(3, 'Solto', 'Azul')
    const map = await getProductFamilies(A, [1, 2, 3])
    expect([...map.keys()].sort()).toEqual([1, 2])
    expect(map.get(1)).toBe(map.get(2))
  })

  it('produto com mais de uma cor nas variações fica sem cor (null), sem quebrar', async () => {
    addProduct(1, 'Multi', 'Preto', { group: 7 })
    tables.product_variations.push({ id: 11, product_id: 1, sku_variation: 'S1b', active: true })
    tables.product_variation_attributes.push({ product_variation_id: 11, variation_type_id: 1, variation_value_id: 99 })
    tables.variation_values.push({ id: 99, value: 'Branco' })
    expect((await loadProductColors(createAdminClient() as any, [1])).get(1)).toBeUndefined()
  })

  it('migration ausente (tabela/coluna inexistente) → sem família, sem erro', async () => {
    ;(createAdminClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => ({
      from: () => {
        const q: any = { select: () => q, eq: () => q, in: () => q, order: () => q, range: () => Promise.resolve({ data: null, error: { code: '42703', message: 'column products.color_group_id does not exist' } }) }
        return q
      },
    }))
    expect(await getProductFamily(A, 1)).toBeNull()
  })
})
