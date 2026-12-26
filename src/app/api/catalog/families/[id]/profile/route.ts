export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { saveProfile } from '@/services/catalog/catalogCommercial.service'
import { parsePositiveId, requireChannelUser } from '../../../../channels/_shared'
import { profileSchema } from '../../../schema'

export async function PUT(request: NextRequest, { params }: { params: { id: string } }) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const familyId = parsePositiveId(params.id)
  const body = profileSchema.safeParse(await request.json().catch(() => null))
  if (!familyId || !body.success) return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 })
  const res = await saveProfile({ companyId: user.company_id, userId: user.id }, { familyId, ...body.data })
  return res.ok ? NextResponse.json({ ok: true, removed_rows: res.data.removedRows }) : NextResponse.json({ error: res.error }, { status: res.status })
}
