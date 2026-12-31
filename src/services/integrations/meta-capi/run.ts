/** Um ciclo do job: enfileira vendas novas e envia a fila, por empresa. */

import { listMetaCompanyIds, loadMetaConfig, setMetaError } from './config'
import { enqueueNewSales, graphSender, processQueue, type CycleResult } from './engine'
import { supabaseMetaCapiStore as store } from './store'

export async function runMetaCapiCycle(workerId: string) {
  const results: (CycleResult & { companyId: number; enqueued: number })[] = []
  const errors: { companyId: number; error: string }[] = []

  for (const companyId of await listMetaCompanyIds()) {
    try {
      const loaded = await loadMetaConfig(companyId)
      if (!loaded?.config) continue
      const enqueued = await enqueueNewSales(store, loaded.config)
      const cycle = await processQueue(store, loaded.config, graphSender(loaded.config), workerId)
      if (cycle.authError) await setMetaError(companyId, loaded.integrationId, cycle.authError)
      else if (cycle.sent && loaded.view.lastError) await setMetaError(companyId, loaded.integrationId, null)
      results.push({ companyId, enqueued, ...cycle })
    } catch (err) {
      errors.push({ companyId, error: err instanceof Error ? err.message : 'erro desconhecido' })
    }
  }
  return { results, errors }
}
