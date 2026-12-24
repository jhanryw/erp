import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/supabase/session'
import { logError } from '@/lib/errors/log'
import { pushMultipleVariantStocksToNuvemshop } from '@/lib/services/nuvemshopSyncService'
import { resolveAdjustmentItem } from '@/services/vendas.adjustments.service'

const schema = z.object({
  condition: z.enum(['good', 'damaged']),
  notes:     z.string().trim().max(500).optional(),
})

/**
 * Confirma o RECEBIMENTO físico de um item cancelado que aguardava retorno:
 * 'good' devolve ao saldo (local de origem); 'damaged' descarta (não volta).
 * Idempotente. Apenas gerente/admin.
 */
export async function POST(request: Request, { params }: { params: { itemId: string } }) {
  const { user, response: unauth } = await requireRole('gerente')
  if (unauth) return unauth
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })

  const itemId = Number(params.itemId)
  if (!Number.isInteger(itemId) || itemId <= 0) return NextResponse.json({ error: 'ID inválido.' }, { status: 400 })

  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 }) }
  const parsed = schema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 422 })

  try {
    const result = await resolveAdjustmentItem({
      adjustmentItemId: itemId,
      systemUserId: user.id,
      condition: parsed.data.condition,
      notes: parsed.data.notes,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    if (!result.data.replayed && result.data.changed_variation_ids?.length > 0) {
      pushMultipleVariantStocksToNuvemshop(result.data.changed_variation_ids, { eventType: 'stock_push_erp' }).catch((err) =>
        console.error('[recebimento] Falha ao sincronizar estoque na Nuvemshop', { itemId, err }),
      )
    }
    return NextResponse.json({ ok: true, ...result.data })
  } catch (err) {
    logError({ route: 'POST /api/vendas/ajustes/itens/[itemId]/recebimento', err, context: { user_id: user.id, item_id: itemId } })
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 })
  }
}
