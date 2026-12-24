export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getListingGroupOptions } from '@/services/channels/listingGroups.service'
import { getMercadoLivreConnection } from '@/services/integrations/mercadolivre.service'
import { channelErrorResponse, parsePositiveId, requireChannelUser } from '../../_shared'

/** GET ?family_id= — opções vendáveis da família, fotos e conta conectada. */
export async function GET(request: NextRequest) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const familyId = parsePositiveId(request.nextUrl.searchParams.get('family_id'))
  if (!familyId) return NextResponse.json({ error: 'family_id obrigatório.' }, { status: 400 })
  try {
    const [options, connection] = await Promise.all([
      getListingGroupOptions(user.company_id, familyId),
      getMercadoLivreConnection(user.company_id),
    ])
    return NextResponse.json({
      ...options,
      connection: { state: connection.state, nickname: connection.nickname, is_test_user: connection.is_test_user },
    })
  } catch (err) {
    return channelErrorResponse(err)
  }
}
