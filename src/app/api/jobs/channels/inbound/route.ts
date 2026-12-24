export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { runInboundCycle } from '@/services/channels/inboundCycle.service'

/**
 * Job: processa inbound_events pendentes (pedidos de marketplace) e roda o
 * fan-out de estoque para os canais; antes, recupera pedidos sem webhook. Mesma autenticação de /api/jobs/*
 * (Authorization: Bearer <CRON_SECRET>). Agendar a cada 1 minuto.
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('Authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const workerId = `cron-${randomUUID()}`
  try {
    const { inbound, fanout, recovery } = await runInboundCycle(workerId, { limit: 25, alwaysFanout: true, recoverOrders: true })
    // Total parado em 'dead' (null = não foi possível contar): para o monitor do job.
    let deadTotal: number | null = null
    try {
      const { count, error } = await (createAdminClient() as any).from('inbound_events')
        .select('id', { count: 'exact', head: true }).eq('provider', 'mercadolivre').eq('status', 'dead')
      if (!error) deadTotal = count ?? 0
    } catch { /* contagem não derruba o job */ }
    const summary = {
      worker_id: workerId,
      dead_events: deadTotal, claimed: inbound.claimed, processed: inbound.processed, failed: inbound.failed, dead: inbound.dead,
      stock_changed_variations: fanout?.changedVariations ?? 0, listings_synced: fanout?.listingsSynced ?? 0,
      listings_failed: fanout?.listingsFailed ?? 0,
      orders_recovered: recovery?.enqueued ?? 0, recovery_errors: recovery?.errors.length ?? (recovery === null ? 1 : 0),
    }
    console.log('[jobs/channels/inbound]', summary)
    return NextResponse.json({ ok: true, ...summary })
  } catch (err) {
    console.error('[jobs/channels/inbound] falhou', { worker_id: workerId, error: err instanceof Error ? err.message : 'erro' })
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
