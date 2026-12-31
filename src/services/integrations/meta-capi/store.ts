/** Acesso Supabase (service_role) da Meta CAPI. Toda query filtra por empresa. */

import { createAdminClient } from '@/lib/supabase/admin'
import type { SaleRecord } from '@/lib/meta-capi/eligibility'
import type { EventPatch, LedgerRow, MetaCapiStore, NewEvent } from './engine'

const PAGE = 1000
const IN_CHUNK = 200

const chunks = <T,>(list: T[]) =>
  Array.from({ length: Math.ceil(list.length / IN_CHUNK) }, (_, i) => list.slice(i * IN_CHUNK, (i + 1) * IN_CHUNK))

type Query = { data: any[] | null; error: { code?: string; message: string } | null }

async function paginate(build: (from: number, to: number) => PromiseLike<Query>): Promise<any[]> {
  const all: any[] = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await build(offset, offset + PAGE - 1)
    if (error) throw new Error(`Meta CAPI: ${error.message}`)
    all.push(...(data ?? []))
    if ((data?.length ?? 0) < PAGE) return all
  }
}

/** `optional`: a tabela pode não existir neste ambiente (migration pendente). */
async function related(table: string, columns: string, key: string, ids: number[], optional = false): Promise<any[]> {
  const admin = createAdminClient() as any
  const all: any[] = []
  for (const part of chunks(ids)) {
    const { data, error } = (await admin.from(table).select(columns).in(key, part)) as Query
    if (error) {
      if (optional && (error.code === '42P01' || error.code === 'PGRST205')) return []
      // Sem essa leitura a elegibilidade ficaria errada: melhor não enviar nada.
      throw new Error(`Meta CAPI (${table}): ${error.message}`)
    }
    all.push(...(data ?? []))
  }
  return all
}

async function loadSales(companyId: number, filter: { from?: string; to?: string; ids?: number[] } = {}): Promise<SaleRecord[]> {
  const admin = createAdminClient() as any
  const select = () => admin
    .from('sales')
    .select(
      'id, company_id, sale_number, status, total, payment_method, sales_channel, sale_origin, notes, created_at, ' +
      'customers(id, name, cpf, phone, email, city, state, is_anonymous), sale_payments(method, net_amount)',
    )
    .eq('company_id', companyId)
    .order('id', { ascending: true })

  let rows: any[] = []
  if (filter.ids) {
    for (const part of chunks(filter.ids)) rows.push(...(await paginate((a, b) => select().in('id', part).range(a, b))))
  } else {
    rows = await paginate((a, b) => {
      let q = select()
      if (filter.from) q = q.gte('created_at', filter.from)
      if (filter.to) q = q.lte('created_at', filter.to)
      return q.range(a, b)
    })
  }
  if (!rows.length) return []

  const saleIds = rows.map((r) => r.id as number)
  const customerIds = [...new Set(rows.map((r) => r.customers?.id as number | undefined).filter(Boolean))] as number[]
  const [shipments, pedidos, recipients, addresses, refunds] = await Promise.all([
    related('shipments', 'order_id, delivery_mode', 'order_id', saleIds), // shipments liga à venda por order_id
    related('pedidos', 'sale_id', 'sale_id', saleIds),
    related('sale_recipients', 'sale_id, cep', 'sale_id', saleIds, true),
    related('customer_addresses', 'customer_id, cep', 'customer_id', customerIds),
    related('sale_refunds', 'sale_id, amount', 'sale_id', saleIds, true),
  ])

  const delivery = new Map<number, string>()
  for (const s of shipments) if (delivery.get(s.order_id) !== 'delivery') delivery.set(s.order_id, s.delivery_mode)
  const nuvemshop = new Set(pedidos.map((p) => p.sale_id))
  const saleCep = new Map(recipients.map((r) => [r.sale_id, r.cep]))
  const customerCep = new Map(addresses.map((a) => [a.customer_id, a.cep]))
  const refunded = new Map<number, number>()
  for (const r of refunds) refunded.set(r.sale_id, (refunded.get(r.sale_id) ?? 0) + Number(r.amount))

  return rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    saleNumber: r.sale_number,
    status: r.status,
    total: Number(r.total),
    paymentMethod: r.payment_method,
    salesChannel: r.sales_channel,
    saleOrigin: r.sale_origin,
    notes: r.notes,
    createdAt: r.created_at,
    deliveryMode: delivery.get(r.id) ?? null,
    hasNuvemshopOrder: nuvemshop.has(r.id),
    payments: (r.sale_payments ?? []).map((p: any) => ({ method: p.method, netAmount: Number(p.net_amount) })),
    refundedAmount: refunded.get(r.id) ?? 0,
    customer: r.customers
      ? {
          id: r.customers.id,
          name: r.customers.name,
          cpf: r.customers.cpf,
          phone: r.customers.phone,
          email: r.customers.email,
          city: r.customers.city,
          state: r.customers.state,
          zip: saleCep.get(r.id) ?? customerCep.get(r.customers.id) ?? null,
          isAnonymous: r.customers.is_anonymous === true,
        }
      : null,
  }))
}

export const supabaseMetaCapiStore: MetaCapiStore = {
  loadSales,

  async listLedger(companyId) {
    const admin = createAdminClient() as any
    return paginate((a, b) =>
      admin.from('meta_capi_events').select('id, sale_id, status, source, attempts')
        .eq('company_id', companyId).order('id', { ascending: true }).range(a, b),
    ) as Promise<LedgerRow[]>
  },

  async insertIgnore(rows: NewEvent[]) {
    const admin = createAdminClient() as any
    const { data, error } = (await admin
      .from('meta_capi_events')
      .upsert(rows, { onConflict: 'company_id,sale_id', ignoreDuplicates: true })
      .select('id')) as Query
    if (error) throw new Error(`Meta CAPI (fila): ${error.message}`)
    return data?.length ?? 0
  },

  async claim(companyId, sources, limit, workerId) {
    const admin = createAdminClient() as any
    const { data, error } = (await admin.rpc('rpc_meta_capi_claim', {
      p_company_id: companyId, p_sources: sources, p_limit: limit, p_worker_id: workerId,
    })) as Query
    if (error) throw new Error(`Meta CAPI (claim): ${error.message}`)
    return (data ?? []) as LedgerRow[]
  },

  async update(companyId: number, ids: number[], patch: EventPatch) {
    const admin = createAdminClient() as any
    for (const part of chunks(ids)) {
      const { error } = (await admin.from('meta_capi_events').update(patch).eq('company_id', companyId).in('id', part)) as Query
      if (error) throw new Error(`Meta CAPI (atualização): ${error.message}`)
    }
  },
}
