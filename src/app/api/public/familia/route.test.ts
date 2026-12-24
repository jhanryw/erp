import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const payload = vi.fn()
vi.mock('@/services/nuvemshop/familyWidget.service', () => ({
  EMPTY_WIDGET_PAYLOAD: { items: [] },
  getFamilyWidgetPayload: (...a: unknown[]) => payload(...a),
}))

import { GET, OPTIONS } from './route'
import { GET as GET_SCRIPT } from './widget.js/route'

beforeEach(() => { payload.mockReset() })
afterEach(() => { vi.unstubAllEnvs() })

describe('/api/public/familia', () => {
  it('repassa np e store, responde JSON com cache curto e CORS aberto por padrão', async () => {
    payload.mockResolvedValue({ items: [{ color: 'Branco', name: 'P', url: 'https://l/p', image: null }] })
    const res = await GET(new Request('https://erp.exemplo/api/public/familia?np=501&store=999'))
    expect(payload).toHaveBeenCalledWith({ storeId: '999', remoteProductId: '501' })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Cache-Control')).toContain('max-age=300')
    expect((await res.json()).items).toHaveLength(1)
  })

  it('sem store usa a loja configurada', async () => {
    vi.stubEnv('NUVEMSHOP_STORE_ID', '123')
    payload.mockResolvedValue({ items: [] })
    await GET(new Request('https://erp.exemplo/api/public/familia?np=5'))
    expect(payload).toHaveBeenCalledWith({ storeId: '123', remoteProductId: '5' })
  })

  it('store não numérico (tema que não preencheu o atributo) cai na loja configurada', async () => {
    vi.stubEnv('NUVEMSHOP_STORE_ID', '123')
    payload.mockResolvedValue({ items: [] })
    await GET(new Request('https://erp.exemplo/api/public/familia?np=5&store=%7B%7B%20store.id%20%7D%7D'))
    expect(payload).toHaveBeenCalledWith({ storeId: '123', remoteProductId: '5' })
  })

  it('erro interno → 200 com lista vazia e sem cache (a página da loja nunca quebra)', async () => {
    payload.mockRejectedValue(new Error('banco fora'))
    const res = await GET(new Request('https://erp.exemplo/api/public/familia?np=5&store=1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ items: [] })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('com lista de origens configurada, só reflete origem permitida', async () => {
    vi.stubEnv('FAMILY_WIDGET_ALLOWED_ORIGINS', 'https://loja.exemplo')
    payload.mockResolvedValue({ items: [] })
    const ok = await GET(new Request('https://erp/api/public/familia?np=1&store=1', { headers: { origin: 'https://loja.exemplo' } }))
    const no = await GET(new Request('https://erp/api/public/familia?np=1&store=1', { headers: { origin: 'https://evil.exemplo' } }))
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://loja.exemplo')
    expect(no.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect((await OPTIONS(new Request('https://erp/x', { method: 'OPTIONS' }))).status).toBe(204)
  })

  it('o script é servido como JavaScript, sem depender de sessão', async () => {
    const res = await GET_SCRIPT()
    expect(res.headers.get('Content-Type')).toContain('application/javascript')
    expect(await res.text()).toContain('Outras cores disponíveis')
  })
})
