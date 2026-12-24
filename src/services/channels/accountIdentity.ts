/**
 * Identidade externa dos anúncios. A linha de company_integrations é
 * reaproveitada quando a empresa troca de conta, então integration_id não
 * basta: cada anúncio publicado guarda o Seller ID de quem o publicou em
 * external_ids.seller_id (sem migration).
 */

export const SELLER_ID_KEY = 'seller_id'

interface ListingIdentity {
  integration_id?: number | null
  external_listing_id?: string | null
  external_ids?: Record<string, unknown> | null
}

export function listingSellerId(row: ListingIdentity): string | null {
  const v = row.external_ids?.[SELLER_ID_KEY]
  return v == null || v === '' ? null : String(v)
}

/** Anúncio de outra integração ou publicado por outra conta: nunca ler nem escrever com a atual. */
export function isForeignListing(row: ListingIdentity, ctx: { integrationId: number; sellerId: string }): boolean {
  if (row.integration_id != null && row.integration_id !== ctx.integrationId) return true
  const owner = listingSellerId(row)
  return Boolean(row.external_listing_id && owner && owner !== String(ctx.sellerId))
}
