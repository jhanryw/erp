/** Leitura do painel: contadores e histórico. Sem dados pessoais. */

import { createAdminClient } from '@/lib/supabase/admin'
import type { EventStatus } from './engine'

export interface HistoryItem {
  saleId: number
  saleNumber: string | null
  saleDate: string
  channel: string | null
  value: number
  status: EventStatus
  source: string
  actionSource: string | null
  attempts: number
  sentAt: string | null
  error: string | null
}

export interface DashboardData {
  counts: Record<EventStatus, number>
  sentValue: number
  lastSentAt: string | null
  lastErrorAt: string | null
  total: number
  items: HistoryItem[]
}

const PAGE_SIZE = 50

export async function getMetaDashboard(companyId: number, page = 1, status?: EventStatus): Promise<DashboardData> {
  const admin = createAdminClient() as any
  const statuses: EventStatus[] = ['pending', 'processing', 'sent', 'failed', 'skipped', 'too_old']
  const counts = {} as Record<EventStatus, number>
  await Promise.all(statuses.map(async (s) => {
    const { count, error } = await admin.from('meta_capi_events')
      .select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('status', s)
    if (error) throw new Error(error.message)
    counts[s] = count ?? 0
  }))

  let sentValue = 0
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from('meta_capi_events').select('value')
      .eq('company_id', companyId).eq('status', 'sent').order('id').range(from, from + 999)
    if (error) throw new Error(error.message)
    sentValue += (data ?? []).reduce((sum: number, r: { value: number }) => sum + Number(r.value), 0)
    if ((data?.length ?? 0) < 1000) break
  }

  const latest = async (column: 'sent_at' | 'updated_at', filter: (q: any) => any): Promise<string | null> => {
    const { data } = await filter(admin.from('meta_capi_events').select(column).eq('company_id', companyId))
      .order(column, { ascending: false }).limit(1)
    return data?.[0]?.[column] ?? null
  }
  const [lastSentAt, lastErrorAt] = await Promise.all([
    latest('sent_at', (q) => q.eq('status', 'sent')),
    latest('updated_at', (q) => q.in('status', ['failed', 'pending']).not('last_error', 'is', null)),
  ])

  let query = admin.from('meta_capi_events')
    .select('sale_id, value, status, source, action_source, attempts, sent_at, last_error, event_time, sales(sale_number, sales_channel)', { count: 'exact' })
    .eq('company_id', companyId)
  if (status) query = query.eq('status', status)
  const { data, count, error } = await query
    .order('event_time', { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)
  if (error) throw new Error(error.message)

  return {
    counts,
    sentValue: Math.round(sentValue * 100) / 100,
    lastSentAt,
    lastErrorAt,
    total: count ?? 0,
    items: (data ?? []).map((r: any) => ({
      saleId: r.sale_id,
      saleNumber: r.sales?.sale_number ?? null,
      saleDate: r.event_time,
      channel: r.sales?.sales_channel ?? null,
      value: Number(r.value),
      status: r.status,
      source: r.source,
      actionSource: r.action_source,
      attempts: r.attempts,
      sentAt: r.sent_at,
      error: r.last_error,
    })),
  }
}
