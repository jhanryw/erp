/**
 * Listagem administrativa de produtos com o status do atacado.
 *
 * Performance: o status é calculado EM LOTE (`loadWholesaleAdminSummaries`)
 * — nunca uma consulta por produto.
 *   - Sem filtro de "situação": paginação no banco (`.range()` + count) e o
 *     status só é calculado para os produtos DA PÁGINA (~50).
 *   - Com filtro de situação (vendável / sem preço / sem estoque / sem
 *     imagem): a situação depende de variações+estoque+imagens, então o
 *     status é calculado, em lote, para os produtos HABILITADOS no atacado
 *     (conjunto curado, não o cadastro inteiro), filtrado e paginado em
 *     memória sobre ids leves.
 *
 * Tenant: TODA consulta filtra `company_id`.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { selectAllPages } from './queryBatching'
import { loadWholesaleAdminSummaries, type WholesaleProductSummary } from './adminStatus'
import { sanitizePostgrestSearch } from '@/lib/utils/postgrest-search'

export const ADMIN_PAGE_SIZE = 50

export type AtacadoFilter = 'ativos' | 'inativos'
export type SituacaoFilter = 'vendaveis' | 'sem_preco' | 'sem_estoque' | 'sem_imagem'

export const ATACADO_FILTERS: AtacadoFilter[] = ['ativos', 'inativos']
export const SITUACAO_FILTERS: SituacaoFilter[] = ['vendaveis', 'sem_preco', 'sem_estoque', 'sem_imagem']

export interface AdminListFilters {
  search?: string
  atacado?: AtacadoFilter
  situacao?: SituacaoFilter
  /** `products.supplier_id` — filtra no banco, junto com todos os demais filtros. */
  supplierId?: number
  page?: number
  /** true = visão secundária: um registro por produto (inclusive os kits internos de cada cor). */
  technical?: boolean
}

export interface AdminProductRow {
  id: number
  name: string
  sku: string
  base_cost: number
  base_price: number
  margin_pct: number
  photo_url: string | null
  active: boolean
  wholesale_enabled: boolean
  wholesale_price: number | null
  /** 'kit' = produto composto (estoque derivado). Ausente em linhas antigas de teste → tratado como standard. */
  product_kind?: 'standard' | 'kit'
  categories: { id: number; name: string } | { id: number; name: string }[] | null
  suppliers: { id: number; name: string } | { id: number; name: string }[] | null
  brands: { id: number; name: string } | { id: number; name: string }[] | null
  /** Linha que representa um KIT COMERCIAL (família × peças). Os registros internos continuam intactos. */
  kit?: CommercialRow
}

export interface CommercialRow {
  familyId: number
  pieces: number
  /** Todos os produtos-kit internos deste kit comercial (ações em massa valem para todos). */
  memberIds: number[]
  priceMin: number
  priceMax: number
  anyActive: boolean
  /** Status do atacado igual em todos os registros, ou null (misto). */
  wholesaleStatus: WholesaleProductSummary['status'] | null
  hasImage: boolean
}

export interface AdminListResult {
  products: AdminProductRow[]
  summaries: Map<number, WholesaleProductSummary>
  total: number
  page: number
  totalPages: number
}

const FULL_COLUMNS = `id, name, sku, base_cost, base_price, margin_pct, photo_url, active, wholesale_enabled, wholesale_price, product_kind,
             categories:category_id (id, name), suppliers:supplier_id (id, name), brands:brand_id (id, name)`

function baseQuery(admin: SupabaseClient, companyId: number, columns: string, filters: AdminListFilters, enabled: boolean | undefined, withCount = false) {
  let query = (admin as any)
    .from('products')
    .select(columns, withCount ? { count: 'exact' } : undefined)
    .eq('company_id', companyId)

  if (enabled !== undefined) query = query.eq('wholesale_enabled', enabled)
  if (filters.supplierId !== undefined) query = query.eq('supplier_id', filters.supplierId)
  const search = filters.search ? sanitizePostgrestSearch(filters.search) : ''
  if (search) query = query.or(`name.ilike.%${search}%,sku.ilike.%${search}%`)
  return query.order('name', { ascending: true }).order('id', { ascending: true })
}

function matchesSituacao(summary: WholesaleProductSummary, situacao: SituacaoFilter): boolean {
  switch (situacao) {
    case 'vendaveis': return summary.status === 'sellable'
    case 'sem_preco': return summary.status === 'no_price'
    case 'sem_estoque': return summary.status === 'no_stock'
    case 'sem_imagem': return !summary.hasImage
  }
}

export async function listProductsForAdmin(admin: SupabaseClient, companyId: number, filters: AdminListFilters): Promise<AdminListResult> {
  const requestedPage = Math.max(1, filters.page ?? 1)
  const offset = (requestedPage - 1) * ADMIN_PAGE_SIZE

  // "Situação" só faz sentido para produtos habilitados no atacado.
  const enabled: boolean | undefined = filters.situacao ? true : filters.atacado === 'ativos' ? true : filters.atacado === 'inativos' ? false : undefined
  if (filters.situacao && filters.atacado === 'inativos') {
    return { products: [], summaries: new Map(), total: 0, page: 1, totalPages: 1 }
  }

  const refs = filters.technical ? new Map<number, KitRef>() : await loadKitRefs(admin, companyId)
  if (refs.size) return listCommercial(admin, companyId, filters, enabled, refs, requestedPage)

  if (!filters.situacao) {
    const { data, count, error } = await baseQuery(admin, companyId, FULL_COLUMNS, filters, enabled, true).range(offset, offset + ADMIN_PAGE_SIZE - 1) as
      { data: AdminProductRow[] | null; count: number | null; error: { message: string } | null }
    if (error) throw new Error(`Falha ao listar produtos: ${error.message}`)

    const products = data ?? []
    const total = count ?? products.length
    const summaries = await loadWholesaleAdminSummaries(admin, companyId, products)
    return { products, summaries, total, page: requestedPage, totalPages: Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE)) }
  }

  // Com filtro de situação: candidatos leves (habilitados) → status em lote → filtra → pagina.
  const candidates = await selectAllPages<{ id: number; active: boolean; wholesale_enabled: boolean; wholesale_price: number | null }>((from, to) =>
    baseQuery(admin, companyId, 'id, active, wholesale_enabled, wholesale_price', filters, true).range(from, to),
  )
  const allSummaries = await loadWholesaleAdminSummaries(admin, companyId, candidates)
  const matchingIds = candidates.filter((c) => matchesSituacao(allSummaries.get(c.id)!, filters.situacao!)).map((c) => c.id)

  const total = matchingIds.length
  const pageIds = matchingIds.slice(offset, offset + ADMIN_PAGE_SIZE)
  let products: AdminProductRow[] = []
  if (pageIds.length > 0) {
    const { data, error } = await (admin as any)
      .from('products')
      .select(FULL_COLUMNS)
      .eq('company_id', companyId)
      .in('id', pageIds)
      .order('name', { ascending: true })
      .order('id', { ascending: true }) as { data: AdminProductRow[] | null; error: { message: string } | null }
    if (error) throw new Error(`Falha ao listar produtos: ${error.message}`)
    products = data ?? []
  }

  return { products, summaries: allSummaries, total, page: requestedPage, totalPages: Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE)) }
}

// ─── Visão comercial: um cadastro por família × quantidade ───────────────────

interface KitRef { familyId: number; pieces: number; name: string }

/** Kits de família da empresa, com o nome comercial. Vazio = listagem igual à de sempre. */
async function loadKitRefs(admin: SupabaseClient, companyId: number): Promise<Map<number, KitRef>> {
  const specs = await (admin as any).from('kit_specs').select('product_id, family_id, pieces').eq('company_id', companyId)
  const rows = (specs.error ? [] : specs.data ?? []) as Array<{ product_id: number; family_id: number; pieces: number }>
  if (!rows.length) return new Map()
  const ids = [...new Set(rows.map((r) => r.family_id))]
  const [families, profiles] = await Promise.all([
    (admin as any).from('product_color_groups').select('id, name').eq('company_id', companyId).in('id', ids),
    (admin as any).from('catalog_profiles').select('family_id, pieces, config').eq('company_id', companyId).eq('channel', '').in('family_id', ids),
  ])
  const familyName = new Map(((families.data ?? []) as Array<{ id: number; name: string }>).map((f) => [f.id, f.name]))
  // Tabela ausente (migration não aplicada) → só o nome padrão.
  const custom = new Map(((profiles.data ?? []) as Array<{ family_id: number; pieces: number; config: { name?: string } }>)
    .map((r) => [`${r.family_id}:${r.pieces}`, r.config?.name?.trim()]))
  return new Map(rows.map((r) => [r.product_id, {
    familyId: r.family_id, pieces: r.pieces,
    name: custom.get(`${r.family_id}:${r.pieces}`) || `Kit ${r.pieces} ${familyName.get(r.family_id) ?? ''}`.trim(),
  }]))
}

type Candidate = { id: number; name: string; active: boolean; wholesale_enabled: boolean; wholesale_price: number | null }
const keyOf = (r: KitRef) => `k:${r.familyId}:${r.pieces}`
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Também acha o kit comercial pelo nome comercial ou pelo SKU de uma variação interna. */
async function matchingKitIds(admin: SupabaseClient, companyId: number, filters: AdminListFilters, refs: Map<number, KitRef>): Promise<number[]> {
  const search = filters.search ? sanitizePostgrestSearch(filters.search) : ''
  if (!search) return []
  const ids = [...refs.keys()]
  const bySku = await (admin as any).from('product_variations').select('product_id').in('product_id', ids).ilike('sku_variation', `%${search}%`)
  const hits = new Set(((bySku.data ?? []) as Array<{ product_id: number }>).map((v) => v.product_id))
  for (const [id, ref] of refs) if (fold(ref.name).includes(fold(search))) hits.add(id)
  if (!hits.size) return []
  // Os demais filtros (fornecedor, atacado) continuam valendo.
  const allowed = await selectAllPages<{ id: number }>((from, to) =>
    baseQuery(admin, companyId, 'id', { ...filters, search: undefined }, filters.situacao ? true : filters.atacado ? filters.atacado === 'ativos' : undefined)
      .in('id', [...hits]).range(from, to))
  return allowed.map((a) => a.id)
}

async function listCommercial(
  admin: SupabaseClient, companyId: number, filters: AdminListFilters, enabled: boolean | undefined,
  refs: Map<number, KitRef>, page: number,
): Promise<AdminListResult> {
  let candidates = await selectAllPages<Candidate>((from, to) =>
    baseQuery(admin, companyId, 'id, name, active, wholesale_enabled, wholesale_price', filters, enabled).range(from, to))
  const extra = (await matchingKitIds(admin, companyId, filters, refs)).filter((id) => !candidates.some((c) => c.id === id))
  if (extra.length) {
    const { data } = await (admin as any).from('products').select('id, name, active, wholesale_enabled, wholesale_price').eq('company_id', companyId).in('id', extra)
    candidates = [...candidates, ...((data ?? []) as Candidate[])]
  }
  if (filters.situacao) {
    const all = await loadWholesaleAdminSummaries(admin, companyId, candidates)
    candidates = candidates.filter((c) => matchesSituacao(all.get(c.id)!, filters.situacao!))
  }

  const entries = new Map<string, { label: string; productId: number | null }>()
  for (const c of candidates) {
    const ref = refs.get(c.id)
    if (ref) entries.set(keyOf(ref), { label: ref.name, productId: null })
    else entries.set(`p:${c.id}`, { label: c.name, productId: c.id })
  }
  const ordered = [...entries].sort(([, a], [, b]) => a.label.localeCompare(b.label, 'pt-BR'))
  const total = ordered.length
  const pageEntries = ordered.slice((page - 1) * ADMIN_PAGE_SIZE, page * ADMIN_PAGE_SIZE)
  const membersOf = (key: string) => [...refs].filter(([, r]) => keyOf(r) === key).map(([id]) => id)
  const pageIds = pageEntries.flatMap(([key, e]) => (e.productId ? [e.productId] : membersOf(key)))

  let rows: AdminProductRow[] = []
  if (pageIds.length) {
    const { data, error } = await (admin as any).from('products').select(FULL_COLUMNS).eq('company_id', companyId).in('id', pageIds)
    if (error) throw new Error(`Falha ao listar produtos: ${error.message}`)
    rows = data ?? []
  }
  const summaries = await loadWholesaleAdminSummaries(admin, companyId, rows)
  const byId = new Map(rows.map((r) => [r.id, r]))
  const products = pageEntries.flatMap(([key, e]): AdminProductRow[] => {
    if (e.productId) return byId.has(e.productId) ? [byId.get(e.productId)!] : []
    const members = membersOf(key).map((id) => byId.get(id)).filter((r): r is AdminProductRow => Boolean(r))
    if (!members.length) return []
    const ref = refs.get(members[0].id)!
    const statuses = new Set(members.map((m) => summaries.get(m.id)?.status ?? 'disabled'))
    const prices = members.map((m) => Number(m.base_price))
    return [{
      ...members[0], name: ref.name,
      kit: {
        familyId: ref.familyId, pieces: ref.pieces, memberIds: members.map((m) => m.id),
        priceMin: Math.min(...prices), priceMax: Math.max(...prices), anyActive: members.some((m) => m.active),
        wholesaleStatus: statuses.size === 1 ? [...statuses][0] : null,
        hasImage: members.every((m) => summaries.get(m.id)?.hasImage),
      },
    }]
  })
  return { products, summaries, total, page, totalPages: Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE)) }
}
