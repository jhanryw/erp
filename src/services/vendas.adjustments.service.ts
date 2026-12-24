/**
 * Cancelamento parcial de itens de venda — camada de serviço.
 *
 * Toda a regra (valores, estoque, bloqueios, idempotência) vive nas RPCs
 * transacionais do banco (migration 202611231000). Este módulo só:
 *   - valida o formato do pedido (Zod);
 *   - chama as RPCs (service_role) e traduz erros de regra de negócio (P0001);
 *   - lê o histórico de ajustes/reembolsos para a tela.
 *
 * A venda original NUNCA é alterada aqui.
 */

import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'

// ─── Tipos ────────────────────────────────────────────────────────────────────

export const DISPOSITIONS = ['restock_now', 'await_receipt', 'discard'] as const
export type StockDisposition = (typeof DISPOSITIONS)[number]

export const REFUND_METHODS = ['pix', 'cash', 'card_reversal', 'store_credit', 'other'] as const
export type RefundMethod = (typeof REFUND_METHODS)[number]

export const partialCancelItemSchema = z.object({
  sale_item_id: z.coerce.number().int().positive(),
  quantity:     z.coerce.number().int().min(1),
  disposition:  z.enum(DISPOSITIONS),
})

export const partialCancelItemsSchema = z
  .array(partialCancelItemSchema)
  .min(1, 'Selecione ao menos um item.')
  .max(200)
  .refine((arr) => new Set(arr.map((i) => i.sale_item_id)).size === arr.length, 'Item repetido na seleção.')

export const partialCancelBodySchema = z.object({
  items:                  partialCancelItemsSchema,
  reason:                 z.string().trim().min(3, 'Informe o motivo do cancelamento.').max(500),
  idempotency_key:        z.string().trim().min(8).max(128),
  authorization_token_id: z.string().uuid().optional(),
})

export type PartialCancelItemInput = z.infer<typeof partialCancelItemSchema>

export interface AdjustmentMessage { code: string; message: string }

export interface PartialCancelLine {
  sale_item_id: number
  product_variation_id: number
  sku: string
  product_name: string
  quantity_sold: number
  quantity_already_cancelled: number
  quantity_cancel: number
  quantity_remaining_after: number
  unit_price: number
  line_net_cancel: number
  discount_share_cancel: number
  surcharge_share_cancel: number
  effective_cancel: number
  cashback_cancel: number
  cmv_cancel: number
  kept_effective: number
  disposition: StockDisposition | null
  restock_plan: { location_id: number | null; location_name: string | null; quantity: number; origin: boolean }[]
  is_kit: boolean
}

export interface PartialCancelTotals {
  units_cancelled: number
  units_restock_now: number
  units_await_receipt: number
  units_discard: number
  cancelled_gross: number
  cancelled_discount: number
  cancelled_surcharge: number
  cancelled_effective: number
  cashback_restored: number
  refund_due: number
  cmv_cancelled: number
  kept_products_effective: number
  original_total: number
  new_net_total: number
  remaining_units: number
}

export interface PartialCancelPreview {
  sale: { id: number; sale_number: string; status: string; company_id: number; customer_id: number | null; total: number; shipping_charged: number }
  lines: PartialCancelLine[]
  totals: PartialCancelTotals
  blockers: AdjustmentMessage[]
  warnings: AdjustmentMessage[]
  can_execute: boolean
}

export interface PartialCancelResult {
  adjustment_id: number
  sale_id: number
  sale_number: string
  totals: PartialCancelTotals
  lines: PartialCancelLine[]
  warnings: AdjustmentMessage[]
  refund_id: number | null
  changed_variation_ids: number[]
  replayed: boolean
}

type Outcome<T> =
  | { ok: true; data: T; error?: never; status?: never }
  | { ok: false; error: string; status: number; data?: never }

const fail = (error: string, status = 500): { ok: false; error: string; status: number } => ({ ok: false, error, status })

/** P0001 = RAISE EXCEPTION do PL/pgSQL = regra de negócio (400). */
function mapRpcError(error: { code?: string; message: string }): { ok: false; error: string; status: number } {
  if (error.code === 'P0001') {
    const denied = /Acesso negado/i.test(error.message)
    const notFound = /não encontrad/i.test(error.message)
    return fail(error.message, denied ? 403 : notFound ? 404 : 400)
  }
  // 23505 = unique_violation (mesma chave de idempotência usada em paralelo em outra venda)
  if (error.code === '23505') return fail('Operação duplicada detectada. Atualize a página e confira o histórico.', 409)
  return fail('Erro interno ao processar o cancelamento parcial.', 500)
}

const toRpcItems = (items: PartialCancelItemInput[]) =>
  items.map((i) => ({ sale_item_id: i.sale_item_id, quantity: i.quantity, disposition: i.disposition }))

// ─── Preview ──────────────────────────────────────────────────────────────────

/**
 * Impacto do cancelamento SEM escrever nada. Com `items = []` devolve apenas
 * as linhas da venda e os bloqueios da venda (usado para montar a tela).
 */
export async function previewPartialCancel(
  saleId: number,
  systemUserId: string,
  items: Pick<PartialCancelItemInput, 'sale_item_id' | 'quantity' | 'disposition'>[],
): Promise<Outcome<PartialCancelPreview>> {
  const admin = createAdminClient()
  const { data, error } = await (admin as any).rpc('rpc_preview_partial_cancel', {
    p_sale_id: saleId,
    p_user_id: systemUserId,
    p_items:   toRpcItems(items as PartialCancelItemInput[]),
  }) as { data: PartialCancelPreview | null; error: { code?: string; message: string } | null }

  if (error) return mapRpcError(error)
  if (!data) return fail('Resposta vazia do cálculo.')
  return { ok: true, data }
}

// ─── Execução ─────────────────────────────────────────────────────────────────

export async function executePartialCancel(input: {
  saleId: number
  systemUserId: string
  items: PartialCancelItemInput[]
  reason: string
  idempotencyKey: string
  authorizedBy?: string
  authorizationTokenId?: string
}): Promise<Outcome<PartialCancelResult>> {
  const admin = createAdminClient()
  const { data, error } = await (admin as any).rpc('rpc_partial_cancel_sale', {
    p_sale_id:                input.saleId,
    p_user_id:                input.systemUserId,
    p_items:                  toRpcItems(input.items),
    p_reason:                 input.reason,
    p_idempotency_key:        input.idempotencyKey,
    p_authorized_by:          input.authorizedBy ?? null,
    p_authorization_token_id: input.authorizationTokenId ?? null,
  }) as { data: PartialCancelResult | null; error: { code?: string; message: string } | null }

  if (error) return mapRpcError(error)
  if (!data) return fail('Resposta vazia da operação.')
  return { ok: true, data }
}

// ─── Recebimento e reembolso ──────────────────────────────────────────────────

export async function resolveAdjustmentItem(input: {
  adjustmentItemId: number
  systemUserId: string
  condition: 'good' | 'damaged'
  notes?: string | null
}): Promise<Outcome<{ item_id: number; stock_status: string; changed_variation_ids: number[]; replayed: boolean }>> {
  const admin = createAdminClient()
  const { data, error } = await (admin as any).rpc('rpc_resolve_sale_adjustment_item', {
    p_adjustment_item_id: input.adjustmentItemId,
    p_user_id:            input.systemUserId,
    p_condition:          input.condition,
    p_notes:              input.notes ?? null,
  }) as { data: any; error: { code?: string; message: string } | null }

  if (error) return mapRpcError(error)
  return { ok: true, data }
}

export async function settleRefund(input: {
  refundId: number
  systemUserId: string
  method: RefundMethod
  notes?: string | null
}): Promise<Outcome<{ refund_id: number; status: string; method: string; replayed: boolean }>> {
  const admin = createAdminClient()
  const { data, error } = await (admin as any).rpc('rpc_settle_sale_refund', {
    p_refund_id: input.refundId,
    p_user_id:   input.systemUserId,
    p_method:    input.method,
    p_notes:     input.notes ?? null,
  }) as { data: any; error: { code?: string; message: string } | null }

  if (error) return mapRpcError(error)
  return { ok: true, data }
}

// ─── Leitura para a tela da venda ─────────────────────────────────────────────

export interface SaleAdjustmentView {
  id: number
  reason: string
  created_at: string
  created_by: string
  authorized_by: string | null
  adjustment_date: string
  cancelled_effective: number
  cashback_restored: number
  refund_due: number
  items: {
    id: number
    sale_item_id: number
    sku: string
    product_name: string
    quantity: number
    effective_amount: number
    disposition: StockDisposition
    stock_status: 'restocked' | 'awaiting_receipt' | 'discarded'
    condition_notes: string | null
  }[]
  refund: { id: number; amount: number; status: 'pending' | 'refunded'; method: string | null; refunded_at: string | null } | null
}

export interface SaleNetValues {
  original_total: number
  net_total: number
  cancelled_effective: number
  refund_pending: number
  refunded: number
  adjustments_count: number
}

export async function getSaleAdjustments(
  saleId: number,
  companyId: number,
): Promise<{ adjustments: SaleAdjustmentView[]; net: SaleNetValues | null }> {
  const admin = createAdminClient() as any

  const { data: adjRows } = await admin
    .from('sale_adjustments')
    .select('id, reason, created_at, created_by, authorized_by, adjustment_date, cancelled_effective, cashback_restored, refund_due')
    .eq('sale_id', saleId).eq('company_id', companyId)
    .order('id', { ascending: false })

  const adjustments: any[] = adjRows ?? []
  if (adjustments.length === 0) return { adjustments: [], net: null }

  const ids = adjustments.map((a) => a.id)
  const [{ data: itemRows }, { data: refundRows }, { data: net }] = await Promise.all([
    admin.from('sale_adjustment_items')
      .select('id, adjustment_id, sale_item_id, quantity, effective_amount, disposition, stock_status, condition_notes, product_variations(sku_variation, products(name))')
      .in('adjustment_id', ids).order('id'),
    admin.from('sale_refunds')
      .select('id, adjustment_id, amount, status, method, refunded_at')
      .in('adjustment_id', ids),
    admin.from('vw_sale_net_values')
      .select('original_total, net_total, cancelled_effective, refund_pending, refunded, adjustments_count')
      .eq('sale_id', saleId).eq('company_id', companyId).maybeSingle(),
  ])

  const views: SaleAdjustmentView[] = adjustments.map((a) => ({
    id: a.id,
    reason: a.reason,
    created_at: a.created_at,
    created_by: a.created_by,
    authorized_by: a.authorized_by,
    adjustment_date: a.adjustment_date,
    cancelled_effective: Number(a.cancelled_effective),
    cashback_restored: Number(a.cashback_restored),
    refund_due: Number(a.refund_due),
    items: (itemRows ?? [])
      .filter((i: any) => i.adjustment_id === a.id)
      .map((i: any) => ({
        id: i.id,
        sale_item_id: i.sale_item_id,
        sku: i.product_variations?.sku_variation ?? '—',
        product_name: i.product_variations?.products?.name ?? '—',
        quantity: i.quantity,
        effective_amount: Number(i.effective_amount),
        disposition: i.disposition,
        stock_status: i.stock_status,
        condition_notes: i.condition_notes,
      })),
    refund: (() => {
      const r = (refundRows ?? []).find((x: any) => x.adjustment_id === a.id)
      return r ? { id: r.id, amount: Number(r.amount), status: r.status, method: r.method, refunded_at: r.refunded_at } : null
    })(),
  }))

  return {
    adjustments: views,
    net: net
      ? {
          original_total: Number(net.original_total),
          net_total: Number(net.net_total),
          cancelled_effective: Number(net.cancelled_effective),
          refund_pending: Number(net.refund_pending ?? 0),
          refunded: Number(net.refunded ?? 0),
          adjustments_count: Number(net.adjustments_count),
        }
      : null,
  }
}

/**
 * A funcionalidade depende das migrations 202611231000/1100. Enquanto não
 * estiverem aplicadas, a UI esconde o botão em vez de oferecer uma ação que
 * falharia. Leitura barata (1 linha); qualquer erro = indisponível.
 */
export async function isPartialCancelAvailable(): Promise<boolean> {
  try {
    const admin = createAdminClient() as any
    const { error } = await admin.from('sale_adjustments').select('id').limit(1)
    return !error
  } catch {
    return false
  }
}
