import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const session = vi.hoisted(() => ({ value: null as any }))
const save = vi.hoisted(() => vi.fn())

vi.mock('@/lib/supabase/session', () => ({ requireRole: vi.fn(async () => session.value) }))
vi.mock('@/lib/audit/log', () => ({ auditLog: vi.fn() }))
vi.mock('@/services/integrations/meta-capi/config', () => ({
  EMPTY_VIEW: {}, saveMetaConfig: save, setMetaError: vi.fn(),
  loadMetaConfig: vi.fn(async () => ({ integrationId: 1, view: { tokenHint: '••••abcd' }, config: null })),
}))
vi.mock('@/services/integrations/meta-capi/dashboard', () => ({ getMetaDashboard: vi.fn(async () => ({ items: [] })) }))
vi.mock('@/services/integrations/meta-capi/run', () => ({ runMetaCapiCycle: vi.fn(async () => ({ results: [], errors: [] })) }))

import { GET, POST, PUT } from './route'
import { POST as job } from '@/app/api/jobs/meta-capi/run/route'
import { requireRole } from '@/lib/supabase/session'

const req = (method: string, body?: unknown, headers?: Record<string, string>) =>
  new Request('http://x/api', { method, headers, body: body ? JSON.stringify(body) : undefined })

beforeEach(() => {
  session.value = { user: { id: 'u', role: 'admin', company_id: 1 }, response: null }
  save.mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => { delete process.env.CRON_SECRET })

describe('API Meta Ads', () => {
  it('exige admin em todas as operações', async () => {
    session.value = { user: null, response: NextResponse.json({}, { status: 403 }) }
    expect((await GET(req('GET'))).status).toBe(403)
    expect((await PUT(req('PUT', { automationEnabled: true }))).status).toBe(403)
    expect((await POST(req('POST', { action: 'enqueue_history' }))).status).toBe(403)
    expect(vi.mocked(requireRole).mock.calls.every(([role]) => role === 'admin')).toBe(true)
    expect(save).not.toHaveBeenCalled()
  })

  it('nunca devolve o token', async () => {
    const res = await PUT(req('PUT', { token: 'EAAB' + 'z'.repeat(40) }))
    expect(res.status).toBe(200)
    expect(await res.text()).not.toContain('zzzz')
  })

  it('valida entrada e recusa ações sem configuração', async () => {
    expect((await PUT(req('PUT', { datasetId: 'abc' }))).status).toBe(422)
    expect((await POST(req('POST', { action: 'test_event', testEventCode: 'producao' }))).status).toBe(422)
    expect((await POST(req('POST', { action: 'enqueue_history' }))).status).toBe(422)
  })

  it('job exige CRON_SECRET', async () => {
    expect((await job(req('POST'))).status).toBe(401)
    process.env.CRON_SECRET = 's'
    expect((await job(req('POST', undefined, { Authorization: 'Bearer errado' }))).status).toBe(401)
    expect((await job(req('POST', undefined, { Authorization: 'Bearer s' }))).status).toBe(200)
  })
})
