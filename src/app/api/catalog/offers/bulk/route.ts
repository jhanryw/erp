export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextRequest, NextResponse } from 'next/server'
import { runBulk } from '@/services/channels/catalogOffers.service'
import { channelErrorResponse, requireChannelUser } from '../../../channels/_shared'
import { bulkSchema } from '../../schema'

export async function POST(request: NextRequest) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const body = bulkSchema.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: body.error.issues[0]?.message ?? 'Dados inválidos.' }, { status: 400 })
  try {
    const results = await runBulk({ companyId: user.company_id, userId: user.id }, body.data.group_ids, body.data.action, { preview: body.data.preview, itemIds: body.data.item_ids })
    return NextResponse.json({ results })
  } catch (err) {
    return channelErrorResponse(err)
  }
}
