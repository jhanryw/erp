/**
 * Configuração e ações da Meta CAPI. Somente admin da empresa.
 * GET: status + painel (?page, ?status) · PUT: salvar configuração
 * POST: ações { action: preview | enqueue_history | retry | test_connection | test_event }
 */

export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { requireRole } from '@/lib/supabase/session'
import { auditLog } from '@/lib/audit/log'
import { getDataset } from '@/lib/meta-capi/client'
import { EMPTY_VIEW, loadMetaConfig, saveMetaConfig, setMetaError } from '@/services/integrations/meta-capi/config'
import { getMetaDashboard } from '@/services/integrations/meta-capi/dashboard'
import {
  enqueueHistory, graphSender, previewHistory, processQueue, retryFailed, sendTestEvent,
} from '@/services/integrations/meta-capi/engine'
import { supabaseMetaCapiStore as store } from '@/services/integrations/meta-capi/store'

const STATUSES = ['pending', 'processing', 'sent', 'failed', 'skipped', 'too_old'] as const

const configSchema = z.object({
  datasetId: z.string().trim().regex(/^\d{5,30}$/, 'Dataset ID deve ser numérico.').optional(),
  token: z.string().trim().min(20, 'Token inválido.').max(1000).optional(),
  automationEnabled: z.boolean().optional(),
}).strict()

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview') }),
  z.object({ action: z.literal('enqueue_history') }),
  z.object({ action: z.literal('retry') }),
  z.object({ action: z.literal('test_connection') }),
  z.object({ action: z.literal('test_event'), testEventCode: z.string().trim().regex(/^TEST\w{1,30}$/, 'Código de teste começa com TEST.') }),
])

async function admin() {
  const { user, response } = await requireRole('admin')
  if (response) return { response }
  if (!user.company_id) return { response: NextResponse.json({ error: 'Usuário sem empresa vinculada.' }, { status: 403 }) }
  return { user, companyId: user.company_id as number }
}

function fail(err: unknown) {
  console.error('[integrations/meta-capi]', err instanceof Error ? err.message : err)
  return NextResponse.json({ error: err instanceof Error ? err.message : 'Erro inesperado.' }, { status: 500 })
}

export async function GET(request: Request) {
  const session = await admin()
  if (session.response) return session.response
  const params = new URL(request.url).searchParams
  const page = Math.max(1, Number(params.get('page')) || 1)
  const status = STATUSES.find((s) => s === params.get('status'))
  try {
    const loaded = await loadMetaConfig(session.companyId)
    const dashboard = await getMetaDashboard(session.companyId, page, status)
    return NextResponse.json({ config: loaded?.view ?? EMPTY_VIEW, dashboard })
  } catch (err) {
    return fail(err)
  }
}

export async function PUT(request: Request) {
  const session = await admin()
  if (session.response) return session.response
  const parsed = configSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.errors[0]?.message ?? 'Dados inválidos.' }, { status: 422 })
  try {
    const saved = await saveMetaConfig(session.companyId, session.user.id, parsed.data)
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
    auditLog({
      userId: session.user.id, userRole: session.user.role, action: 'update', resource: 'meta_capi',
      after: {
        datasetId: parsed.data.datasetId, automationEnabled: parsed.data.automationEnabled,
        tokenChanged: !!parsed.data.token,
      },
      detail: 'Configuração Meta Ads',
    })
    return NextResponse.json({ config: (await loadMetaConfig(session.companyId))?.view ?? EMPTY_VIEW })
  } catch (err) {
    return fail(err)
  }
}

export async function POST(request: Request) {
  const session = await admin()
  if (session.response) return session.response
  const parsed = actionSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.errors[0]?.message ?? 'Ação inválida.' }, { status: 422 })
  const body = parsed.data
  const { companyId } = session

  const audit = (detail: string, after?: Record<string, unknown>) => auditLog({
    userId: session.user.id, userRole: session.user.role, action: 'update', resource: 'meta_capi', after, detail,
  })

  try {
    if (body.action === 'preview') {
      const loaded = await loadMetaConfig(companyId)
      return NextResponse.json({ preview: await previewHistory(store, companyId), datasetId: loaded?.view.datasetId ?? null })
    }

    const loaded = await loadMetaConfig(companyId)
    if (!loaded?.config) return NextResponse.json({ error: 'Configure o Dataset ID e o token primeiro.' }, { status: 422 })
    const { config, integrationId } = loaded

    switch (body.action) {
      case 'test_connection': {
        const result = await getDataset(config.datasetId, config.token)
        await setMetaError(companyId, integrationId, result.ok ? null : result.message)
        return result.ok
          ? NextResponse.json({ message: `Conexão válida: ${result.data.name ?? result.data.id}.` })
          : NextResponse.json({ error: `A Meta recusou a leitura do dataset: ${result.message}` }, { status: 502 })
      }
      case 'test_event': {
        const result = await sendTestEvent(store, config, graphSender(config), body.testEventCode)
        audit('Evento de teste Meta', { ok: result.ok })
        return NextResponse.json(result.ok ? { message: result.message } : { error: result.message }, { status: result.ok ? 200 : 502 })
      }
      case 'enqueue_history':
      case 'retry': {
        const count = body.action === 'retry'
          ? await retryFailed(store, companyId)
          : (await enqueueHistory(store, companyId)).enqueued
        audit(body.action === 'retry' ? 'Reprocessamento Meta' : 'Envio histórico Meta', { count })
        // Começa a enviar sem segurar a resposta; o job conclui o que faltar.
        processQueue(store, config, graphSender(config), `manual-${randomUUID()}`)
          .then((c) => (c.authError ? setMetaError(companyId, integrationId, c.authError) : undefined))
          .catch((err) => console.error('[integrations/meta-capi] envio', err instanceof Error ? err.message : err))
        return NextResponse.json({ count })
      }
    }
  } catch (err) {
    return fail(err)
  }
}
