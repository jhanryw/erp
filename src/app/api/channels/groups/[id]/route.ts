export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { auditLog } from '@/lib/audit/log'
import { deleteListingGroup, getListingGroup, saveListingGroup } from '@/services/channels/listingGroups.service'
import { zodErrorMessage } from '@/app/api/produtos/kits/schema'
import { channelErrorResponse, parsePositiveId, requireChannelUser } from '../../_shared'
import { saveGroupSchema } from '../schema'
import type { GroupConfig } from '@/lib/channels/grouping'

type Params = { params: { id: string } }
const invalid = () => NextResponse.json({ error: 'Agrupamento inválido.' }, { status: 400 })

/** GET — pré-visualização e situação de cada combinação. */
export async function GET(_request: Request, { params }: Params) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const id = parsePositiveId(params.id)
  if (!id) return invalid()
  try {
    return NextResponse.json(await getListingGroup(user.company_id, id))
  } catch (err) {
    return channelErrorResponse(err)
  }
}

export async function PUT(request: Request, { params }: Params) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const id = parsePositiveId(params.id)
  if (!id) return invalid()
  const parsed = saveGroupSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: zodErrorMessage(parsed.error) }, { status: 422 })
  const b = parsed.data
  try {
    await saveListingGroup(
      { companyId: user.company_id, userId: user.id },
      { familyId: b.family_id, name: b.name, modality: b.modality, pieces: b.pieces, mode: b.mode, config: b.config as GroupConfig },
      id,
    )
    return NextResponse.json({ id })
  } catch (err) {
    return channelErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const id = parsePositiveId(params.id)
  if (!id) return invalid()
  try {
    await deleteListingGroup(user.company_id, id)
    auditLog({ userId: user.id, userRole: user.role, action: 'delete', resource: 'product', resourceId: id, detail: `agrupamento de anúncios #${id} excluído (sem anúncios no canal)` })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return channelErrorResponse(err)
  }
}
