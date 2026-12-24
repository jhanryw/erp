export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { EMPTY_WIDGET_PAYLOAD, getFamilyWidgetPayload } from '@/services/nuvemshop/familyWidget.service'

/**
 * GET /api/public/familia?np=<id do produto na Nuvemshop>&store=<id da loja>
 *
 * Público e SOMENTE LEITURA (o navegador do cliente da loja chama). Devolve as "outras cores" do
 * produto: cor, nome, URL, miniatura — nada do ERP (sem ids, SKU, preço, custo ou estoque).
 * `store` é opcional (cai na loja configurada). Qualquer caso sem resultado devolve `{ items: [] }`
 * com 200, para não permitir sondagem de ids.
 *
 * CORS: lista em `FAMILY_WIDGET_ALLOWED_ORIGINS` (separada por vírgula). Se não definida, `*`
 * (dados já públicos, sem credenciais).
 */
function corsHeaders(request: Request): Record<string, string> {
  const allowed = (process.env.FAMILY_WIDGET_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const origin = request.headers.get('origin') ?? ''
  const headers: Record<string, string> = { 'Access-Control-Allow-Methods': 'GET, OPTIONS', Vary: 'Origin' }
  if (allowed.length === 0) headers['Access-Control-Allow-Origin'] = '*'
  else if (allowed.includes(origin)) headers['Access-Control-Allow-Origin'] = origin
  return headers
}

export async function OPTIONS(request: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) })
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  const np = (url.searchParams.get('np') ?? '').trim()
  // `store` só vale se for numérico; qualquer outra coisa (ex.: o tema não preencheu o atributo) cai na loja configurada.
  const storeParam = (url.searchParams.get('store') ?? '').trim()
  const store = /^\d+$/.test(storeParam) ? storeParam : (process.env.NUVEMSHOP_STORE_ID ?? '').trim()
  const headers = { ...corsHeaders(request), 'Cache-Control': 'public, max-age=300' }

  try {
    const payload = await getFamilyWidgetPayload({ storeId: store, remoteProductId: np })
    return NextResponse.json(payload, { headers })
  } catch (err) {
    console.error('[public/familia] falha', err instanceof Error ? err.message : 'erro')
    // Nunca quebrar a página da loja: sem cache, sem itens.
    return NextResponse.json(EMPTY_WIDGET_PAYLOAD, { headers: { ...corsHeaders(request), 'Cache-Control': 'no-store' } })
  }
}
