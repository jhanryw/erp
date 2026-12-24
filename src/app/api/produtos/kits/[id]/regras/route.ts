export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/supabase/session'
import { auditLog } from '@/lib/audit/log'
import { getMixKitRules, updateMixKitRules } from '@/services/catalog/familyCatalog.service'

const bodySchema = z.object({
  minColors: z.number().int().min(1).max(100),
  maxPerColor: z.number().int().min(1).max(100),
  safetyStock: z.number().int().min(0).max(10000),
  excludedColorIds: z.array(z.number().int().positive()).max(60),
})

/** GET — regras atuais do sortido e as cores da família. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const { user, response } = await requireRole('usuario')
  if (response) return response
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })
  const productId = Number(params.id)
  if (!Number.isInteger(productId) || productId <= 0) return NextResponse.json({ error: 'ID inválido.' }, { status: 400 })
  const result = await getMixKitRules(user.company_id, productId)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.data)
}

/** PUT — regras de um kit sortido. Não muda vendas já feitas nem movimenta estoque. */
export async function PUT(request: Request, { params }: { params: { id: string } }) {
  const { user, response } = await requireRole('gerente')
  if (response) return response
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })
  const productId = Number(params.id)
  if (!Number.isInteger(productId) || productId <= 0) return NextResponse.json({ error: 'ID inválido.' }, { status: 400 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 }) }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Regras inválidas.' }, { status: 422 })
  const result = await updateMixKitRules(user.company_id, user.id, productId, parsed.data)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  auditLog({ userId: user.id, userRole: user.role, action: 'update', resource: 'product', resourceId: productId, detail: `regras do sortido: ${JSON.stringify(parsed.data)}` })
  return NextResponse.json({ ok: true })
}
