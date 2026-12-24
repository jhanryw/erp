export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { verifyListingGroup } from '@/services/channels/listingGroups.service'
import { channelErrorResponse, parsePositiveId, requireChannelUser } from '../../../_shared'

/** POST — relê no canal o id de família dos anúncios (somente leitura no canal). */
export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const id = parsePositiveId(params.id)
  if (!id) return NextResponse.json({ error: 'Agrupamento inválido.' }, { status: 400 })
  try {
    return NextResponse.json(await verifyListingGroup(user.company_id, id))
  } catch (err) {
    return channelErrorResponse(err)
  }
}
