/**
 * Catálogo comercial: um KIT COMERCIAL por família × quantidade de peças,
 * reunindo os kits já cadastrados (cor única, fixo, sortido) como variações.
 * A visão é derivada de kit_specs — nenhum produto, SKU, componente ou saldo é
 * movido. Configurações reutilizáveis ficam em catalog_profiles.
 *
 * `companyId`/`userId` vêm SEMPRE da sessão.
 */
import { preserveOtherSizes } from '@/lib/channels/sizeRows'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadKitCompositions } from '@/services/inventory/availability.service'
import { mergeProfiles, type CatalogProfile } from '@/lib/catalog/offerPlanner'
import { loadFamilyCatalog, type FamilyCatalog, type FamilyKit } from './familyCatalog.service'
import type { ServiceOutcome } from '../produtos.service'

const ok = <T>(data: T): ServiceOutcome<T> => ({ ok: true, data })
const fail = (error: string, status = 500): ServiceOutcome<never> => ({ ok: false, error, status })
const MIGRATION = 'Migration 202612251000_catalog_commercial ainda não foi aplicada neste banco.'
const missingTable = (e: { code?: string; message: string }) => e.code === '42P01' || e.code === 'PGRST205' || /catalog_profiles/.test(e.message)

export interface FamilyProfiles {
  family: CatalogProfile
  byPieces: Record<number, CatalogProfile>
  /** false = migration ainda não aplicada (a tela segue só para leitura). */
  available: boolean
}

/** Comum (canal '') ← específico do Mercado Livre, por nível. */
export async function loadProfiles(companyId: number, familyId: number, channel = 'mercadolivre'): Promise<ServiceOutcome<FamilyProfiles>> {
  const admin = createAdminClient() as any
  const { data, error } = await admin.from('catalog_profiles').select('pieces, channel, config')
    .eq('company_id', companyId).eq('family_id', familyId).in('channel', ['', channel])
  if (error) return missingTable(error) ? ok({ family: {}, byPieces: {}, available: false }) : fail(error.message)
  const rows = ((data ?? []) as Array<{ pieces: number; channel: string; config: CatalogProfile }>).sort((a, b) => a.channel.length - b.channel.length)
  const levels: Record<number, CatalogProfile> = {}
  for (const r of rows) levels[r.pieces] = mergeProfiles(levels[r.pieces], r.config)
  const { 0: family = {}, ...byPieces } = levels
  return ok({ family, byPieces, available: true })
}

/** Grava (substituindo as chaves enviadas) a configuração de um nível. */
export async function saveProfile(
  session: { companyId: number; userId: string },
  input: { familyId: number; pieces: number; channel: '' | 'mercadolivre'; config: CatalogProfile; preserve_sizes?: boolean },
): Promise<ServiceOutcome<{ removedRows: number }>> {
  const admin = createAdminClient() as any
  const { data: family } = await admin.from('product_color_groups').select('id').eq('company_id', session.companyId).eq('id', input.familyId).maybeSingle()
  if (!family) return fail('Família não encontrada.', 404)
  const key = { company_id: session.companyId, family_id: input.familyId, pieces: input.pieces, channel: input.channel }
  const current = await admin.from('catalog_profiles').select('config').match(key).maybeSingle()
  if (current.error) return fail(missingTable(current.error) ? MIGRATION : current.error.message, 503)
  const saved: CatalogProfile = current.data?.config ?? {}
  let config = input.config
  let removedRows = 0
  if (input.preserve_sizes) {
    const { removedRows: removed, ...merged } = preserveOtherSizes(saved, input.config)
    config = { ...input.config, ...merged }
    removedRows = removed.length
  }
  const { error } = await admin.from('catalog_profiles').upsert(
    { ...key, config: { ...saved, ...config }, updated_by: session.userId },
    { onConflict: 'company_id,family_id,pieces,channel' },
  )
  return error ? fail(error.message, 422) : ok({ removedRows })
}

export interface CommercialVariation {
  variationId: number
  productId: number
  /** Igual ao optionKey das ofertas: cor (cor única) ou o próprio kit. */
  optionKey: string
  optionLabel: string
  kind: FamilyKit['type']
  sizeId: number | null
  size: string | null
  sku: string
  active: boolean
  available: number
  price: number
  components: string
}

export interface CommercialKit {
  pieces: number
  name: string
  variations: CommercialVariation[]
  options: Array<{ key: string; label: string; kind: FamilyKit['type']; productId: number }>
  sizes: Array<{ id: number | null; name: string }>
}

const KIND_ORDER = { single_color: 0, mixed: 1, fixed: 2 } as const

export function optionLabelOf(kit: FamilyKit, familyName: string): string {
  if (kit.type === 'single_color') return kit.variations.find((v) => v.color)?.color ?? kit.name
  const rest = kit.name.replace(`Kit ${kit.pieces} ${familyName}`, '').trim()
  return rest || kit.name
}

/** Agrupa os kits da família por quantidade. PURO (usado também nos testes). */
export function groupCommercialKits(
  family: Pick<FamilyCatalog, 'name' | 'kits' | 'sizes'>,
  names: Record<number, CatalogProfile>,
  prices: Map<number, number>,
  components: Map<number, string>,
): CommercialKit[] {
  return [...new Set(family.kits.map((k) => k.pieces))].sort((a, b) => a - b).map((pieces) => {
    const members = family.kits.filter((k) => k.pieces === pieces)
      .map((k) => ({ kit: k, label: optionLabelOf(k, family.name) }))
      .sort((a, b) => KIND_ORDER[a.kit.type] - KIND_ORDER[b.kit.type] || a.label.localeCompare(b.label, 'pt-BR'))
    const variations: CommercialVariation[] = members.flatMap(({ kit, label }) => kit.variations.map((v) => ({
      variationId: v.id, productId: kit.productId,
      optionKey: kit.type === 'single_color' ? String(v.colorId ?? 0) : `kit${kit.productId}`,
      optionLabel: label, kind: kit.type, sizeId: v.sizeId, size: v.size, sku: v.sku,
      active: kit.active && v.active, available: v.available, price: prices.get(v.id) ?? 0,
      components: kit.type === 'mixed' ? 'Definidos pelo ERP na venda' : components.get(v.id) ?? '',
    })))
    const options = [...new Map(members.flatMap(({ kit, label }) => variations.filter((v) => v.productId === kit.productId)
      .map((v) => [v.optionKey, { key: v.optionKey, label, kind: kit.type, productId: kit.productId }] as const))).values()]
    const sizes = [...new Map(variations.map((v) => [v.sizeId, { id: v.sizeId, name: v.size ?? 'Único' }])).values()].sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
    return { pieces, name: names[pieces]?.name?.trim() || `Kit ${pieces} ${family.name}`, variations, options, sizes }
  })
}

export async function loadCommercialKits(companyId: number, familyId: number): Promise<ServiceOutcome<{ family: FamilyCatalog; kits: CommercialKit[]; profiles: FamilyProfiles }>> {
  const catalog = await loadFamilyCatalog(companyId, familyId)
  if (!catalog.ok) return catalog
  const profiles = await loadProfiles(companyId, familyId)
  if (!profiles.ok) return profiles
  const ids = catalog.data.kits.flatMap((k) => k.variations.map((v) => v.id))
  const prices = new Map<number, number>()
  const text = new Map<number, string>()
  if (ids.length) {
    const admin = createAdminClient() as any
    const rows = await admin.from('product_variations').select('id, price_override, products:product_id ( base_price )').in('id', ids)
    if (rows.error) return fail(rows.error.message)
    for (const r of rows.data as Array<{ id: number; price_override: number | null; products: { base_price: number } | null }>) {
      prices.set(r.id, Number(r.price_override ?? r.products?.base_price ?? 0))
    }
    const compositions = await loadKitCompositions(companyId, ids)
    if (!compositions.ok) return compositions
    const componentIds = [...new Set([...compositions.data.values()].flat().map((c) => c.component_product_variation_id))]
    const skus = componentIds.length ? await admin.from('product_variations').select('id, sku_variation').in('id', componentIds) : { data: [] }
    const sku = new Map(((skus.data ?? []) as Array<{ id: number; sku_variation: string }>).map((v) => [v.id, v.sku_variation]))
    for (const [id, lines] of compositions.data) text.set(id, lines.map((l) => `${l.quantity}× ${sku.get(l.component_product_variation_id) ?? '?'}`).join(' · '))
  }
  return ok({ family: catalog.data, kits: groupCommercialKits(catalog.data, profiles.data.byPieces, prices, text), profiles: profiles.data })
}

export type KitEdit =
  /** Preço do ERP (vale para PDV) em todas as variações do kit comercial. */
  | { type: 'erp_price'; price: number }
  | { type: 'variation_price'; variationId: number; price: number | null }
  | { type: 'variation_active'; variationId: number; active: boolean }

/** Edições do cadastro comercial. Só tocam preço/ativo de kits desta família; nunca estoque ou custo. */
export async function editCommercialKit(companyId: number, familyId: number, pieces: number, edit: KitEdit): Promise<ServiceOutcome<true>> {
  const catalog = await loadFamilyCatalog(companyId, familyId)
  if (!catalog.ok) return catalog
  const members = catalog.data.kits.filter((k) => k.pieces === pieces)
  if (!members.length) return fail('Kit não encontrado nesta família.', 404)
  const admin = createAdminClient() as any
  const variationIds = members.flatMap((k) => k.variations.map((v) => v.id))
  if (edit.type === 'erp_price') {
    const products = await admin.from('products').update({ base_price: edit.price }).eq('company_id', companyId).in('id', members.map((k) => k.productId))
    if (products.error) return fail(products.error.message, 422)
    // Sem isso, um preço próprio antigo da variação continuaria vencendo.
    const cleared = await admin.from('product_variations').update({ price_override: null }).in('id', variationIds)
    return cleared.error ? fail(cleared.error.message, 422) : ok(true)
  }
  if (!variationIds.includes(edit.variationId)) return fail('Variação não pertence a este kit.', 404)
  const patch = edit.type === 'variation_price' ? { price_override: edit.price } : { active: edit.active }
  const { error } = await admin.from('product_variations').update(patch).eq('id', edit.variationId)
  return error ? fail(error.message, 422) : ok(true)
}
