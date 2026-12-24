/**
 * Catálogo comercial da família: produtos físicos, estoque por cor×tamanho,
 * kits, anúncios e geração da matriz. Independente de canal.
 *
 * `companyId`/`userId` vêm SEMPRE da sessão. Nenhuma função aqui movimenta
 * estoque: a única escrita é `rpc_create_family_kit` (cadastro) e os padrões
 * de sortido.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { getVariationAvailability } from '@/services/inventory/availability.service'
import {
  familyColors, familySizes, planKitMatrix,
  type CompositionType, type FamilyProduct, type MatrixRequest, type MixRule, type PlannedKit,
} from '@/lib/kits/matrix'
import type { ServiceOutcome } from '../produtos.service'

const ok = <T>(data: T): ServiceOutcome<T> => ({ ok: true, data })
const fail = (error: string, status = 500): ServiceOutcome<never> => ({ ok: false, error, status })

export interface FamilyKit {
  productId: number
  name: string
  active: boolean
  type: CompositionType
  pieces: number
  signature: string
  minColors: number
  maxPerColor: number
  safetyStock: number
  excludedColorIds: number[]
  variations: Array<{ id: number; sku: string; sizeId: number | null; size: string | null; colorId: number | null; color: string | null; active: boolean; available: number }>
}

export interface FamilyCatalog {
  id: number
  name: string
  products: Array<FamilyProduct & { categoryId: number | null; basePrice: number }>
  colors: Array<{ id: number; name: string }>
  sizes: Array<{ id: number | null; name: string }>
  totalStock: number
  kits: FamilyKit[]
  mixDefaults: Record<string, MixRule>
  /** Produtos físicos ativos ainda sem família (para organizar o catálogo). */
  ungroupedCount: number
}

interface VariationRow {
  id: number
  product_id: number
  sku_variation: string
  active: boolean
  product_variation_attributes: Array<{
    variation_value_id: number
    variation_types: { slug: string } | null
    variation_values: { value: string } | null
  }> | null
}

const VARIATION_COLUMNS = `id, product_id, sku_variation, active,
  product_variation_attributes ( variation_value_id, variation_types:variation_type_id ( slug ), variation_values:variation_value_id ( value ) )`

const attr = (v: VariationRow, slug: string) => (v.product_variation_attributes ?? []).find((a) => a.variation_types?.slug === slug) ?? null

export async function loadFamilyCatalog(companyId: number, familyId: number): Promise<ServiceOutcome<FamilyCatalog>> {
  const admin = createAdminClient() as any

  const { data: group, error: groupError } = await admin.from('product_color_groups')
    .select('id, name').eq('company_id', companyId).eq('id', familyId).maybeSingle()
  if (groupError) return fail(groupError.message)
  if (!group) return fail('Família não encontrada.', 404)

  const [members, specs, ungrouped, defaults] = await Promise.all([
    admin.from('products').select('id, name, active, category_id, base_price')
      .eq('company_id', companyId).eq('color_group_id', familyId).order('name'),
    admin.from('kit_specs').select('*').eq('company_id', companyId).eq('family_id', familyId),
    admin.from('products').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('active', true).eq('product_kind', 'standard').is('color_group_id', null),
    admin.from('kit_mix_defaults').select('pieces, min_colors, max_per_color').eq('company_id', companyId),
  ])
  if (members.error) return fail(members.error.message)
  if (specs.error) {
    if (/kit_specs/.test(specs.error.message)) return fail('Migration 202612231000_family_kits_catalog ainda não foi aplicada neste banco.', 503)
    return fail(specs.error.message)
  }

  const memberRows = (members.data ?? []) as Array<{ id: number; name: string; active: boolean; category_id: number | null; base_price: number }>
  const specRows = (specs.data ?? []) as Array<Record<string, any>>
  const kitIds = specRows.map((s) => s.product_id as number)
  const productIds = [...memberRows.map((m) => m.id), ...kitIds]

  const [variationsRes, kitProducts] = await Promise.all([
    productIds.length
      ? admin.from('product_variations').select(VARIATION_COLUMNS).in('product_id', productIds).order('id').limit(2000)
      : Promise.resolve({ data: [], error: null }),
    kitIds.length
      ? admin.from('products').select('id, name, active').eq('company_id', companyId).in('id', kitIds)
      : Promise.resolve({ data: [], error: null }),
  ])
  if (variationsRes.error) return fail(variationsRes.error.message)
  if (kitProducts.error) return fail(kitProducts.error.message)

  const variations = (variationsRes.data ?? []) as VariationRow[]
  const availability = await getVariationAvailability(companyId, variations.map((v) => v.id), 'online_priority')
  if (!availability.ok) return availability
  const stockOf = (id: number) => availability.data.get(id)?.sellable_quantity ?? 0

  const products = memberRows.map((m) => ({
    productId: m.id, name: m.name, active: m.active, categoryId: m.category_id, basePrice: Number(m.base_price),
    variations: variations.filter((v) => v.product_id === m.id).map((v) => {
      const color = attr(v, 'cor')
      const size = attr(v, 'tamanho')
      return {
        id: v.id, active: v.active, stock: stockOf(v.id),
        colorId: color?.variation_value_id ?? null, color: color?.variation_values?.value ?? null,
        sizeId: size?.variation_value_id ?? null, size: size?.variation_values?.value ?? null,
      }
    }),
  }))

  const kitName = new Map(((kitProducts.data ?? []) as Array<{ id: number; name: string; active: boolean }>).map((p) => [p.id, p]))
  const kits: FamilyKit[] = specRows.map((s) => ({
    productId: s.product_id, name: kitName.get(s.product_id)?.name ?? `#${s.product_id}`, active: kitName.get(s.product_id)?.active ?? false,
    type: s.composition_type, pieces: s.pieces, signature: s.signature, minColors: s.min_colors, maxPerColor: s.max_per_color,
    safetyStock: s.safety_stock, excludedColorIds: s.excluded_color_ids ?? [],
    variations: variations.filter((v) => v.product_id === s.product_id).map((v) => {
      const size = attr(v, 'tamanho')
      const color = attr(v, 'cor')
      return {
        id: v.id, sku: v.sku_variation, active: v.active, available: stockOf(v.id),
        sizeId: size?.variation_value_id ?? null, size: size?.variation_values?.value ?? null,
        colorId: color?.variation_value_id ?? null, color: color?.variation_values?.value ?? null,
      }
    }),
  })).sort((a, b) => a.pieces - b.pieces || a.name.localeCompare(b.name, 'pt-BR'))

  return ok({
    id: group.id,
    name: group.name,
    products,
    colors: familyColors(products),
    sizes: familySizes(products),
    totalStock: products.flatMap((p) => p.variations).reduce((sum, v) => sum + v.stock, 0),
    kits,
    mixDefaults: Object.fromEntries(((defaults.data ?? []) as Array<{ pieces: number; min_colors: number; max_per_color: number }>)
      .map((d) => [String(d.pieces), { minColors: d.min_colors, maxPerColor: d.max_per_color }])),
    ungroupedCount: ungrouped.count ?? 0,
  })
}

function planFor(catalog: FamilyCatalog, request: MatrixRequest) {
  return planKitMatrix({
    familyId: catalog.id,
    familyName: catalog.name,
    products: catalog.products,
    request: { ...request, mixed: request.mixed && { ...request.mixed, rules: { ...catalog.mixDefaults, ...request.mixed.rules } } },
    existing: catalog.kits.map((k) => ({ signature: k.signature, sizeIds: k.variations.map((v) => v.sizeId) })),
  })
}

export async function previewKitMatrix(companyId: number, familyId: number, request: MatrixRequest) {
  const catalog = await loadFamilyCatalog(companyId, familyId)
  if (!catalog.ok) return catalog
  return ok(planFor(catalog.data, request))
}

export interface GenerationResult {
  signature: string
  name: string
  productId: number | null
  created: boolean
  variationsAdded: number
  error: string | null
}

/**
 * Cria os kits selecionados. O plano é RECALCULADO no servidor (o cliente só
 * manda as marcações); cada kit é uma transação própria e repetir é inofensivo.
 */
export async function generateKitMatrix(
  companyId: number, userId: string, familyId: number, request: MatrixRequest, selected: string[],
): Promise<ServiceOutcome<{ results: GenerationResult[] }>> {
  const catalog = await loadFamilyCatalog(companyId, familyId)
  if (!catalog.ok) return catalog
  const plan = planFor(catalog.data, request)
  if (plan.errors.length) return fail(plan.errors.join(' '), 422)
  const wanted = new Set(selected)
  const kits = plan.kits.filter((k) => wanted.has(k.signature) && (k.status === 'new' || k.status === 'add_sizes'))

  const admin = createAdminClient() as any
  // Categoria, marca e dados fiscais vêm do produto físico da família (NF-e do kit).
  const firstId = catalog.data.products.find((p) => p.active)?.productId
  if (!firstId) return fail('A família não tem produto ativo.', 422)
  const { data: template, error: templateError } = await admin.from('products')
    .select('category_id, brand_id, ncm, cest, origem, unidade_med').eq('company_id', companyId).eq('id', firstId).maybeSingle()
  if (templateError || !template) return fail(templateError?.message ?? 'Produto modelo não encontrado.')

  const results: GenerationResult[] = []
  for (const kit of kits) {
    const { data, error } = await admin.rpc('rpc_create_family_kit', rpcArgs(userId, familyId, kit, template))
    results.push({
      signature: kit.signature, name: kit.name,
      productId: data?.product_id ?? null, created: data?.created ?? false, variationsAdded: data?.variations_added ?? 0,
      error: error ? error.message : null,
    })
  }
  return ok({ results })
}

function rpcArgs(userId: string, familyId: number, kit: PlannedKit, template: Record<string, unknown>) {
  return {
    p_user_id: userId,
    p_spec: {
      family_id: familyId, composition_type: kit.type, pieces: kit.pieces, signature: kit.signature,
      excluded_color_ids: kit.excludedColorIds, min_colors: kit.minColors, max_per_color: kit.maxPerColor, safety_stock: kit.safetyStock,
    },
    p_product: { ...template, name: kit.name, sku: kit.sku, base_price: kit.price },
    p_variations: kit.variations.map((v) => ({
      sku_variation: v.sku,
      size_value_id: v.sizeId,
      color_value_id: v.colorValueId,
      components: v.components.map((c) => ({ component_product_variation_id: c.variationId, quantity: c.quantity })),
    })),
  }
}

export async function saveMixDefaults(companyId: number, rules: Record<string, MixRule>): Promise<ServiceOutcome<true>> {
  const rows = Object.entries(rules).map(([pieces, r]) => ({
    company_id: companyId, pieces: Number(pieces), min_colors: r.minColors, max_per_color: r.maxPerColor,
  }))
  if (rows.length === 0) return ok(true)
  const admin = createAdminClient() as any
  const { error } = await admin.from('kit_mix_defaults').upsert(rows, { onConflict: 'company_id,pieces' })
  return error ? fail(error.message, 422) : ok(true)
}

export interface MixSimulation {
  capacity: number
  possible: boolean
  colors: Array<{ color_value_id: number; color: string; available: number }>
  units: Array<Array<{ component_product_variation_id: number; color_value_id: number; quantity: number }>>
}

/** Somente leitura: quais cores sairiam agora, e com que saldo. */
export async function simulateMixKit(companyId: number, variationId: number, kits: number): Promise<ServiceOutcome<MixSimulation>> {
  const admin = createAdminClient() as any
  const { data, error } = await admin.rpc('rpc_simulate_mix_kit', { p_company_id: companyId, p_kit_variation_id: variationId, p_kits: kits })
  return error ? fail(error.message, 422) : ok(data as MixSimulation)
}

export interface MixKitRules {
  familyId: number
  familyName: string
  pieces: number
  minColors: number
  maxPerColor: number
  safetyStock: number
  excludedColorIds: number[]
  colors: Array<{ id: number; name: string }>
}

export async function getMixKitRules(companyId: number, productId: number): Promise<ServiceOutcome<MixKitRules>> {
  const admin = createAdminClient() as any
  const { data: spec, error } = await admin.from('kit_specs').select('*')
    .eq('company_id', companyId).eq('product_id', productId).eq('composition_type', 'mixed').maybeSingle()
  if (error) return fail(error.message)
  if (!spec) return fail('Kit sortido não encontrado.', 404)
  const catalog = await loadFamilyCatalog(companyId, spec.family_id)
  if (!catalog.ok) return catalog
  return ok({
    familyId: catalog.data.id, familyName: catalog.data.name, pieces: spec.pieces,
    minColors: spec.min_colors, maxPerColor: spec.max_per_color, safetyStock: spec.safety_stock,
    excludedColorIds: spec.excluded_color_ids ?? [], colors: catalog.data.colors,
  })
}

export async function updateMixKitRules(
  companyId: number, userId: string, productId: number,
  rules: { minColors: number; maxPerColor: number; safetyStock: number; excludedColorIds: number[] },
): Promise<ServiceOutcome<true>> {
  const admin = createAdminClient() as any
  const { data: spec } = await admin.from('kit_specs').select('family_id, pieces')
    .eq('company_id', companyId).eq('product_id', productId).eq('composition_type', 'mixed').maybeSingle()
  if (!spec) return fail('Kit sortido não encontrado.', 404)
  if (rules.minColors > spec.pieces) return fail('Mínimo de cores maior que o número de peças.', 422)
  const excluded = [...new Set(rules.excludedColorIds)].sort((a, b) => a - b)
  const { error } = await admin.rpc('rpc_update_mix_kit_rules', {
    p_user_id: userId, p_product_id: productId, p_min_colors: rules.minColors, p_max_per_color: rules.maxPerColor,
    p_safety_stock: rules.safetyStock, p_excluded_color_ids: excluded,
    p_signature: `fam:${spec.family_id}|mixed|n${spec.pieces}${excluded.length ? `|x${excluded.join(',')}` : ''}`,
  })
  if (error) {
    return error.code === '23505' ? fail('Já existe um sortido desta família com as mesmas peças e cores.', 409) : fail(error.message, 422)
  }
  return ok(true)
}
