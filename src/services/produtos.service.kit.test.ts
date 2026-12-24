import { describe, it, expect, vi, beforeEach } from 'vitest'

const rows: Record<string, unknown> = {}
const touched: string[] = []
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      touched.push(table)
      const result = () => rows[table] ?? { data: [], count: 0, error: null }
      const q: any = new Proxy({}, {
        get: (_t, prop) => prop === 'then'
          ? (ok: (v: unknown) => unknown) => ok(result())
          : prop === 'maybeSingle' ? async () => result() : () => q,
      })
      return q
    },
  }),
}))

import { canDeleteProduct } from './produtos.service'

describe('exclusão de kit de família', () => {
  beforeEach(() => {
    for (const k of Object.keys(rows)) delete rows[k]
    touched.length = 0
    rows.product_variations = { data: [{ id: 1 }], error: null }
  })

  it('kit sem vendas e sem estoque é recusado (antes passava e era apagado em cascata)', async () => {
    rows.kit_specs = { data: { product_id: 10 }, error: null }
    const res = await canDeleteProduct(10)
    expect(res).toMatchObject({ ok: false, status: 409 })
    expect(touched).toEqual(['kit_specs'])
  })

  it('produto comum continua excluível', async () => {
    rows.kit_specs = { data: null, error: null }
    expect(await canDeleteProduct(11)).toMatchObject({ ok: true, data: { variationIds: [1] } })
  })

  it('erro ao consultar os kits impede a exclusão', async () => {
    rows.kit_specs = { data: null, error: { message: 'falhou' } }
    expect(await canDeleteProduct(12)).toMatchObject({ ok: false })
  })
})
