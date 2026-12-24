import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { POST } from './route'
import * as sessionModule from '@/lib/supabase/session'
import * as tokenModule from '@/lib/auth/validateAuthorizationToken'
import * as svc from '@/services/vendas.adjustments.service'
import { pushMultipleVariantStocksToNuvemshop } from '@/lib/services/nuvemshopSyncService'

vi.mock('@/lib/services/nuvemshopSyncService', () => ({ pushMultipleVariantStocksToNuvemshop: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/errors/log', () => ({ logError: vi.fn() }))

const TOKEN = '11111111-1111-4111-8111-111111111111'
const body = (extra: Record<string, unknown> = {}) => ({
  items: [{ sale_item_id: 10, quantity: 1, disposition: 'restock_now' }],
  reason: 'Cliente desistiu das camisolas',
  idempotency_key: 'idem-12345678',
  ...extra,
})
const req = (b: unknown) =>
  new Request('http://localhost/api/vendas/642/cancelamento-parcial', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
const ctx = { params: { id: '642' } }

function asRole(role: 'usuario' | 'gerente' | 'admin') {
  vi.spyOn(sessionModule, 'requireRole').mockResolvedValue({ user: { id: 'u1', role, company_id: 1 } as any, response: null })
}
const okPreview = { ok: true, data: { can_execute: true, blockers: [], warnings: [], lines: [], totals: {}, sale: {} } } as any
const okExec = (over: Record<string, unknown> = {}) => ({ ok: true, data: { adjustment_id: 7, replayed: false, changed_variation_ids: [11], ...over } }) as any

let previewSpy: ReturnType<typeof vi.spyOn>
let execSpy: ReturnType<typeof vi.spyOn>
let tokenSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  previewSpy = vi.spyOn(svc, 'previewPartialCancel').mockResolvedValue(okPreview)
  execSpy = vi.spyOn(svc, 'executePartialCancel').mockResolvedValue(okExec())
  tokenSpy = vi.spyOn(tokenModule, 'validateAuthorizationToken').mockResolvedValue({ ok: true, authorizedBy: 'mgr-1' } as any)
  vi.mocked(pushMultipleVariantStocksToNuvemshop).mockClear()
})
afterEach(() => vi.restoreAllMocks())

describe('POST /api/vendas/[id]/cancelamento-parcial', () => {
  it('422 sem motivo / sem chave de idempotência / sem destino de estoque — nada é chamado', async () => {
    asRole('gerente')
    for (const b of [body({ reason: '' }), body({ idempotency_key: undefined }), body({ items: [{ sale_item_id: 1, quantity: 1 }] })]) {
      expect((await POST(req(b), ctx)).status).toBe(422)
    }
    expect(previewSpy).not.toHaveBeenCalled()
    expect(execSpy).not.toHaveBeenCalled()
  })

  it('usuario sem token de gerente → 403, sem prévia nem execução', async () => {
    asRole('usuario')
    const res = await POST(req(body()), ctx)
    expect(res.status).toBe(403)
    expect(previewSpy).not.toHaveBeenCalled()
    expect(execSpy).not.toHaveBeenCalled()
  })

  it('bloqueio (ex.: NF-e em produção) → 409 e o token de gerente NÃO é consumido', async () => {
    asRole('usuario')
    previewSpy.mockResolvedValue({ ok: true, data: { can_execute: false, blockers: [{ code: 'fiscal_document_active', message: 'Existe NF-e (authorized) nº 539/1 em produção.' }], warnings: [] } } as any)
    const res = await POST(req(body({ authorization_token_id: TOKEN })), ctx)
    const json = await res.json()
    expect(res.status).toBe(409)
    expect(json.error).toMatch(/NF-e/)
    expect(tokenSpy).not.toHaveBeenCalled()
    expect(execSpy).not.toHaveBeenCalled()
  })

  it('usuario com token válido (action partial_cancel_sale) → executa com autorizador registrado', async () => {
    asRole('usuario')
    const res = await POST(req(body({ authorization_token_id: TOKEN })), ctx)
    expect(res.status).toBe(200)
    expect(tokenSpy).toHaveBeenCalledWith(expect.objectContaining({ tokenId: TOKEN, action: 'partial_cancel_sale', requestedBy: 'u1', companyId: 1 }))
    expect(execSpy).toHaveBeenCalledWith(expect.objectContaining({ saleId: 642, authorizedBy: 'mgr-1', idempotencyKey: 'idem-12345678', authorizationTokenId: TOKEN }))
  })

  it('token inválido/expirado/reutilizado → 403 e nada é executado', async () => {
    asRole('usuario')
    tokenSpy.mockResolvedValue({ ok: false, error: 'Token inválido' } as any)
    const res = await POST(req(body({ authorization_token_id: TOKEN })), ctx)
    expect(res.status).toBe(403)
    expect(execSpy).not.toHaveBeenCalled()
  })

  it('gerente executa direto, sem token; sincroniza estoque da Nuvemshop só nas variações alteradas', async () => {
    asRole('gerente')
    const res = await POST(req(body()), ctx)
    expect(res.status).toBe(200)
    expect(tokenSpy).not.toHaveBeenCalled()
    expect(pushMultipleVariantStocksToNuvemshop).toHaveBeenCalledWith([11], { eventType: 'stock_push_erp' })
  })

  it('repetição (replayed=true) não dispara nova sincronização', async () => {
    asRole('admin')
    execSpy.mockResolvedValue(okExec({ replayed: true }))
    const res = await POST(req(body()), ctx)
    expect(res.status).toBe(200)
    expect((await res.json()).replayed).toBe(true)
    expect(pushMultipleVariantStocksToNuvemshop).not.toHaveBeenCalled()
  })

  it('propaga erro de regra do banco com o status correto', async () => {
    asRole('gerente')
    execSpy.mockResolvedValue({ ok: false, error: 'Quantidade (3) excede o disponível', status: 400 } as any)
    const res = await POST(req(body()), ctx)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/excede/)
  })

  it('id de venda inválido → 400', async () => {
    asRole('gerente')
    expect((await POST(req(body()), { params: { id: 'abc' } })).status).toBe(400)
  })
})
