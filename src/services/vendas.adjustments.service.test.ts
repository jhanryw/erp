import { describe, it, expect, vi, afterEach } from 'vitest'
import * as adminModule from '@/lib/supabase/admin'
import {
  executePartialCancel, partialCancelBodySchema, previewPartialCancel,
  resolveAdjustmentItem, settleRefund, isPartialCancelAvailable,
} from './vendas.adjustments.service'

const valid = {
  items: [{ sale_item_id: 10, quantity: 1, disposition: 'restock_now' }],
  reason: 'Cliente desistiu das camisolas',
  idempotency_key: 'idem-12345678',
}

function mockRpc(result: { data?: unknown; error?: { code?: string; message: string } | null }) {
  const rpc = vi.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null })
  vi.spyOn(adminModule, 'createAdminClient').mockReturnValue({ rpc } as any)
  return rpc
}

afterEach(() => vi.restoreAllMocks())

describe('partialCancelBodySchema', () => {
  it('aceita pedido válido e coage números', () => {
    const r = partialCancelBodySchema.safeParse({ ...valid, items: [{ sale_item_id: '10', quantity: '2', disposition: 'await_receipt' }] })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.items[0]).toEqual({ sale_item_id: 10, quantity: 2, disposition: 'await_receipt' })
  })
  it.each([
    ['sem itens', { ...valid, items: [] }],
    ['quantidade zero', { ...valid, items: [{ sale_item_id: 1, quantity: 0, disposition: 'discard' }] }],
    ['destino de estoque ausente (nunca assume retorno ao estoque)', { ...valid, items: [{ sale_item_id: 1, quantity: 1 }] }],
    ['destino inválido', { ...valid, items: [{ sale_item_id: 1, quantity: 1, disposition: 'x' }] }],
    ['item repetido', { ...valid, items: [valid.items[0], valid.items[0]] }],
    ['motivo vazio', { ...valid, reason: '  ' }],
    ['motivo curto', { ...valid, reason: 'ab' }],
    ['sem chave de idempotência', { ...valid, idempotency_key: undefined }],
    ['chave curta demais', { ...valid, idempotency_key: 'abc' }],
    ['token que não é uuid', { ...valid, authorization_token_id: 'nope' }],
  ])('rejeita: %s', (_n, body) => {
    expect(partialCancelBodySchema.safeParse(body).success).toBe(false)
  })
})

describe('chamadas às RPCs', () => {
  it('previewPartialCancel envia só os campos esperados (nunca valores monetários do cliente)', async () => {
    const rpc = mockRpc({ data: { can_execute: true, blockers: [], warnings: [], lines: [], totals: {}, sale: {} } })
    const r = await previewPartialCancel(5, 'u1', [{ sale_item_id: 10, quantity: 1, disposition: 'restock_now', unit_price: 1 } as any])
    expect(r.ok).toBe(true)
    expect(rpc).toHaveBeenCalledWith('rpc_preview_partial_cancel', {
      p_sale_id: 5, p_user_id: 'u1',
      p_items: [{ sale_item_id: 10, quantity: 1, disposition: 'restock_now' }],
    })
  })

  it('executePartialCancel repassa idempotência, motivo e autorização', async () => {
    const rpc = mockRpc({ data: { adjustment_id: 1, replayed: false } })
    await executePartialCancel({
      saleId: 5, systemUserId: 'u1', items: valid.items as any, reason: valid.reason,
      idempotencyKey: valid.idempotency_key, authorizedBy: 'mgr', authorizationTokenId: 'tok',
    })
    expect(rpc).toHaveBeenCalledWith('rpc_partial_cancel_sale', {
      p_sale_id: 5, p_user_id: 'u1', p_items: valid.items, p_reason: valid.reason,
      p_idempotency_key: valid.idempotency_key, p_authorized_by: 'mgr', p_authorization_token_id: 'tok',
    })
  })

  it.each([
    [{ code: 'P0001', message: 'Quantidade (3) excede o disponível' }, 400],
    [{ code: 'P0001', message: 'Acesso negado.' }, 403],
    [{ code: 'P0001', message: 'Venda #9 não encontrada.' }, 404],
    [{ code: '23505', message: 'duplicate key' }, 409],
    [{ code: 'XX000', message: 'segredo interno do banco' }, 500],
  ])('traduz erro do banco %j → HTTP %i', async (error, status) => {
    mockRpc({ error })
    const r = await executePartialCancel({ saleId: 1, systemUserId: 'u', items: valid.items as any, reason: 'motivo ok', idempotencyKey: 'idem-12345678' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe(status)
      if (status === 500) expect(r.error).not.toMatch(/segredo/) // não vaza erro interno
    }
  })

  it('resolveAdjustmentItem e settleRefund chamam as RPCs certas', async () => {
    const rpc = mockRpc({ data: { replayed: false } })
    await resolveAdjustmentItem({ adjustmentItemId: 3, systemUserId: 'u', condition: 'damaged', notes: 'manchada' })
    await settleRefund({ refundId: 4, systemUserId: 'u', method: 'pix' })
    expect(rpc).toHaveBeenNthCalledWith(1, 'rpc_resolve_sale_adjustment_item', { p_adjustment_item_id: 3, p_user_id: 'u', p_condition: 'damaged', p_notes: 'manchada' })
    expect(rpc).toHaveBeenNthCalledWith(2, 'rpc_settle_sale_refund', { p_refund_id: 4, p_user_id: 'u', p_method: 'pix', p_notes: null })
  })

  it('isPartialCancelAvailable: false quando a tabela não existe (migration não aplicada)', async () => {
    const chain: any = { select: () => chain, limit: async () => ({ error: { code: '42P01' } }) }
    vi.spyOn(adminModule, 'createAdminClient').mockReturnValue({ from: () => chain } as any)
    expect(await isPartialCancelAvailable()).toBe(false)
    const ok: any = { select: () => ok, limit: async () => ({ error: null }) }
    vi.spyOn(adminModule, 'createAdminClient').mockReturnValue({ from: () => ok } as any)
    expect(await isPartialCancelAvailable()).toBe(true)
  })
})
