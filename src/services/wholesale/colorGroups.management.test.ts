import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createAdminClient } from '@/lib/supabase/admin'
import { createFakeAdmin, type FakeTables } from './fakeSupabase.testutil'
import { createColorGroup, listColorGroups, updateColorGroup } from './colorGroups'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

const A = 1
let tables: FakeTables

function addProduct(id: number, name: string, color: string | null, opts: { group?: number | null; active?: boolean; enabled?: boolean } = {}) {
  tables.products.push({ id, name, company_id: A, active: opts.active ?? true, wholesale_enabled: opts.enabled ?? false, color_group_id: opts.group ?? null })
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
    products: [], product_variations: [], product_color_groups: [{ id: 5, company_id: A, name: 'Nuance do Fio' }],
  }
  ;(createAdminClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => createFakeAdmin(tables))
})

describe('gestão dos grupos de cores — melhorias para todos os canais', () => {
  it('candidatos incluem produtos ativos FORA do atacado, com cor e indicador de atacado', async () => {
    addProduct(1, 'Nuance do Fio Preto', 'Preto', { enabled: false })
    addProduct(2, 'Nuance do Fio Branco', 'Branco', { enabled: true })
    addProduct(3, 'Inativo', 'Azul', { active: false })
    const o = await listColorGroups(A)
    expect(o.ungrouped.map((p) => p.id).sort()).toEqual([1, 2])
    expect(o.ungrouped.find((p) => p.id === 1)).toMatchObject({ color: 'Preto', wholesaleEnabled: false })
  })

  it('sugere nome-base também para produtos que não estão no atacado', async () => {
    addProduct(1, 'Nuance do Fio Preto', 'Preto')
    addProduct(2, 'Nuance do Fio Branco', 'Branco')
    addProduct(3, 'Nuance do Fio Vermelho', 'Vermelho')
    const o = await listColorGroups(A)
    expect(o.suggestions).toHaveLength(1)
    expect(o.suggestions[0].baseName).toBe('Nuance do Fio')
    expect(o.suggestions[0].products).toHaveLength(3)
  })

  it('membros do grupo trazem a cor e a lista avisa cor repetida (sem bloquear)', async () => {
    addProduct(1, 'Fio Preto', 'Preto', { group: 5 })
    addProduct(2, 'Fio Preto 2', 'preto', { group: 5 })
    addProduct(3, 'Fio Branco', 'Branco', { group: 5 })
    const o = await listColorGroups(A)
    expect(o.groups[0].members.map((m) => m.color).sort()).toEqual(['Branco', 'Preto', 'preto'])
    expect(o.groups[0].duplicateColors).toEqual(['Preto'])
  })

  it('agrupamento manual com nomes diferentes funciona; produto repetido na lista é gravado uma só vez', async () => {
    addProduct(1, 'Calcinha Canelada Preta', 'Preto')
    addProduct(2, 'Canelada Lilás Premium', 'Lilás')
    const created = await createColorGroup(A, 'Canelada', [1, 2, 2, 1])
    expect(created.ok).toBe(true)
    expect(tables.products.filter((p) => p.color_group_id != null).map((p) => p.id).sort()).toEqual([1, 2])
    const o = await listColorGroups(A)
    expect(o.groups.find((g) => g.name === 'Canelada')?.members).toHaveLength(2)
  })

  it('agrupar não altera ids, SKUs nem variações dos produtos', async () => {
    addProduct(1, 'A Preto', 'Preto'); addProduct(2, 'A Branco', 'Branco')
    const before = JSON.stringify({ v: tables.product_variations, ids: tables.products.map((p) => p.id) })
    await createColorGroup(A, 'A', [1, 2])
    await updateColorGroup(A, 6, { productIds: [1, 2] })
    expect(JSON.stringify({ v: tables.product_variations, ids: tables.products.map((p) => p.id) })).toBe(before)
  })

  it('produto já em outro grupo não entra em um segundo grupo', async () => {
    addProduct(1, 'A Preto', 'Preto', { group: 5 }); addProduct(2, 'A Branco', 'Branco'); addProduct(3, 'B', 'Azul')
    const r = await createColorGroup(A, 'Novo', [1, 2])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(409)
  })
})
