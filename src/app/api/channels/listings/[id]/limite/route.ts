export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { auditLog } from '@/lib/audit/log'
import { setListingMaxQuantity, toListingView } from '@/services/channels/listings.service'
import { channelErrorResponse, parsePositiveId, requireChannelUser } from '../../../_shared'

const bodySchema = z.object({ maxQuantity: z.number().int().min(0).max(1_000_000).nullable() })

/**
 * POST /api/channels/listings/{id}/limite — teto da quantidade anunciada DESTA
 * oferta. Não reserva nem movimenta estoque.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { user, response } = await requireChannelUser()
  if (response) return response
  const listingId = parsePositiveId(params.id)
  if (!listingId) return NextResponse.json({ error: 'ID inválido' }, { status: 400 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'JSON inválido' }, { status: 400 }) }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Limite inválido.' }, { status: 422 })
  try {
    const row = await setListingMaxQuantity(user.company_id, listingId, parsed.data.maxQuantity)
    auditLog({ userId: user.id, userRole: user.role, action: 'update', resource: 'product', resourceId: row.product_id, detail: `oferta ${listingId}: teto anunciado ${parsed.data.maxQuantity ?? 'sem limite'}` })
    return NextResponse.json({ listing: toListingView(row) })
  } catch (err) {
    return channelErrorResponse(err)
  }
}
