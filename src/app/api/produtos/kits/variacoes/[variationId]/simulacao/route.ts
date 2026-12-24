export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/supabase/session'
import { simulateMixKit } from '@/services/catalog/familyCatalog.service'

/** GET — simulação (somente leitura) das cores que um sortido usaria agora. */
export async function GET(request: Request, { params }: { params: { variationId: string } }) {
  const { user, response } = await requireRole('usuario')
  if (response) return response
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })
  const variationId = Number(params.variationId)
  const kits = Number(new URL(request.url).searchParams.get('kits') ?? 1)
  if (!Number.isInteger(variationId) || variationId <= 0 || !Number.isInteger(kits) || kits < 1 || kits > 50) {
    return NextResponse.json({ error: 'Parâmetros inválidos.' }, { status: 400 })
  }
  const result = await simulateMixKit(user.company_id, variationId, kits)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
}
