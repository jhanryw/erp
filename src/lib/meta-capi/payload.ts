/**
 * Normalização + SHA-256 dos dados do cliente e montagem do evento Purchase.
 * Regras: developers.facebook.com/docs/marketing-api/conversions-api/parameters/
 * customer-information-parameters. CPF nunca entra. Campo vazio nunca é enviado.
 */

import { createHash } from 'node:crypto'
import { validEmail, validPhone, type ActionSource, type SaleRecord } from './eligibility'

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Minúsculas e sem pontuação/dígitos; acentos preservados (UTF-8). */
function normalizeName(raw: string): string {
  return raw.normalize('NFC').toLowerCase().replace(/[^\p{L}\s]/gu, '').replace(/\s+/g, ' ').trim()
}

export function normalizeFirstLast(fullName: string | null): { fn: string | null; ln: string | null } {
  const [first, ...rest] = normalizeName(fullName ?? '').split(' ')
  return { fn: first || null, ln: rest.join(' ') || null }
}

export function normalizeCity(raw: string | null): string | null {
  return normalizeName(raw ?? '').replace(/\s/g, '') || null
}

export function normalizeState(raw: string | null): string | null {
  const st = (raw ?? '').trim().toLowerCase()
  return /^[a-z]{2}$/.test(st) ? st : null
}

export function normalizeZip(raw: string | null): string | null {
  const zip = (raw ?? '').replace(/\D/g, '')
  return zip.length === 8 ? zip : null
}

export interface MetaEvent {
  event_name: 'Purchase'
  event_id: string
  event_time: number
  action_source: ActionSource
  user_data: Record<string, string[]>
  custom_data: { currency: 'BRL'; value: number; order_id: string }
}

export function buildEventId(companyId: number, saleId: number): string {
  return `erp:${companyId}:sale:${saleId}`
}

export function buildUserData(sale: SaleRecord): Record<string, string[]> {
  const c = sale.customer
  if (!c) return {}
  const { fn, ln } = normalizeFirstLast(c.name)
  const fields: Record<string, string | null> = {
    ph: validPhone(c.phone),
    em: validEmail(c.email),
    fn,
    ln,
    ct: normalizeCity(c.city),
    st: normalizeState(c.state),
    zp: normalizeZip(c.zip),
    country: 'br',
    external_id: `erp:${sale.companyId}:customer:${c.id}`,
  }
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v).map(([k, v]) => [k, [sha256(v as string)]]),
  )
}

export function buildPurchaseEvent(sale: SaleRecord, actionSource: ActionSource, value: number): MetaEvent {
  return {
    event_name: 'Purchase',
    event_id: buildEventId(sale.companyId, sale.id),
    // Data real da venda — nunca a data do envio.
    event_time: Math.floor(new Date(sale.createdAt).getTime() / 1000),
    action_source: actionSource,
    user_data: buildUserData(sale),
    custom_data: { currency: 'BRL', value, order_id: sale.saleNumber },
  }
}
