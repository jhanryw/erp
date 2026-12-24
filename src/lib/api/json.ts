/** fetch JSON para telas internas: lança a mensagem de erro da API. */
export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init?.body instanceof FormData ? init : { ...init, headers: { 'Content-Type': 'application/json' } })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? `Erro ${res.status}`)
  return json as T
}
export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Falha inesperada.')
export const parseMoney = (raw: string): number | null => { const n = Number(raw.replace(',', '.')); return raw.trim() && n > 0 ? Math.round(n * 100) / 100 : null }
