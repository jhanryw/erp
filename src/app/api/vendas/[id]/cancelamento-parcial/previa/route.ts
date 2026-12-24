import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/supabase/session'
import { logError } from '@/lib/errors/log'
import { partialCancelItemsSchema, previewPartialCancel } from '@/services/vendas.adjustments.service'

const schema = z.object({ items: partialCancelItemsSchema })

/**
 * Prévia do cancelamento parcial — SOMENTE LEITURA. Nada é gravado: devolve
 * itens retirados, unidades que voltam ao estoque (e para onde), valor
 * descontado, valor efetivo dos produtos mantidos e pendências financeiras/
 * fiscais (blockers/warnings). A tela só habilita "Confirmar" se can_execute.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { user, response: unauth } = await requireRole('usuario')
  if (unauth) return unauth
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })

  const saleId = Number(params.id)
  if (!Number.isInteger(saleId) || saleId <= 0) return NextResponse.json({ error: 'ID de venda inválido.' }, { status: 400 })

  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 }) }

  const parsed = schema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 422 })

  try {
    const result = await previewPartialCancel(saleId, user.id, parsed.data.items)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json(result.data)
  } catch (err) {
    logError({ route: 'POST /api/vendas/[id]/cancelamento-parcial/previa', err, context: { user_id: user.id, sale_id: saleId } })
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 })
  }
}
