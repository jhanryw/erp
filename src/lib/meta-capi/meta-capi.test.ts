import { describe, expect, it, vi } from 'vitest'
import { classifySale, paidValue, validEmail, validPhone, type SaleRecord } from './eligibility'
import { buildEventId, buildPurchaseEvent, buildUserData, normalizeCity, normalizeFirstLast, normalizeState, normalizeZip, sha256 } from './payload'
import { getDataset, sendEvents } from './client'

const NOW = new Date('2026-12-30T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()

function sale(patch: Partial<SaleRecord> = {}): SaleRecord {
  return {
    id: 10, companyId: 1, saleNumber: 'SNT-20261229-0001', status: 'paid', total: 120,
    paymentMethod: 'pix', salesChannel: 'pos', saleOrigin: 'store', notes: null, createdAt: daysAgo(1),
    deliveryMode: 'pickup', hasNuvemshopOrder: false, payments: [{ method: 'pix', netAmount: 120 }], refundedAmount: 0,
    customer: {
      id: 5, name: 'Maria da Silva', cpf: '12345678900', phone: '(84) 99123-4567', email: ' Maria@Exemplo.com ',
      city: 'São Gonçalo do Amarante', state: 'RN', zip: '59290-000', isAnonymous: false,
    },
    ...patch,
  }
}
const reason = (patch: Partial<SaleRecord>) => {
  const r = classifySale(sale(patch), NOW)
  return r.eligible ? null : r.reason
}
const customer = (patch: Partial<NonNullable<SaleRecord['customer']>>) => ({ customer: { ...sale().customer!, ...patch } })

describe('elegibilidade', () => {
  it.each([
    ['loja física', {}, 'physical_store'],
    ['sem registro de entrega (balcão)', { deliveryMode: null }, 'physical_store'],
    ['WhatsApp com entrega', { salesChannel: 'whatsapp', deliveryMode: 'delivery' }, 'chat'],
    ['Instagram (origem de marketing) no balcão', { saleOrigin: 'instagram' }, 'physical_store'],
    ['atacado', { salesChannel: 'manual' }, 'physical_store'],
    ['pedido do catálogo de atacado', { salesChannel: 'wholesale_site', saleOrigin: 'website' }, 'physical_store'],
    ['venda antiga sem canal', { salesChannel: null }, 'physical_store'],
  ])('%s é elegível', (_, patch, actionSource) => {
    expect(classifySale(sale(patch as Partial<SaleRecord>), NOW)).toEqual({ eligible: true, actionSource, value: 120 })
  })

  it.each([
    ['Nuvemshop', { salesChannel: 'nuvemshop', saleOrigin: 'website' }, 'nuvemshop'],
    ['importada da Nuvemshop sem canal (vínculo)', { salesChannel: null, hasNuvemshopOrder: true }, 'nuvemshop'],
    ['importada da Nuvemshop sem canal (nota)', { salesChannel: null, notes: 'Pedido Nuvemshop #123' }, 'nuvemshop'],
    ['Mercado Livre', { salesChannel: 'mercadolivre' }, 'marketplace'],
    ['Shopee', { salesChannel: 'shopee' }, 'marketplace'],
    ['marketplace futuro', { salesChannel: 'amazon' }, 'marketplace'],
    ['canal desconhecido', { salesChannel: 'canal_novo' }, 'unknown_channel'],
    ['origem site sem canal', { saleOrigin: 'website' }, 'ambiguous_site'],
    ['cancelada', { status: 'cancelled' }, 'cancelled'],
    ['devolvida/estornada', { status: 'returned' }, 'returned'],
    ['pendente', { status: 'pending' }, 'unpaid'],
    ['a combinar (invoice)', { paymentMethod: 'invoice' }, 'unpaid'],
    ['pagamento invoice', { payments: [{ method: 'invoice', netAmount: 120 }] }, 'unpaid'],
    ['troca', { notes: 'Troca — Venda #99' }, 'exchange'],
    ['totalmente reembolsada', { refundedAmount: 120 }, 'zero_value'],
    ['sem cliente', { customer: null }, 'insufficient_data'],
    ['cliente avulso', customer({ cpf: '11111111111' }), 'insufficient_data'],
    ['sem telefone nem e-mail', customer({ phone: null, email: null }), 'insufficient_data'],
    ['telefone sem DDD e e-mail inválido', customer({ phone: '991234567', email: 'x@' }), 'insufficient_data'],
  ])('%s fica fora', (_, patch, expected) => {
    expect(reason(patch as Partial<SaleRecord>)).toBe(expected)
  })

  it('só e-mail ou só telefone já identifica', () => {
    expect(reason(customer({ phone: null }))).toBeNull()
    expect(reason(customer({ email: null }))).toBeNull()
  })

  it('respeita o limite de idade de cada origem', () => {
    expect(reason({ createdAt: daysAgo(61) })).toBeNull()
    expect(reason({ createdAt: daysAgo(63) })).toBe('too_old')
    expect(reason({ createdAt: daysAgo(6), deliveryMode: 'delivery' })).toBeNull()
    expect(reason({ createdAt: daysAgo(8), deliveryMode: 'delivery' })).toBe('too_old')
  })

  it('valor = pagamentos líquidos menos reembolsos; sem pagamentos usa o total', () => {
    expect(paidValue(sale({ payments: [{ method: 'pix', netAmount: 50.1 }, { method: 'cash', netAmount: 20.2 }] }))).toBe(70.3)
    expect(paidValue(sale({ payments: [] }))).toBe(120)
    expect(paidValue(sale({ refundedAmount: 19.9 }))).toBe(100.1)
  })
})

describe('normalização e hash', () => {
  it.each([
    ['(84) 99123-4567', '5584991234567'],
    ['+55 84 99123-4567', '5584991234567'],
    ['8432123456', '558432123456'],
    ['55991234567', '5555991234567'], // DDD 55 sem DDI
  ])('telefone %s', (raw, expected) => expect(validPhone(raw)).toBe(expected))

  it.each(['991234567', '84899999999999', '84999999999', '', null])('telefone inválido %s', (raw) => {
    expect(validPhone(raw)).toBeNull()
  })

  it('e-mail, nome, cidade, UF e CEP', () => {
    expect(validEmail('  Maria@Exemplo.COM ')).toBe('maria@exemplo.com')
    expect(validEmail('maria@exemplo')).toBeNull()
    expect(normalizeFirstLast('  MARIA  da Silva-2 ')).toEqual({ fn: 'maria', ln: 'da silva' })
    expect(normalizeFirstLast('José')).toEqual({ fn: 'josé', ln: null })
    expect(normalizeCity('São Gonçalo do Amarante')).toBe('sãogonçalodoamarante')
    expect(normalizeState('RN')).toBe('rn')
    expect(normalizeState('Rio Grande do Norte')).toBeNull()
    expect(normalizeZip('59290-000')).toBe('59290000')
    expect(normalizeZip('59290')).toBeNull()
  })

  it('SHA-256 conhecido', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('evento completo: hash em tudo, sem CPF, sem texto aberto', () => {
    const event = buildPurchaseEvent(sale(), 'physical_store', 120)
    expect(event).toMatchObject({
      event_name: 'Purchase', event_id: 'erp:1:sale:10', action_source: 'physical_store',
      event_time: Math.floor(Date.parse(daysAgo(1)) / 1000),
      custom_data: { currency: 'BRL', value: 120, order_id: 'SNT-20261229-0001' },
    })
    expect(event.user_data.ph).toEqual([sha256('5584991234567')])
    expect(event.user_data.em).toEqual([sha256('maria@exemplo.com')])
    expect(event.user_data.country).toEqual([sha256('br')])
    for (const [, values] of Object.entries(event.user_data)) expect(values[0]).toMatch(/^[0-9a-f]{64}$/)
    const json = JSON.stringify(event)
    for (const pii of ['12345678900', sha256('12345678900'), 'maria', '99123']) expect(json.toLowerCase()).not.toContain(pii)
  })

  it('não envia campo vazio e o identificador é determinístico', () => {
    const data = buildUserData(sale(customer({ email: null, city: null, state: null, zip: null, name: 'Ana' })))
    expect(Object.keys(data).sort()).toEqual(['country', 'external_id', 'fn', 'ph'])
    expect(buildEventId(1, 10)).toBe(buildEventId(1, 10))
  })
})

describe('cliente Graph API', () => {
  const TOKEN = 'EAAB' + 'x'.repeat(60)
  const reply = (status: number, body: unknown) => vi.fn().mockResolvedValue({ ok: status < 300, status, json: async () => body }) as unknown as typeof fetch
  const events = [buildPurchaseEvent(sale(), 'physical_store', 120)]

  it('envia para o dataset sem token na URL', async () => {
    const f = reply(200, { events_received: 1 })
    expect(await sendEvents('123', TOKEN, events, 'TEST1', f)).toEqual({ ok: true, data: { events_received: 1 } })
    const [url, init] = (f as any).mock.calls[0]
    expect(url).toBe('https://graph.facebook.com/v27.0/123/events')
    expect(JSON.parse(init.body)).toMatchObject({ test_event_code: 'TEST1', access_token: TOKEN })
  })

  it.each([
    [400, { error: { code: 190, message: 'Invalid OAuth access token' } }, 'auth'],
    [400, { error: { code: 17, message: 'User request limit reached' } }, 'transient'],
    [429, {}, 'transient'],
    [500, {}, 'transient'],
    [400, { error: { code: 100, is_transient: true, message: 'x' } }, 'transient'],
    [400, { error: { code: 100, message: 'Invalid parameter' } }, 'permanent'],
  ])('HTTP %s → %s', async (status, body, kind) => {
    expect(await sendEvents('123', TOKEN, events, null, reply(status, body))).toMatchObject({ ok: false, kind })
  })

  it('falha de rede é transitória', async () => {
    const f = vi.fn().mockRejectedValue(new Error('ECONNRESET')) as unknown as typeof fetch
    expect(await getDataset('123', TOKEN, f)).toMatchObject({ ok: false, kind: 'transient' })
  })

  it('mensagem de erro não vaza token nem dado pessoal', async () => {
    const body = { error: { code: 100, message: `token ${TOKEN} de maria@x.com 5584991234567` } }
    const r = await sendEvents('123', TOKEN, events, null, reply(400, body))
    expect(r).toMatchObject({ ok: false })
    const message = (r as { message: string }).message
    expect(message).not.toContain(TOKEN)
    expect(message).not.toContain('maria@x.com')
    expect(message).not.toContain('5584991234567')
  })
})
