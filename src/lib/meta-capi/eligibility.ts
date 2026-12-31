/**
 * Elegibilidade de uma venda para o evento Purchase da Meta. Função pura.
 *
 * Regras aprovadas (docs/meta-capi-fase1-auditoria.md, D1–D7). Canais são uma
 * lista de PERMITIDOS: canal novo ou desconhecido nunca é enviado.
 */

import { normalizePhoneBR } from '@/lib/utils/phone'

export interface SaleCustomer {
  id: number
  name: string | null
  cpf: string | null
  phone: string | null
  email: string | null
  city: string | null
  state: string | null
  zip: string | null
  isAnonymous: boolean
}

export interface SaleRecord {
  id: number
  companyId: number
  saleNumber: string
  status: string
  total: number
  paymentMethod: string | null
  salesChannel: string | null
  saleOrigin: string | null
  notes: string | null
  createdAt: string
  deliveryMode: string | null
  hasNuvemshopOrder: boolean
  payments: { method: string; netAmount: number }[]
  refundedAmount: number
  customer: SaleCustomer | null
}

export type ActionSource = 'physical_store' | 'chat'

export type ExclusionReason =
  | 'cancelled'
  | 'returned'
  | 'unpaid'
  | 'marketplace'
  | 'nuvemshop'
  | 'unknown_channel'
  | 'ambiguous_site'
  | 'exchange'
  | 'zero_value'
  | 'insufficient_data'
  | 'too_old'

export const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  cancelled: 'Cancelada',
  returned: 'Devolvida',
  unpaid: 'Não paga',
  marketplace: 'Marketplace',
  nuvemshop: 'Nuvemshop / site',
  unknown_channel: 'Canal desconhecido',
  ambiguous_site: 'Origem "site" sem canal confirmado',
  exchange: 'Venda de troca',
  zero_value: 'Sem valor pago',
  insufficient_data: 'Sem telefone ou e-mail válido',
  too_old: 'Fora do limite de tempo da Meta',
}

export type Classification =
  | { eligible: true; actionSource: ActionSource; value: number }
  | { eligible: false; reason: ExclusionReason; actionSource: ActionSource; value: number }

const PAID_STATUSES = new Set(['paid', 'shipped', 'delivered'])
const MARKETPLACES = new Set(['mercadolivre', 'shopee', 'amazon', 'tiktok', 'tiktokshop'])
const DIRECT_CHANNELS = new Set(['pos', 'manual', 'whatsapp', 'wholesale_site'])

const DAY = 86_400_000
const HOUR = 3_600_000

/**
 * Idade máxima aceita pela Meta, com folga para o envio não cair fora do limite
 * entre a classificação e a requisição: loja física 62 dias, demais 7 dias.
 */
export const MAX_AGE_MS: Record<ActionSource, number> = {
  physical_store: 62 * DAY - 2 * HOUR,
  chat: 7 * DAY - HOUR,
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/

export function validEmail(raw: string | null | undefined): string | null {
  const email = (raw ?? '').trim().toLowerCase()
  return EMAIL_RE.test(email) ? email : null
}

/** Telefone em dígitos com DDI 55, ou null se inválido/placeholder. */
export function validPhone(raw: string | null | undefined): string | null {
  const result = normalizePhoneBR(raw)
  if (!result.ok) return null
  const digits = result.e164.slice(1)
  // "84999999999", "84000000000": número de preenchimento, não identifica ninguém.
  return /(\d)\1{7,}$/.test(digits) ? null : digits
}

export function isAnonymousCustomer(c: SaleCustomer): boolean {
  return c.isAnonymous || c.cpf === '11111111111' || /avulso/i.test(c.name ?? '')
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** Valor efetivamente pago: pagamentos líquidos (ou total), menos reembolsos. */
export function paidValue(sale: SaleRecord): number {
  const gross = sale.payments.length
    ? sale.payments.reduce((sum, p) => sum + p.netAmount, 0)
    : sale.total
  return round2(gross - sale.refundedAmount)
}

export function actionSourceFor(sale: SaleRecord): ActionSource {
  return sale.deliveryMode === 'delivery' ? 'chat' : 'physical_store'
}

function exclusionReason(sale: SaleRecord, value: number): ExclusionReason | null {
  if (sale.status === 'cancelled') return 'cancelled'
  if (sale.status === 'returned') return 'returned'
  if (
    !PAID_STATUSES.has(sale.status) ||
    sale.paymentMethod === 'invoice' ||
    sale.payments.some((p) => p.method === 'invoice')
  ) return 'unpaid'

  const channel = sale.salesChannel
  if (channel && MARKETPLACES.has(channel)) return 'marketplace'
  if (channel === 'nuvemshop' || sale.hasNuvemshopOrder || /^pedido nuvemshop/i.test(sale.notes ?? '')) return 'nuvemshop'
  if (channel && !DIRECT_CHANNELS.has(channel)) return 'unknown_channel'
  if (sale.saleOrigin === 'website' && channel !== 'wholesale_site') return 'ambiguous_site'
  if (/^Troca — Venda #/.test(sale.notes ?? '')) return 'exchange'
  if (value <= 0) return 'zero_value'

  const c = sale.customer
  if (!c || isAnonymousCustomer(c) || (!validPhone(c.phone) && !validEmail(c.email))) return 'insufficient_data'
  return null
}

export function classifySale(sale: SaleRecord, now: Date): Classification {
  const value = paidValue(sale)
  const actionSource = actionSourceFor(sale)
  let reason = exclusionReason(sale, value)
  if (!reason && now.getTime() - new Date(sale.createdAt).getTime() > MAX_AGE_MS[actionSource]) reason = 'too_old'
  return reason ? { eligible: false, reason, actionSource, value } : { eligible: true, actionSource, value }
}
