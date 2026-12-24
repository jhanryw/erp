/**
 * Anúncios de todos os canais com família, modalidade e as quantidades
 * (disponível × limite × anunciável × publicado). Somente leitura.
 * `companyId` vem sempre da sessão.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { getVariationAvailability } from '@/services/inventory/availability.service'
import { capListingQuantity } from '@/services/channels/listings.service'
import type { CatalogListing, OfferKind } from '@/lib/kits/listingFilters'
import type { ServiceOutcome } from '../produtos.service'

const fail = (error: string): ServiceOutcome<never> => ({ ok: false, error, status: 500 })
type Row = Record<string, any>

export async function listCatalogListings(companyId: number, familyId?: number): Promise<ServiceOutcome<CatalogListing[]>> {
  const admin = createAdminClient() as any
  const listings = await admin.from('channel_listings')
    .select('*').eq('company_id', companyId).neq('local_status', 'closed').order('id').limit(2000)
  if (listings.error) return fail(listings.error.message)
  const rows = (listings.data ?? []) as Row[]
  if (rows.length === 0) return { ok: true, data: [] }

  const productIds = [...new Set(rows.map((r) => r.product_id as number))]
  const variationIds = [...new Set(rows.map((r) => r.product_variation_id as number))]
  const [products, specs, families, variations, components] = await Promise.all([
    admin.from('products').select('id, name, product_kind, color_group_id').eq('company_id', companyId).in('id', productIds),
    admin.from('kit_specs').select('product_id, family_id, composition_type, pieces').eq('company_id', companyId).in('product_id', productIds),
    admin.from('product_color_groups').select('id, name').eq('company_id', companyId),
    admin.from('product_variations')
      .select('id, product_variation_attributes ( variation_values:variation_value_id ( value ) )').in('id', variationIds),
    admin.from('product_kit_components').select('kit_product_variation_id, quantity').eq('company_id', companyId).in('kit_product_variation_id', variationIds),
  ])
  for (const res of [products, specs, families, variations, components]) if (res.error) return fail(res.error.message)

  const availability = await getVariationAvailability(companyId, variationIds, 'online_priority')
  if (!availability.ok) return availability

  const productById = new Map((products.data as Row[]).map((p) => [p.id, p]))
  const specByProduct = new Map((specs.data as Row[]).map((s) => [s.product_id, s]))
  const familyName = new Map((families.data as Row[]).map((f) => [f.id, f.name as string]))
  const labelById = new Map((variations.data as Row[]).map((v) => [
    v.id, (v.product_variation_attributes ?? []).map((a: Row) => a.variation_values?.value).filter(Boolean).join(' / ') || null,
  ]))

  const out: CatalogListing[] = []
  for (const l of rows) {
    const product = productById.get(l.product_id)
    if (!product) continue
    const spec = specByProduct.get(l.product_id)
    const family: number | null = spec?.family_id ?? product.color_group_id ?? null
    if (familyId != null && family !== familyId) continue
    const isKit = product.product_kind === 'kit'
    const kind: OfferKind = spec?.composition_type ?? (isKit ? 'fixed' : 'unit')
    const pieces: number = spec?.pieces ?? (isKit
      ? (components.data as Row[]).filter((c) => c.kit_product_variation_id === l.product_variation_id).reduce((sum, c) => sum + c.quantity, 0)
      : 1)
    const info = availability.data.get(l.product_variation_id)
    const available = info?.sellable_quantity ?? 0
    const maxQuantity: number | null = l.max_quantity ?? null
    out.push({
      id: l.id, provider: l.provider, externalListingId: l.external_listing_id, status: l.local_status,
      productId: l.product_id, productName: product.name, variationLabel: labelById.get(l.product_variation_id) ?? null,
      familyId: family, familyName: family == null ? null : familyName.get(family) ?? null, kind, pieces,
      available, maxQuantity, advertisable: info?.manual_enabled ? capListingQuantity(available, maxQuantity) : 0,
      published: l.synced_quantity ?? null,
    })
  }
  return { ok: true, data: out }
}
