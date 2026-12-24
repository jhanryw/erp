export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { auditLog } from '@/lib/audit/log'
import { listFamilyListingGroups, saveListingGroup } from '@/services/channels/listingGroups.service'
import { zodErrorMessage } from '@/app/api/produtos/kits/schema'
import { channelErrorResponse, parsePositiveId, requireChannelUser } from '../_shared'
import { saveGroupSchema } from './schema'
import type { GroupConfig } from '@/lib/channels/grouping'

/** GET ?family_id= — agrupamentos da família. */
export async function GET(request: NextRequest) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const familyId = parsePositiveId(request.nextUrl.searchParams.get('family_id'))
  if (!familyId) return NextResponse.json({ error: 'family_id obrigatório.' }, { status: 400 })
  try {
    return NextResponse.json({ groups: await listFamilyListingGroups(user.company_id, familyId) })
  } catch (err) {
    return channelErrorResponse(err)
  }
}

/** POST — cria um agrupamento (rascunho). Não publica nada. */
export async function POST(request: Request) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const parsed = saveGroupSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: zodErrorMessage(parsed.error) }, { status: 422 })
  const b = parsed.data
  try {
    const id = await saveListingGroup(
      { companyId: user.company_id, userId: user.id },
      { familyId: b.family_id, name: b.name, modality: b.modality, pieces: b.pieces, mode: b.mode, config: b.config as GroupConfig },
      null,
    )
    auditLog({ userId: user.id, userRole: user.role, action: 'create', resource: 'product', resourceId: b.family_id, detail: `agrupamento de anúncios #${id} criado` })
    return NextResponse.json({ id }, { status: 201 })
  } catch (err) {
    return channelErrorResponse(err)
  }
}
