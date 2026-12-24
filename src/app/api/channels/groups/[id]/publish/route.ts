export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextResponse } from 'next/server'
import { auditLog } from '@/lib/audit/log'
import { publishListingGroup } from '@/services/channels/listingGroups.service'
import { zodErrorMessage } from '@/app/api/produtos/kits/schema'
import { channelErrorResponse, parsePositiveId, requireChannelUser } from '../../../_shared'
import { publishGroupSchema } from '../../schema'

/** POST — publica um lote de combinações (a tela envia em lotes pequenos). */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const id = parsePositiveId(params.id)
  if (!id) return NextResponse.json({ error: 'Agrupamento inválido.' }, { status: 400 })
  const parsed = publishGroupSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: zodErrorMessage(parsed.error) }, { status: 422 })
  try {
    const out = await publishListingGroup({ companyId: user.company_id, userId: user.id }, id, { itemIds: parsed.data.item_ids })
    const published = out.results.filter((r) => r.status === 'published' || r.status === 'reconciled').length
    auditLog({ userId: user.id, userRole: user.role, action: 'create', resource: 'product', resourceId: id, detail: `agrupamento #${id}: ${published}/${out.results.length} combinação(ões) publicada(s)` })
    return NextResponse.json(out)
  } catch (err) {
    return channelErrorResponse(err)
  }
}
