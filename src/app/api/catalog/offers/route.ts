export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextResponse } from 'next/server'
import { listOffers } from '@/services/channels/catalogOffers.service'
import { listCatalogListings } from '@/services/catalog/catalogListings.service'
import { getMercadoLivreConnection } from '@/services/integrations/mercadolivre.service'
import { channelErrorResponse, requireChannelUser } from '../../channels/_shared'

/** Ofertas comerciais + anúncios avulsos (publicados fora de uma oferta). Somente leitura. */
export async function GET() {
  const { user, response } = await requireChannelUser()
  if (response) return response
  try {
    const [offers, listings, connection] = await Promise.all([
      listOffers(user.company_id),
      listCatalogListings(user.company_id),
      getMercadoLivreConnection(user.company_id),
    ])
    // Tentativas sem anúncio no canal já aparecem dentro da própria oferta: não são "avulsos".
    const inOffer = new Set(offers.flatMap((o) => o.items.flatMap((i) => [i.listingId, i.draftListingId])))
    return NextResponse.json({
      offers,
      loose: listings.ok ? listings.data.filter((l) => !inOffer.has(l.id)) : [],
      account: connection.nickname ?? null,
    })
  } catch (err) {
    return channelErrorResponse(err)
  }
}
