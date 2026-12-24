import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/supabase/session'
import { logError } from '@/lib/errors/log'
import { REFUND_METHODS, settleRefund } from '@/services/vendas.adjustments.service'

const schema = z.object({
  method: z.enum(REFUND_METHODS),
  notes:  z.string().trim().max(500).optional(),
})

/**
 * Registra que um reembolso PENDENTE foi efetivamente devolvido à cliente
 * (forma usada). Não movimenta caixa nem sale_payments — é só o registro
 * separado de que o valor devido foi pago. Idempotente. Apenas gerente/admin.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { user, response: unauth } = await requireRole('gerente')
  if (unauth) return unauth
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })

  const refundId = Number(params.id)
  if (!Number.isInteger(refundId) || refundId <= 0) return NextResponse.json({ error: 'ID inválido.' }, { status: 400 })

  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 }) }
  const parsed = schema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 422 })

  try {
    const result = await settleRefund({ refundId, systemUserId: user.id, method: parsed.data.method, notes: parsed.data.notes })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true, ...result.data })
  } catch (err) {
    logError({ route: 'POST /api/vendas/reembolsos/[id]/baixa', err, context: { user_id: user.id, refund_id: refundId } })
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 })
  }
}
