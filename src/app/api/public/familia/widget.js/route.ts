export const dynamic = 'force-static'

import { OUTRAS_CORES_WIDGET_SOURCE } from '@/lib/nuvemshop/outrasCoresWidget'

/** GET /api/public/familia/widget.js — script do widget "Outras cores disponíveis" (estático, público). */
export async function GET() {
  return new Response(OUTRAS_CORES_WIDGET_SOURCE, {
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Access-Control-Allow-Origin': '*',
    },
  })
}
