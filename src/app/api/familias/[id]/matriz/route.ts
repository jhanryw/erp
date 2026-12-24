export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/supabase/session'
import { auditLog } from '@/lib/audit/log'
import { generateKitMatrix, previewKitMatrix, saveMixDefaults } from '@/services/catalog/familyCatalog.service'

const id = z.number().int().positive()
const quantities = z.array(z.number().int().min(2).max(100)).max(20)
const rule = z.object({ minColors: z.number().int().min(1), maxPerColor: z.number().int().min(1) })

const bodySchema = z.object({
  action: z.enum(['preview', 'generate']),
  selected: z.array(z.string().max(300)).max(300).default([]),
  saveDefaults: z.boolean().default(false),
  request: z.object({
    sizeIds: z.array(id).max(30),
    singleColor: z.object({ colorIds: z.array(id).max(60), quantities }).optional(),
    fixed: z.array(z.object({
      label: z.string().trim().min(1).max(60),
      recipe: z.array(z.object({ colorId: id, quantity: z.number().int().min(0).max(100) })).max(60),
    })).max(20).optional(),
    mixed: z.object({
      quantities,
      excludedColorIds: z.array(id).max(60).optional(),
      rules: z.record(rule).optional(),
      safetyStock: z.number().int().min(0).max(10000).optional(),
    }).optional(),
    prices: z.record(z.number().positive().max(1_000_000)),
  }),
})

/** POST /api/familias/{id}/matriz — pré-visualiza ou cria os kits marcados. Não movimenta estoque. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { user, response } = await requireRole('gerente')
  if (response) return response
  if (!user.company_id) return NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 })
  const familyId = Number(params.id)
  if (!Number.isInteger(familyId) || familyId <= 0) return NextResponse.json({ error: 'ID inválido.' }, { status: 400 })

  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 }) }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Dados inválidos: confira quantidades e preços.' }, { status: 422 })
  const { action, request: matrix, selected, saveDefaults } = parsed.data

  if (action === 'preview') {
    const plan = await previewKitMatrix(user.company_id, familyId, matrix)
    if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: plan.status })
    return NextResponse.json(plan.data)
  }

  if (saveDefaults && matrix.mixed?.rules) {
    const saved = await saveMixDefaults(user.company_id, matrix.mixed.rules)
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
  }
  const result = await generateKitMatrix(user.company_id, user.id, familyId, matrix, selected)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  for (const r of result.data.results) {
    if (r.productId && !r.error) {
      auditLog({ userId: user.id, userRole: user.role, action: 'create', resource: 'product', resourceId: r.productId, detail: `kit de família ${familyId}: ${r.name}` })
    }
  }
  return NextResponse.json(result.data)
}
