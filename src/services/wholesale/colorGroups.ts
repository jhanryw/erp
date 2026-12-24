/**
 * Grupos de cores (família de um modelo) do atacado — gestão no ERP.
 *
 * Cada cor é um produto; o vínculo é EXPLÍCITO (`products.color_group_id`). Nada é agrupado
 * automaticamente: `suggestColorGroups` só PROPÕE conjuntos para um humano confirmar.
 * `company_id` nunca vem do cliente; o banco ainda garante a mesma empresa (FK composta).
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { invalidateWholesaleCompany } from '@/lib/wholesale/ttlCache'
import { loadProductColors } from '@/services/catalog/productFamilies'

type Admin = ReturnType<typeof createAdminClient>

export interface ColorGroupMember { productId: number; name: string; color: string | null; active: boolean; wholesaleEnabled: boolean }

/** Erro de schema (tabela/coluna inexistente): a migration 202610091300 ainda não foi aplicada. */
function isMissingSchema(error: { code?: string; message: string } | null): boolean {
  if (!error) return false
  return error.code === '42P01' || error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST205' ||
    /does not exist|could not find|schema cache/i.test(error.message)
}
export interface ColorGroup {
  id: number
  name: string
  members: ColorGroupMember[]
  /** Cores que aparecem em 2+ produtos do mesmo grupo (provável cadastro repetido) — só aviso, não bloqueia. */
  duplicateColors: string[]
}
export interface UngroupedProduct { id: number; name: string; color?: string | null; wholesaleEnabled?: boolean; model?: string | null; category?: string | null }
export interface ColorGroupSuggestion { baseName: string; products: UngroupedProduct[] }

export type GroupResult<T = undefined> = ({ ok: true } & (T extends undefined ? object : { data: T })) | { ok: false; error: string; status: number }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Remove a cor do FIM do nome ("Calcinha Invisible Low Fio Rosê" + "Rosê" → "Calcinha Invisible Low Fio"). */
export function baseNameWithoutColor(name: string, color: string): string | null {
  const n = norm(name), c = norm(color)
  if (!c || !n.endsWith(` ${c}`) && n !== c) return null
  const base = name.trim().slice(0, name.trim().length - color.trim().length).trim()
  return base.length > 0 ? base : null
}

/**
 * Sugestões para revisão humana: produtos SEM grupo, de atacado, com exatamente uma cor e o mesmo nome-base.
 * Pode sugerir produtos de categorias diferentes de propósito — quem decide é o administrador.
 */
export function buildSuggestions(products: Array<{ id: number; name: string; color: string | null }>): ColorGroupSuggestion[] {
  const byBase = new Map<string, { baseName: string; products: UngroupedProduct[] }>()
  for (const p of products) {
    if (!p.color) continue
    const base = baseNameWithoutColor(p.name, p.color)
    if (!base) continue
    const key = norm(base)
    const entry = byBase.get(key) ?? { baseName: base, products: [] }
    entry.products.push({ id: p.id, name: p.name, color: p.color })
    byBase.set(key, entry)
  }
  return Array.from(byBase.values())
    .filter((g) => g.products.length >= 2)
    .map((g) => ({ ...g, products: g.products.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')) }))
    .sort((a, b) => a.baseName.localeCompare(b.baseName, 'pt-BR'))
}

export interface ColorGroupsOverview {
  groups: ColorGroup[]
  ungrouped: UngroupedProduct[]
  suggestions: ColorGroupSuggestion[]
  /** true quando a migration ainda não existe no banco — a tela avisa em vez de falhar. */
  migrationPending: boolean
}

export async function listColorGroups(companyId: number): Promise<ColorGroupsOverview> {
  const admin = createAdminClient()

  const { data: groupRows, error: groupError } = await (admin as any)
    .from('product_color_groups').select('id, name').eq('company_id', companyId).order('name', { ascending: true }) as
    { data: { id: number; name: string }[] | null; error: { code?: string; message: string } | null }
  if (isMissingSchema(groupError)) return { groups: [], ungrouped: [], suggestions: [], migrationPending: true }
  if (groupError) throw new Error(`Falha ao listar grupos de cores: ${groupError.message}`)

  const { data: products, error: productError } = await (admin as any)
    .from('products').select('id, name, active, wholesale_enabled, color_group_id, product_kind, modelo, category_id').eq('company_id', companyId).order('name', { ascending: true }) as
    { data: { id: number; name: string; active: boolean; wholesale_enabled: boolean; color_group_id: number | null; product_kind?: string; modelo?: string | null; category_id?: number | null }[] | null; error: { code?: string; message: string } | null }
  if (isMissingSchema(productError)) return { groups: [], ungrouped: [], suggestions: [], migrationPending: true }
  if (productError) throw new Error(`Falha ao listar produtos: ${productError.message}`)

  // Kits são ofertas comerciais, nunca membros de família.
  const all = (products ?? []).filter((p) => p.product_kind !== 'kit')

  // Cor de cada produto (membros e candidatos), lida em lotes/páginas.
  const colors = await loadProductColors(admin as any, all.filter((p) => p.active || p.color_group_id != null).map((p) => p.id))

  const groups: ColorGroup[] = (groupRows ?? []).map((g) => {
    const members = all.filter((p) => p.color_group_id === g.id)
      .map((p) => ({ productId: p.id, name: p.name, color: colors.get(p.id) ?? null, active: p.active, wholesaleEnabled: p.wholesale_enabled }))
    const seen = new Map<string, { label: string; n: number }>()
    for (const m of members) {
      if (!m.color) continue
      const k = norm(m.color)
      const e = seen.get(k) ?? { label: m.color, n: 0 }
      e.n += 1
      seen.set(k, e)
    }
    return { id: g.id, name: g.name, members, duplicateColors: [...seen.values()].filter((e) => e.n > 1).map((e) => e.label) }
  })

  // Candidatos = QUALQUER produto ativo sem grupo (o agrupamento vale para todos os canais, não só para o atacado).
  // Membros inativos continuam listados no grupo (para poder removê-los).
  const ungroupedRows = all.filter((p) => p.color_group_id == null && p.active)
  const categoryIds = [...new Set(ungroupedRows.map((p) => p.category_id).filter((c): c is number => c != null))]
  const categoryName = new Map<number, string>()
  if (categoryIds.length > 0) {
    const { data: categories } = await (admin as any).from('categories').select('id, name').in('id', categoryIds) as { data: { id: number; name: string }[] | null }
    for (const c of categories ?? []) categoryName.set(c.id, c.name)
  }
  const ungrouped: UngroupedProduct[] = ungroupedRows.map((p) => ({ id: p.id, name: p.name, color: colors.get(p.id) ?? null, wholesaleEnabled: p.wholesale_enabled, model: p.modelo ?? null, category: categoryName.get(p.category_id ?? 0) ?? null }))

  const suggestions = buildSuggestions(ungroupedRows.map((p) => ({ id: p.id, name: p.name, color: colors.get(p.id) ?? null })))

  return { groups, ungrouped, suggestions, migrationPending: false }
}

async function productsAreEligible(admin: Admin, companyId: number, productIds: number[], groupId: number | null): Promise<GroupResult> {
  const { data } = await (admin as any)
    .from('products').select('id, color_group_id').eq('company_id', companyId).in('id', productIds) as
    { data: { id: number; color_group_id: number | null }[] | null }
  const found = data ?? []
  if (found.length !== productIds.length) return { ok: false, error: 'Há produtos que não pertencem a esta empresa.', status: 422 }
  const taken = found.filter((p) => p.color_group_id != null && p.color_group_id !== groupId)
  if (taken.length > 0) return { ok: false, error: 'Há produtos que já pertencem a outro grupo de cores. Remova-os do outro grupo primeiro.', status: 409 }
  return { ok: true }
}

export async function createColorGroup(companyId: number, name: string, productIds: number[]): Promise<GroupResult<{ id: number }>> {
  const ids = Array.from(new Set(productIds))
  if (ids.length < 2) return { ok: false, error: 'Um grupo precisa de pelo menos 2 produtos.', status: 422 }

  const admin = createAdminClient()
  const eligible = await productsAreEligible(admin, companyId, ids, null)
  if (!eligible.ok) return eligible

  const { data: group, error } = await (admin as any)
    .from('product_color_groups').insert({ company_id: companyId, name }).select('id').single() as { data: { id: number } | null; error: { message: string } | null }
  if (error || !group) return { ok: false, error: error?.message ?? 'Falha ao criar o grupo.', status: 500 }

  const { error: linkError } = await (admin as any).from('products').update({ color_group_id: group.id }).eq('company_id', companyId).in('id', ids) as { error: { message: string } | null }
  if (linkError) {
    await (admin as any).from('product_color_groups').delete().eq('company_id', companyId).eq('id', group.id)
    return { ok: false, error: linkError.message, status: 500 }
  }
  invalidateWholesaleCompany(companyId)
  return { ok: true, data: { id: group.id } }
}

export async function updateColorGroup(companyId: number, groupId: number, patch: { name?: string; productIds?: number[] }): Promise<GroupResult> {
  const admin = createAdminClient()
  const { data: group } = await (admin as any).from('product_color_groups').select('id').eq('company_id', companyId).eq('id', groupId).maybeSingle() as { data: { id: number } | null }
  if (!group) return { ok: false, error: 'Grupo não encontrado.', status: 404 }

  if (patch.name !== undefined) {
    const { error } = await (admin as any).from('product_color_groups').update({ name: patch.name }).eq('company_id', companyId).eq('id', groupId)
    if (error) return { ok: false, error: error.message, status: 500 }
  }

  if (patch.productIds !== undefined) {
    const ids = Array.from(new Set(patch.productIds))
    // Pode ficar com 1 produto (sem efeito no site até outro ser adicionado); para desfazer, exclua o grupo.
    if (ids.length < 1) return { ok: false, error: 'Informe ao menos 1 produto. Para desfazer, exclua o grupo.', status: 422 }
    const eligible = await productsAreEligible(admin, companyId, ids, groupId)
    if (!eligible.ok) return eligible
    // Libera quem saiu e vincula quem entrou.
    await (admin as any).from('products').update({ color_group_id: null }).eq('company_id', companyId).eq('color_group_id', groupId)
    const { error } = await (admin as any).from('products').update({ color_group_id: groupId }).eq('company_id', companyId).in('id', ids)
    if (error) return { ok: false, error: error.message, status: 500 }
  }
  invalidateWholesaleCompany(companyId)
  return { ok: true }
}

export async function deleteColorGroup(companyId: number, groupId: number): Promise<GroupResult> {
  const admin = createAdminClient()
  const { data: group } = await (admin as any).from('product_color_groups').select('id').eq('company_id', companyId).eq('id', groupId).maybeSingle() as { data: { id: number } | null }
  if (!group) return { ok: false, error: 'Grupo não encontrado.', status: 404 }

  // Família com kits não é apagada (o banco também impede): desfazer os vínculos deixaria os kits sem origem.
  const kits = await (admin as any).from('kit_specs').select('product_id', { count: 'exact', head: true }).eq('company_id', companyId).eq('family_id', groupId) as { count: number | null; error: unknown }
  if (!kits.error && (kits.count ?? 0) > 0) {
    return { ok: false, error: `Esta família tem ${kits.count} kit(s) vinculado(s) e não pode ser excluída.`, status: 409 }
  }

  await (admin as any).from('products').update({ color_group_id: null }).eq('company_id', companyId).eq('color_group_id', groupId)
  const { error } = await (admin as any).from('product_color_groups').delete().eq('company_id', companyId).eq('id', groupId)
  if (error) return { ok: false, error: error.message, status: 500 }
  invalidateWholesaleCompany(companyId)
  return { ok: true }
}
