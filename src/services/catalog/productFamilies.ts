/**
 * Famílias de produtos (cores do mesmo modelo) — consulta NEUTRA de canal.
 *
 * A família é o grupo que já existe: `products.color_group_id` → `product_color_groups`
 * (vínculo explícito, mesma empresa garantida por FK composta). Cada cor continua sendo um
 * produto independente (id, SKU, variações, preço e estoque próprios); o grupo só diz que
 * pertencem ao mesmo modelo.
 *
 * Este módulo só LÊ. Quem o consome: tela de gestão dos grupos, widget "Outras cores" da
 * Nuvemshop e, no futuro, os adaptadores de Mercado Livre e Shopee (ex.: usar `groupId` como
 * chave de família). Não conhece nenhum canal e não grava nada.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadAttributesByVariation } from '@/services/wholesale/attributes'
import { selectAllInChunks } from '@/services/wholesale/queryBatching'

export interface FamilyMember {
  productId: number
  name: string
  /** Único valor do atributo "Cor" entre as variações ativas; `null` se não houver ou houver várias cores. */
  color: string | null
  active: boolean
  wholesaleEnabled: boolean
}

export interface ProductFamily {
  groupId: number
  name: string
  /** Todos os produtos do grupo, ordenados por cor (depois nome). Inclui o próprio produto consultado. */
  members: FamilyMember[]
}

type Admin = SupabaseClient

/** Tabela/coluna de agrupamento ainda não existe (migration 202610091300 não aplicada). */
export function isMissingFamilySchema(error: { code?: string; message: string } | null): boolean {
  if (!error) return false
  return error.code === '42P01' || error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST205' ||
    /does not exist|could not find|schema cache/i.test(error.message)
}

const normalize = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/**
 * Cor de cada produto: único valor de "Cor" entre as variações ATIVAS. Lê em lotes e em páginas
 * (nunca depende do limite de 1000 linhas do PostgREST).
 */
export async function loadProductColors(admin: Admin, productIds: number[]): Promise<Map<number, string>> {
  const result = new Map<number, string>()
  const ids = Array.from(new Set(productIds))
  if (ids.length === 0) return result

  const variations = await selectAllInChunks<{ id: number; product_id: number }, number>(ids, (chunk, from, to) =>
    (admin as any).from('product_variations').select('id, product_id').in('product_id', chunk).eq('active', true)
      .order('id', { ascending: true }).range(from, to),
  )
  if (variations.length === 0) return result

  const productOf = new Map(variations.map((v) => [v.id, v.product_id]))
  const attributes = await loadAttributesByVariation(admin, variations.map((v) => v.id))

  const colorsByProduct = new Map<number, Set<string>>()
  for (const [variationId, attrs] of Object.entries(attributes)) {
    const productId = productOf.get(Number(variationId))
    if (productId == null) continue
    for (const a of attrs) {
      if (normalize(a.type) !== 'cor') continue
      const set = colorsByProduct.get(productId) ?? new Set<string>()
      set.add(a.value)
      colorsByProduct.set(productId, set)
    }
  }
  for (const [productId, set] of colorsByProduct) if (set.size === 1) result.set(productId, [...set][0])
  return result
}

function sortMembers(members: FamilyMember[]): FamilyMember[] {
  return [...members].sort((a, b) => (a.color ?? a.name).localeCompare(b.color ?? b.name, 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR'))
}

/**
 * Famílias dos produtos informados (só os que têm grupo). `companyId` vem SEMPRE do servidor.
 * Retorna um Map `productId → família`; produtos sem grupo não aparecem. Sem a migration → Map vazio.
 */
export async function getProductFamilies(companyId: number, productIds: number[]): Promise<Map<number, ProductFamily>> {
  const out = new Map<number, ProductFamily>()
  const ids = Array.from(new Set(productIds))
  if (ids.length === 0) return out
  const admin = createAdminClient() as unknown as Admin

  let own: { id: number; color_group_id: number | null }[]
  try {
    own = await selectAllInChunks<{ id: number; color_group_id: number | null }, number>(ids, (chunk, from, to) =>
      (admin as any).from('products').select('id, color_group_id').eq('company_id', companyId).in('id', chunk)
        .order('id', { ascending: true }).range(from, to))
  } catch (err) {
    if (isMissingFamilySchema({ message: err instanceof Error ? err.message : String(err) })) return out
    throw err
  }

  const groupIds = Array.from(new Set(own.map((p) => p.color_group_id).filter((g): g is number => g != null)))
  if (groupIds.length === 0) return out

  const members = await selectAllInChunks<{ id: number; name: string; active: boolean; wholesale_enabled: boolean; color_group_id: number }, number>(
    groupIds, (chunk, from, to) =>
      (admin as any).from('products').select('id, name, active, wholesale_enabled, color_group_id')
        .eq('company_id', companyId).in('color_group_id', chunk).order('id', { ascending: true }).range(from, to))

  const groups = await selectAllInChunks<{ id: number; name: string }, number>(groupIds, (chunk, from, to) =>
    (admin as any).from('product_color_groups').select('id, name').eq('company_id', companyId).in('id', chunk)
      .order('id', { ascending: true }).range(from, to))
  const groupName = new Map(groups.map((g) => [g.id, g.name]))

  const colors = await loadProductColors(admin, members.map((m) => m.id))

  const familyByGroup = new Map<number, ProductFamily>()
  for (const groupId of groupIds) {
    familyByGroup.set(groupId, {
      groupId,
      name: groupName.get(groupId) ?? '',
      members: sortMembers(members.filter((m) => m.color_group_id === groupId).map((m) => ({
        productId: m.id, name: m.name, color: colors.get(m.id) ?? null, active: m.active, wholesaleEnabled: m.wholesale_enabled,
      }))),
    })
  }
  for (const p of own) {
    if (p.color_group_id == null) continue
    const family = familyByGroup.get(p.color_group_id)
    if (family) out.set(p.id, family)
  }
  return out
}

/** Família de UM produto, ou `null` se ele não tem grupo (ou o agrupamento ainda não existe no banco). */
export async function getProductFamily(companyId: number, productId: number): Promise<ProductFamily | null> {
  return (await getProductFamilies(companyId, [productId])).get(productId) ?? null
}

/** Outros produtos da mesma família (exclui o próprio). Lista vazia se não houver grupo. */
export async function getRelatedProducts(companyId: number, productId: number, options: { onlyActive?: boolean } = {}): Promise<FamilyMember[]> {
  const family = await getProductFamily(companyId, productId)
  if (!family) return []
  return family.members.filter((m) => m.productId !== productId && (options.onlyActive === false || m.active))
}
