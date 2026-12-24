export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { editCommercialKit } from '@/services/catalog/catalogCommercial.service'
import { parsePositiveId, requireChannelUser } from '../../../../../channels/_shared'
import { kitEditSchema } from '../../../../schema'

export async function POST(request: NextRequest, { params }: { params: { id: string; pieces: string } }) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const familyId = parsePositiveId(params.id)
  const pieces = parsePositiveId(params.pieces)
  const body = kitEditSchema.safeParse(await request.json().catch(() => null))
  if (!familyId || !pieces || !body.success) return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 })
  const res = await editCommercialKit(user.company_id, familyId, pieces, body.data)
  return res.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: res.error }, { status: res.status })
}
