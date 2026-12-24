export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextRequest, NextResponse } from 'next/server'
import { createFamilyOffers, planFamilyOffers } from '@/services/channels/catalogOffers.service'
import { channelErrorResponse, parsePositiveId, requireChannelUser } from '../../../../channels/_shared'
import { offersSchema } from '../../../schema'

/** step=plan → matriz (não grava). step=create → rascunhos. Nada é publicado. */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const familyId = parsePositiveId(params.id)
  const body = offersSchema.safeParse(await request.json().catch(() => null))
  if (!familyId || !body.success) return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 })
  try {
    if (body.data.step === 'plan') return NextResponse.json({ offers: await planFamilyOffers(user.company_id, familyId, body.data.selection) })
    const results = await createFamilyOffers({ companyId: user.company_id, userId: user.id }, familyId, body.data.selection, body.data.keys)
    return NextResponse.json({ results })
  } catch (err) {
    return channelErrorResponse(err)
  }
}
