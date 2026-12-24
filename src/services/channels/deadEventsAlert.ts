/** Aviso por push aos administradores quando um evento de marketplace vira 'dead'. */

import { sendPushNotification } from '@/lib/push/send'
import { createAdminClient } from '@/lib/supabase/admin'

export async function alertDeadEvents(eventIds: number[]): Promise<void> {
  const admin = createAdminClient() as any
  const { data, error } = await admin.from('inbound_events').select('company_id').in('id', eventIds)
  if (error) throw new Error(error.message)
  const perCompany = new Map<number, number>()
  for (const r of data ?? []) perCompany.set(r.company_id, (perCompany.get(r.company_id) ?? 0) + 1)
  for (const [companyId, n] of Array.from(perCompany)) {
    await sendPushNotification({
      companyId,
      roles: ['admin'],
      title: 'Mercado Livre: pedido não processado',
      body: `${n} evento(s) pararam após todas as tentativas. Verifique antes de vender o mesmo item.`,
      url: '/',
    })
  }
}
