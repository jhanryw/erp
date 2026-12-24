import { describe, it, expect, vi, afterEach } from 'vitest'
import { POST } from './route'
import * as sessionModule from '@/lib/supabase/session'
import * as svc from '@/services/vendas.adjustments.service'

vi.mock('@/lib/services/nuvemshopSyncService', () => ({ pushMultipleVariantStocksToNuvemshop: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/errors/log', () => ({ logError: vi.fn() }))

const req = (b: unknown) => new Request('http://x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
afterEach(() => vi.restoreAllMocks())

describe('POST /api/vendas/ajustes/itens/[itemId]/recebimento', () => {
  it('exige no mínimo gerente (usuario não confirma retorno ao estoque)', async () => {
    const spy = vi.spyOn(sessionModule, 'requireRole').mockResolvedValue({ user: null, response: new Response('{}', { status: 403 }) as any })
    const res = await POST(req({ condition: 'good' }), { params: { itemId: '3' } })
    expect(spy).toHaveBeenCalledWith('gerente')
    expect(res.status).toBe(403)
  })

  it('condição obrigatória e válida', async () => {
    vi.spyOn(sessionModule, 'requireRole').mockResolvedValue({ user: { id: 'u', role: 'gerente', company_id: 1 } as any, response: null })
    expect((await POST(req({ condition: 'whatever' }), { params: { itemId: '3' } })).status).toBe(422)
  })

  it('good chama a RPC de resolução', async () => {
    vi.spyOn(sessionModule, 'requireRole').mockResolvedValue({ user: { id: 'u', role: 'gerente', company_id: 1 } as any, response: null })
    const spy = vi.spyOn(svc, 'resolveAdjustmentItem').mockResolvedValue({ ok: true, data: { item_id: 3, stock_status: 'restocked', changed_variation_ids: [], replayed: false } } as any)
    const res = await POST(req({ condition: 'good', notes: 'ok' }), { params: { itemId: '3' } })
    expect(res.status).toBe(200)
    expect(spy).toHaveBeenCalledWith({ adjustmentItemId: 3, systemUserId: 'u', condition: 'good', notes: 'ok' })
  })
})
