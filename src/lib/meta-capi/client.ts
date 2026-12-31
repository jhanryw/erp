/**
 * Cliente mínimo da Graph API (Conversions API). O token vai no corpo/headers,
 * nunca na URL, e é removido de qualquer mensagem de erro.
 */

import type { MetaEvent } from './payload'

export const GRAPH_API_VERSION = 'v27.0'
const BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`
const TIMEOUT_MS = 10_000

/** transient: tentar de novo · auth: parar tudo · permanent: o evento é recusado */
export type MetaErrorKind = 'transient' | 'auth' | 'permanent'

export type MetaResult<T> =
  | { ok: true; data: T }
  | { ok: false; kind: MetaErrorKind; message: string }

const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 341, 613, 80004])
const AUTH_CODES = new Set([10, 102, 190, 200])

export function sanitizeError(message: string, token: string): string {
  return message
    .split(token || '\u0000').join('[token]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[oculto]')
    .replace(/[^\s@]+@[^\s@]+/g, '[e-mail]')
    .replace(/\d{8,}/g, '[número]')
    .slice(0, 300)
}

async function request<T>(url: string, init: RequestInit, token: string, fetchImpl: typeof fetch): Promise<MetaResult<T>> {
  let res: Response
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    return { ok: false, kind: 'transient', message: name === 'TimeoutError' ? 'Tempo esgotado ao chamar a Meta.' : 'Falha de rede ao chamar a Meta.' }
  }

  const body = (await res.json().catch(() => null)) as any
  if (res.ok && body && !body.error) return { ok: true, data: body as T }

  const error = body?.error ?? {}
  const code = Number(error.code)
  const kind: MetaErrorKind =
    AUTH_CODES.has(code) || res.status === 401 || res.status === 403 ? 'auth'
      : error.is_transient === true || TRANSIENT_CODES.has(code) || res.status === 429 || res.status >= 500 || res.ok ? 'transient'
        : 'permanent'
  const detail = [error.message, error.error_user_msg].filter(Boolean).join(' — ') || `HTTP ${res.status}`
  return { ok: false, kind, message: sanitizeError(detail, token) }
}

export interface SendResponse { events_received: number; fbtrace_id?: string }

export function sendEvents(
  datasetId: string,
  token: string,
  events: MetaEvent[],
  testEventCode?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaResult<SendResponse>> {
  return request<SendResponse>(
    `${BASE}/${encodeURIComponent(datasetId)}/events`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: events, access_token: token, ...(testEventCode ? { test_event_code: testEventCode } : {}) }),
    },
    token,
    fetchImpl,
  )
}

/** Só leitura: confirma que o token enxerga o dataset. Não envia evento. */
export function getDataset(datasetId: string, token: string, fetchImpl: typeof fetch = fetch) {
  return request<{ id: string; name?: string }>(
    `${BASE}/${encodeURIComponent(datasetId)}?fields=id,name`,
    { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
    token,
    fetchImpl,
  )
}
