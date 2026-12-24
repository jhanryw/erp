/**
 * Componentes EFETIVAMENTE consumidos em vendas de kit (snapshot), em texto
 * para venda e pedidos. Somente leitura; vale para qualquer canal.
 */
import { createAdminClient } from '@/lib/supabase/admin'

export interface SoldComponentRow {
  sale_item_id: number
  component_product_variation_id: number
  quantity: number
  kit_unit_index?: number | null
}

/** "3× IL-PRETA-M · 2× IL-NUDE-M"; sortido com mais de um kit: "Kit 1: … | Kit 2: …". */
export function describeSoldComponents(rows: SoldComponentRow[], skuOf: (variationId: number) => string): string {
  const units = new Map<number, Map<number, number>>()
  for (const r of rows) {
    const unit = r.kit_unit_index ?? 0
    const comps = units.get(unit) ?? new Map<number, number>()
    comps.set(r.component_product_variation_id, (comps.get(r.component_product_variation_id) ?? 0) + r.quantity)
    units.set(unit, comps)
  }
  return [...units].sort((a, b) => a[0] - b[0]).map(([unit, comps]) => {
    const text = [...comps].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id, q]) => `${q}× ${skuOf(id)}`).join(' · ')
    return units.size > 1 && unit > 0 ? `Kit ${unit}: ${text}` : text
  }).join(' | ')
}

/** sale_id → (sale_item_id → descrição). Falha de leitura → vazio (informação auxiliar). */
export async function loadSoldComponents(companyId: number, saleIds: number[]): Promise<Map<number, Map<number, string>>> {
  const out = new Map<number, Map<number, string>>()
  if (saleIds.length === 0) return out
  const admin = createAdminClient() as any
  const { data, error } = await admin.from('sale_item_components').select('*').eq('company_id', companyId).in('sale_id', saleIds).limit(5000)
  if (error || !data?.length) return out
  const rows = data as Array<SoldComponentRow & { sale_id: number }>
  const ids = [...new Set(rows.map((r) => r.component_product_variation_id))]
  const { data: vars } = await admin.from('product_variations').select('id, sku_variation').in('id', ids)
  const sku = new Map(((vars ?? []) as Array<{ id: number; sku_variation: string }>).map((v) => [v.id, v.sku_variation]))
  for (const saleId of new Set(rows.map((r) => r.sale_id))) {
    const items = new Map<number, string>()
    for (const itemId of new Set(rows.filter((r) => r.sale_id === saleId).map((r) => r.sale_item_id))) {
      items.set(itemId, describeSoldComponents(rows.filter((r) => r.sale_item_id === itemId), (id) => sku.get(id) ?? `#${id}`))
    }
    out.set(saleId, items)
  }
  return out
}
