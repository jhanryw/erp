/**
 * Um ciclo do Marketplace Hub: processa notificações pendentes e, se algum
 * pedido virou venda/cancelamento, roda o fan-out genérico de estoque
 * (stock.changed → canais). Usado pelo webhook (disparo imediato, sem
 * bloquear a resposta) e pelo job agendado (garantia).
 */

import { logMercadoLivre } from '@/lib/integrations/mercadolivre/log'
import { processInboundEvents, type InboundWorkerDeps, type ProcessInboundResult } from './inboundEvents.service'
import { alertDeadEvents } from './deadEventsAlert'
import { runOrderRecovery, type OrderRecoveryDeps, type OrderRecoveryResult } from './orderRecovery.service'
import { runStockChannelFanout, type StockFanoutDeps, type StockFanoutResult } from './stockFanout.service'

export async function runInboundCycle(
  workerId: string,
  opts: { limit?: number; alwaysFanout?: boolean; recoverOrders?: boolean; recovery?: OrderRecoveryDeps; inbound?: InboundWorkerDeps; fanout?: StockFanoutDeps; alertDead?: (eventIds: number[]) => Promise<void> } = {},
): Promise<{ inbound: ProcessInboundResult; fanout: StockFanoutResult | null; recovery?: OrderRecoveryResult | null }> {
  // Descobre pedidos sem notificação ANTES de processar a fila. Falha aqui não para o ciclo.
  let recovery: OrderRecoveryResult | null = null
  if (opts.recoverOrders) {
    try {
      recovery = await runOrderRecovery(opts.recovery)
      if (recovery.errors.length) console.error('[orderRecovery]', recovery.errors.join(' | '))
    } catch (err) {
      console.error('[orderRecovery] falhou', err instanceof Error ? err.message : 'erro')
    }
  }
  const inbound = await processInboundEvents(workerId, opts.limit ?? 10, opts.inbound)
  for (const o of inbound.outcomes) {
    logMercadoLivre(o.status === 'processed' ? 'mercadolivre.inbound.processed' : 'mercadolivre.inbound.failed', {
      event_id: o.eventId, action: o.action ?? o.status, reason: o.code ?? (o.error ? o.error.slice(0, 120) : null),
    })
  }
  const deadIds = inbound.outcomes.filter((o) => o.status === 'dead').map((o) => o.eventId)
  if (deadIds.length) {
    console.error('[inbound] eventos dead', { event_ids: deadIds })
    try {
      await (opts.alertDead ?? alertDeadEvents)(deadIds)
    } catch (err) {
      console.error('[inbound] aviso de dead falhou', err instanceof Error ? err.message : 'erro')
    }
  }
  const fanout = inbound.stockMayHaveChanged || opts.alwaysFanout ? await runStockChannelFanout(workerId, 200, opts.fanout) : null
  return opts.recoverOrders ? { inbound, fanout, recovery } : { inbound, fanout }
}
