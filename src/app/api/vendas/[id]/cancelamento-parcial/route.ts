import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/supabase/session'
import { logError } from '@/lib/errors/log'
import { validateAuthorizationToken } from '@/lib/auth/validateAuthorizationToken'
import { pushMultipleVariantStocksToNuvemshop } from '@/lib/services/nuvemshopSyncService'
import {
  executePartialCancel,
  partialCancelBodySchema,
  previewPartialCancel,
} from '@/services/vendas.adjustments.service'

const PARTIAL_CANCEL_TOKEN_ACTION = 'partial_cancel_sale'

/**
 * Executa o cancelamento parcial de itens. A venda original não é alterada:
 * gera um ajuste imutável (estoque, reembolso PENDENTE, auditoria) numa única
 * transação do banco.
 *
 *  - gerente/admin: direto. usuario: exige token de gerente (action
 *    'partial_cancel_sale'), consumido SÓ depois que a prévia confirma que a
 *    operação é executável (bloqueio fiscal/estoque não queima o token).
 *  - Idempotente: mesma `idempotency_key` + mesmo pedido devolve o resultado
 *    original (replayed=true) sem repetir nenhum efeito.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { user, response: unauth } = await requireRole('usuario')
  if (unauth) return unauth
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })

  const saleId = Number(params.id)
  if (!Number.isInteger(saleId) || saleId <= 0) return NextResponse.json({ error: 'ID de venda inválido.' }, { status: 400 })

  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 }) }

  const parsed = partialCancelBodySchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 422 })
  const { items, reason, idempotency_key, authorization_token_id } = parsed.data

  if (user.role === 'usuario' && !authorization_token_id) {
    return NextResponse.json({ error: 'Autorização de gerente necessária para cancelar itens da venda.' }, { status: 403 })
  }

  try {
    // 1) Prévia: bloqueios (fiscal, troca, kit, quantidade…) ANTES de consumir token.
    const preview = await previewPartialCancel(saleId, user.id, items)
    if (!preview.ok) return NextResponse.json({ error: preview.error }, { status: preview.status })
    if (!preview.data.can_execute) {
      return NextResponse.json({
        error: preview.data.blockers.map((b) => b.message).join(' | ') || 'Operação não permitida.',
        blockers: preview.data.blockers,
      }, { status: 409 })
    }

    // 2) Autorização de gerente (usuario).
    let authorizedBy: string | undefined
    if (user.role === 'usuario') {
      const token = await validateAuthorizationToken({
        tokenId:     authorization_token_id!,
        action:      PARTIAL_CANCEL_TOKEN_ACTION,
        requestedBy: user.id,
        companyId:   user.company_id,
      })
      if (!token.ok) return NextResponse.json({ error: token.error }, { status: 403 })
      authorizedBy = token.authorizedBy
    }

    // 3) Execução transacional (estoque + reembolso pendente + auditoria).
    const result = await executePartialCancel({
      saleId,
      systemUserId: user.id,
      items,
      reason,
      idempotencyKey: idempotency_key,
      authorizedBy,
      authorizationTokenId: authorization_token_id,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    if (!result.data.replayed && result.data.changed_variation_ids?.length > 0) {
      pushMultipleVariantStocksToNuvemshop(result.data.changed_variation_ids, { eventType: 'stock_push_erp' }).catch((err) =>
        console.error('[cancelamento-parcial] Falha ao sincronizar estoque na Nuvemshop', { saleId, err }),
      )
    }

    return NextResponse.json({ ok: true, ...result.data })
  } catch (err) {
    logError({ route: 'POST /api/vendas/[id]/cancelamento-parcial', err, context: { user_id: user.id, company_id: user.company_id, sale_id: saleId } })
    return NextResponse.json({ error: 'Erro interno do servidor.' }, { status: 500 })
  }
}
