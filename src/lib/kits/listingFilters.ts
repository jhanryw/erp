/** Filtros da lista de anúncios — puros e independentes de canal. */

export type OfferKind = 'unit' | 'single_color' | 'fixed' | 'mixed'

export const OFFER_KIND_LABEL: Record<OfferKind, string> = {
  unit: 'Unitário', single_color: 'Kit de cor única', fixed: 'Kit fixo', mixed: 'Kit sortido',
}

export interface CatalogListing {
  id: number
  provider: string
  externalListingId: string | null
  status: string
  productId: number
  productName: string
  variationLabel: string | null
  familyId: number | null
  familyName: string | null
  kind: OfferKind
  pieces: number
  /** Disponibilidade virtual derivada do estoque central, agora. */
  available: number
  /** Teto configurado na oferta (null = sem teto). */
  maxQuantity: number | null
  /** O que seria enviado agora: disponível, limitado pelo teto; 0 se desativado. */
  advertisable: number
  /** Última quantidade confirmada no canal. */
  published: number | null
}

export interface ListingFilter {
  familyId?: number | 'none' | null
  productId?: number | null
  kind?: OfferKind | null
  pieces?: number | null
}

export function filterListings(rows: CatalogListing[], f: ListingFilter): CatalogListing[] {
  return rows.filter((r) =>
    (f.familyId == null || (f.familyId === 'none' ? r.familyId == null : r.familyId === f.familyId))
    && (f.productId == null || r.productId === f.productId)
    && (f.kind == null || r.kind === f.kind)
    && (f.pieces == null || r.pieces === f.pieces))
}
