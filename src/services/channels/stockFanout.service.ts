/**
 * stock.changed → canais. Único ponto que leva mudanças de estoque do core
 * aos marketplaces; importadores de pedido NUNCA empurram estoque.
 *
 *   1. core: rpc_process_stock_availability_changes recalcula a
 *      disponibilidade (kits dependentes incluídos) e, na MESMA transação,
 *      marca channel_listings.stock_sync_pending dos anúncios afetados;
 *   2. Nuvemshop: variações alteradas → push de estoque (serviço existente);
 *   3. Marketplace Hub: anúncios pendentes → quantidade ABSOLUTA atual
 *      (syncListing quantityOnly). A marca é limpa ANTES do envio e
 *      restaurada se falhar — mudança nova durante o envio remarca e
 *      nunca se perde.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { processStockAvailabilityChanges } from '@/services/inventory/availability.service'
import { pushMultipleVariantStocksToNuvemshop } from '@/lib/services/nuvemshopSyncService'
import { syncListing, type ListingsServiceDeps } from './listings.service'

export interface PendingListing {
  id: number
  company_id: number
}

export interface StockFanoutDeps {
  processAvailability?: (limit: number, workerId: string) => Promise<{ ok: boolean; changedVariationIds: number[]; error?: string }>
  pushNuvemshop?: (variationIds: number[]) => Promise<void>
  listPending?: (limit: number) => Promise<PendingListing[]>
  setPending?: (listingId: number, pending: boolean) => Promise<void>
  syncQuantity?: (companyId: number, listingId: number) => Promise<void>
  listingsDeps?: ListingsServiceDeps
  /** Variações (dentre as informadas) com mudança a partir de `since`. */
  changedSince?: (variationIds: number[], since: string) => Promise<number[]>
  env?: Record<string, string | undefined>
}

export interface StockFanoutResult {
  changedVariations: number
  nuvemshopPushed: number
  listingsSynced: number
  listingsFailed: number
  errors: string[]
}

export async function runStockChannelFanout(workerId: string, limit = 200, deps: StockFanoutDeps = {}): Promise<StockFanoutResult> {
  const d = {
    processAvailability: deps.processAvailability ?? defaultProcessAvailability,
    pushNuvemshop: deps.pushNuvemshop ?? ((ids: number[]) => pushMultipleVariantStocksToNuvemshop(ids, { eventType: 'stock_push_erp' })),
    listPending: deps.listPending ?? defaultListPending,
    setPending: deps.setPending ?? defaultSetPending,
    syncQuantity: deps.syncQuantity ?? (async (companyId: number, listingId: number) => { await syncListing(companyId, listingId, deps.listingsDeps, { quantityOnly: true }) }),
  }
  const result: StockFanoutResult = { changedVariations: 0, nuvemshopPushed: 0, listingsSynced: 0, listingsFailed: 0, errors: [] }

  const avail = await d.processAvailability(Math.max(limit, 1) * 5, workerId)
  if (!avail.ok) result.errors.push(`disponibilidade: ${avail.error ?? 'falhou'}`)
  result.changedVariations = avail.changedVariationIds.length

  if (avail.changedVariationIds.length > 0) {
    try {
      // Corte opcional: mudanças acumuladas antes dele recalculam disponibilidade
      // e Mercado Livre, mas não são reenviadas à Nuvemshop.
      const since = (deps.env ?? process.env).STOCK_FANOUT_NUVEMSHOP_SINCE?.trim()
      let ids = avail.changedVariationIds
      if (since) {
        if (Number.isNaN(Date.parse(since))) throw new Error('STOCK_FANOUT_NUVEMSHOP_SINCE inválida (use ISO 8601); nada enviado.')
        ids = await (deps.changedSince ?? defaultChangedSince)(ids, since)
      }
      if (ids.length) await d.pushNuvemshop(ids)
      result.nuvemshopPushed = ids.length
    } catch (err) {
      result.errors.push(`nuvemshop: ${err instanceof Error ? err.message : 'erro'}`)
    }
  }

  for (const l of await d.listPending(limit)) {
    await d.setPending(l.id, false)
    try {
      await d.syncQuantity(l.company_id, l.id)
      result.listingsSynced++
    } catch (err) {
      await d.setPending(l.id, true)
      result.listingsFailed++
      result.errors.push(`anúncio ${l.id}: ${err instanceof Error ? err.message : 'erro'}`)
    }
  }
  return result
}

async function defaultProcessAvailability(limit: number, workerId: string) {
  const res = await processStockAvailabilityChanges(limit, workerId)
  if (!res.ok) return { ok: false, changedVariationIds: [], error: res.error }
  return { ok: true, changedVariationIds: (res.data.changed_variation_ids ?? []).map(Number) }
}

async function defaultChangedSince(variationIds: number[], since: string): Promise<number[]> {
  const admin = createAdminClient() as any
  const found = new Set<number>()
  for (let i = 0; i < variationIds.length; i += 100) {
    const chunk = variationIds.slice(i, i + 100)
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from('stock_availability_changes')
        .select('id, product_variation_id').in('product_variation_id', chunk).gte('created_at', since)
        .order('id').range(from, from + 999)
      if (error) throw new Error(error.message)
      for (const r of data ?? []) found.add(Number(r.product_variation_id))
      if ((data?.length ?? 0) < 1000) break
    }
  }
  return variationIds.filter((id) => found.has(id))
}

async function defaultListPending(limit: number): Promise<PendingListing[]> {
  const admin = createAdminClient() as any
  const { data, error } = await admin.from('channel_listings')
    .select('id, company_id')
    .eq('stock_sync_pending', true)
    // Fan-out de estoque para Shopee é Fase 5: só Mercado Livre por enquanto.
    .eq('provider', 'mercadolivre')
    .order('updated_at', { ascending: true })
    .limit(limit)
  if (error) throw new Error(error.message)
  return data ?? []
}

async function defaultSetPending(listingId: number, pending: boolean): Promise<void> {
  const admin = createAdminClient() as any
  const { error } = await admin.from('channel_listings').update({ stock_sync_pending: pending }).eq('id', listingId)
  if (error) throw new Error(error.message)
}
