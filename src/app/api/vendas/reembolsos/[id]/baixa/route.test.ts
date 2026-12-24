import { describe, it, expect, vi, afterEach } from 'vitest'
import { POST } from './route'
import * as sessionModule from '@/lib/supabase/session'
import * as svc from '@/services/vendas.adjustments.service'

vi.mock('@/lib/errors/log', () => ({ logError: vi.fn() }))
const req = (b: unknown) => new Request('http://x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
afterEach(() => vi.restoreAllMocks())

describe('POST /api/vendas/reembolsos/[id]/baixa', () => {
  it('exige no mínimo gerente', async () => {
    const spy = vi.spyOn(sessionModule, 'requireRole').mockResolvedValue({ user: null, response: new Response('{}', { status: 403 }) as any })
    expect((await POST(req({ method: 'pix' }), { params: { id: '1' } })).status).toBe(403)
    expect(spy).toHaveBeenCalledWith('gerente')
  })
  it('forma de reembolso obrigatória e restrita', async () => {
    vi.spyOn(sessionModule, 'requireRole').mockResolvedValue({ user: { id: 'u', role: 'admin', company_id: 1 } as any, response: null })
    expect((await POST(req({}), { params: { id: '1' } })).status).toBe(422)
    expect((await POST(req({ method: 'bitcoin' }), { params: { id: '1' } })).status).toBe(422)
  })
  it('registra a baixa pela RPC', async () => {
    vi.spyOn(sessionModule, 'requireRole').mockResolvedValue({ user: { id: 'u', role: 'gerente', company_id: 1 } as any, response: null })
    const spy = vi.spyOn(svc, 'settleRefund').mockResolvedValue({ ok: true, data: { refund_id: 1, status: 'refunded', method: 'pix', replayed: false } } as any)
    const res = await POST(req({ method: 'pix' }), { params: { id: '1' } })
    expect(res.status).toBe(200)
    expect(spy).toHaveBeenCalledWith({ refundId: 1, systemUserId: 'u', method: 'pix', notes: undefined })
  })
})
