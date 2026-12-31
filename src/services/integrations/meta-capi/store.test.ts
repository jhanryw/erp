import { describe, expect, it, vi } from 'vitest'

// Fake mínimo do supabase-js: registra o que foi pedido e devolve linhas fixas.
const calls = vi.hoisted(() => [] as { table: string; select?: string; filters: [string, unknown][] }[])
const data = vi.hoisted(() => ({
  sales: [{
    id: 7, company_id: 1, sale_number: 'SNT-7', status: 'paid', total: '90.00', payment_method: 'pix', sales_channel: 'pos',
    sale_origin: 'instagram', notes: null, created_at: '2026-12-29T10:00:00Z', sale_payments: [{ method: 'pix', net_amount: '90.00' }],
    customers: { id: 3, name: 'Ana', cpf: null, phone: '84991234567', email: null, city: 'Natal', state: 'RN', is_anonymous: false },
  }],
  shipments: [{ order_id: 7, delivery_mode: 'delivery' }],
  pedidos: [],
  sale_recipients: [{ sale_id: 7, cep: '59000000' }],
  customer_addresses: [{ customer_id: 3, cep: '11111111' }],
}) as Record<string, unknown[]>)

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      const call = { table, select: undefined as string | undefined, filters: [] as [string, unknown][] }
      calls.push(call)
      const result = table === 'sale_refunds'
        ? { data: null, error: { code: '42P01', message: 'relation does not exist' } }
        : { data: data[table], error: null }
      const q: any = {
        select: (s: string) => { call.select = s; return q },
        eq: (c: string, v: unknown) => { call.filters.push([c, v]); return q },
        in: (c: string, v: unknown) => { call.filters.push([c, v]); return q },
        order: () => q, range: () => q, gte: () => q, lte: () => q,
        then: (ok: (r: unknown) => unknown) => Promise.resolve(result).then(ok),
      }
      return q
    },
  }),
}))

import { supabaseMetaCapiStore } from './store'

describe('store da Meta CAPI', () => {
  it('monta a venda filtrando por empresa e ligando entrega por order_id', async () => {
    const [sale] = await supabaseMetaCapiStore.loadSales(1)
    expect(sale).toMatchObject({
      id: 7, total: 90, deliveryMode: 'delivery', hasNuvemshopOrder: false, refundedAmount: 0,
      payments: [{ method: 'pix', netAmount: 90 }], customer: { id: 3, zip: '59000000' },
    })
    expect(calls.find((c) => c.table === 'sales')!.filters).toContainEqual(['company_id', 1])
    expect(calls.find((c) => c.table === 'shipments')).toMatchObject({ select: 'order_id, delivery_mode', filters: [['order_id', [7]]] })
  })
})
