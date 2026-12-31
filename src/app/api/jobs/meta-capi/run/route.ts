/** Job (pg_cron) da Meta CAPI — autenticado por `Authorization: Bearer <CRON_SECRET>`. */

import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { runMetaCapiCycle } from '@/services/integrations/meta-capi/run'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get('Authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const { results, errors } = await runMetaCapiCycle(`cron-${randomUUID()}`)
    // Só contadores: nunca payload, token ou dado pessoal.
    console.log('[jobs/meta-capi/run]', { results: results.map(({ authError, ...r }) => ({ ...r, authError: !!authError })), errors })
    return NextResponse.json({ ok: errors.length === 0, results, errors }, { status: errors.length ? 500 : 200 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'erro desconhecido'
    console.error('[jobs/meta-capi/run] falhou', message)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
