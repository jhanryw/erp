/**
 * "Outras cores disponíveis" na página de produto da Nuvemshop — dados do widget.
 *
 * Cada cor continua sendo UM produto independente na loja. A família vem do ERP
 * (`products.color_group_id`); a loja só é consultada para obter URL, miniatura e disponibilidade
 * reais de cada irmão. Somente leitura: nada é criado, alterado ou publicado na Nuvemshop.
 *
 * Resposta PÚBLICA (o navegador do cliente a lê): contém apenas o que já é público na loja —
 * cor, nome, URL da página e imagem. Nunca ids do ERP, SKU, preço, custo ou quantidade.
 */

import { getNuvemshopProduct, type NuvemshopCredentials, type NuvemshopProductResponse } from '@/lib/integrations/nuvemshop'
import { getProductFamily, type FamilyMember } from '@/services/catalog/productFamilies'
import { findNuvemshopMappingsByRemoteProduct, listNuvemshopMappingsForCompany, groupNuvemshopMappings } from './mappings.service'
import { resolveNuvemshopContextForStore } from './context.service'

export interface FamilyWidgetItem {
  /** Rótulo exibido (cor; se o produto não tiver cor única, o nome). */
  color: string
  name: string
  url: string
  image: string | null
}

export interface FamilyWidgetPayload {
  items: FamilyWidgetItem[]
}

export const EMPTY_WIDGET_PAYLOAD: FamilyWidgetPayload = { items: [] }

const CACHE_TTL_MS = 5 * 60 * 1000
/** Respostas vazias por produto não mapeado: curto, para absorver repetição sem segurar dado velho. */
const NEGATIVE_TTL_MS = 60 * 1000
const MAX_ITEMS = 24
/** Teto de entradas: o id do produto vem da URL pública, então o cache nunca pode crescer sem limite. */
const MAX_CACHE_ENTRIES = 500
const cache = new Map<string, { value: FamilyWidgetPayload; expiresAt: number }>()

function remember(key: string, value: FamilyWidgetPayload, expiresAt: number): void {
  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { value, expiresAt })
}

/** Uso em testes. */
export function clearFamilyWidgetCache(): void { cache.clear() }

export interface FamilyWidgetDeps {
  resolveContext: typeof resolveNuvemshopContextForStore
  findMappings: typeof findNuvemshopMappingsByRemoteProduct
  listMappings: typeof listNuvemshopMappingsForCompany
  getFamily: typeof getProductFamily
  getRemoteProduct: (remoteId: string, creds: NuvemshopCredentials) => Promise<NuvemshopProductResponse | null>
  now: () => number
}

const defaultDeps: FamilyWidgetDeps = {
  resolveContext: resolveNuvemshopContextForStore,
  findMappings: findNuvemshopMappingsByRemoteProduct,
  listMappings: listNuvemshopMappingsForCompany,
  getFamily: getProductFamily,
  getRemoteProduct: getNuvemshopProduct,
  now: () => Date.now(),
}

function pickName(name: Record<string, string> | string | undefined): string {
  if (!name) return ''
  if (typeof name === 'string') return name
  return name.pt ?? name.es ?? name.en ?? Object.values(name)[0] ?? ''
}

/** Disponível = visível na loja e com alguma variante vendável (estoque nulo = ilimitado). */
export function isRemoteProductAvailable(p: NuvemshopProductResponse): boolean {
  if (p.published === false) return false
  return (p.variants ?? []).some((v) => v.stock == null || Number(v.stock) > 0)
}

function isHttpUrl(value: string | undefined): value is string {
  if (!value) return false
  try { const u = new URL(value); return u.protocol === 'https:' || u.protocol === 'http:' } catch { return false }
}

function toItem(member: FamilyMember, remote: NuvemshopProductResponse): FamilyWidgetItem | null {
  if (!isRemoteProductAvailable(remote) || !isHttpUrl(remote.canonical_url)) return null
  const remoteName = pickName(remote.name)
  const image = (remote.images ?? []).slice().sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).find((i) => isHttpUrl(i.src))?.src ?? null
  return { color: member.color ?? (remoteName || member.name), name: remoteName || member.name, url: remote.canonical_url, image }
}

/**
 * Outras cores do produto Nuvemshop `remoteProductId` na loja `storeId`.
 * Qualquer situação sem resultado (loja desconhecida, produto sem grupo, sem irmãos
 * publicados) devolve lista vazia — o widget simplesmente não aparece.
 */
export async function getFamilyWidgetPayload(
  input: { storeId: string; remoteProductId: string },
  deps: FamilyWidgetDeps = defaultDeps,
): Promise<FamilyWidgetPayload> {
  const storeId = String(input.storeId ?? '').trim()
  const remoteProductId = String(input.remoteProductId ?? '').trim()
  if (!/^\d+$/.test(storeId) || !/^\d+$/.test(remoteProductId)) return EMPTY_WIDGET_PAYLOAD

  const ctx = await deps.resolveContext(storeId)
  if (!ctx.ok || !ctx.data) return EMPTY_WIDGET_PAYLOAD
  const { companyId, credentials } = ctx.data

  const key = `c${companyId}:s${storeId}:p${remoteProductId}`
  const hit = cache.get(key)
  if (hit && hit.expiresAt > deps.now()) return hit.value

  const own = await deps.findMappings(companyId, remoteProductId)
  if (!own.ok) return EMPTY_WIDGET_PAYLOAD
  if (own.data.length === 0) {
    remember(key, EMPTY_WIDGET_PAYLOAD, deps.now() + NEGATIVE_TTL_MS)
    return EMPTY_WIDGET_PAYLOAD
  }
  const productId = own.data[0].productId

  const family = await deps.getFamily(companyId, productId)
  const siblings = (family?.members ?? []).filter((m) => m.productId !== productId && m.active)
  if (siblings.length === 0) {
    remember(key, EMPTY_WIDGET_PAYLOAD, deps.now() + CACHE_TTL_MS)
    return EMPTY_WIDGET_PAYLOAD
  }

  const all = await deps.listMappings(companyId)
  if (!all.ok) return EMPTY_WIDGET_PAYLOAD
  const byProduct = groupNuvemshopMappings(all.data)

  const items: FamilyWidgetItem[] = []
  const wanted = siblings.slice(0, MAX_ITEMS)
  const results = await Promise.all(wanted.map(async (member) => {
    const remoteId = byProduct.get(member.productId)?.remoteProductId
    if (!remoteId) return null
    try {
      const remote = await deps.getRemoteProduct(remoteId, credentials)
      return remote ? toItem(member, remote) : null
    } catch {
      return null // um irmão com falha não derruba os demais
    }
  }))
  for (const r of results) if (r) items.push(r)

  const payload: FamilyWidgetPayload = { items }
  remember(key, payload, deps.now() + CACHE_TTL_MS)
  return payload
}
