'use client'

import { Fragment, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { AttributeInput } from '@/components/channels/channel-listings-panel'
import { apiJson, errorMessage } from '@/lib/api/json'
import type { ChannelAttributeValue } from '@/lib/channels/types'
import type { MercadoLivrePublishForm } from '@/services/channels/mercadolivreChannel'
import { formatCurrency } from '@/lib/utils/currency'
import { OFFER_KIND_LABEL, type CatalogListing } from '@/lib/kits/listingFilters'
import type { BulkAction, BulkResult, OfferRow } from '@/services/channels/catalogOffers.service'

const MODALITY: Record<string, string> = { ...OFFER_KIND_LABEL, combined: 'Combinada' }
const STATUS: Record<string, (o: OfferRow) => boolean> = {
  'Rascunho': (o) => o.counts.draft > 0,
  'Ativo': (o) => o.counts.active > 0,
  'Pausado': (o) => o.counts.paused > 0,
  'Sem estoque': (o) => o.counts.outOfStock > 0,
  'Com falha na última tentativa': (o) => o.counts.errors > 0,
  'Divergência de sincronização': (o) => o.counts.outdated > 0 || o.grouping === 'divergent',
}
const ACTIONS = {
  publish: 'Publicar', pause: 'Pausar', activate: 'Reativar', sync: 'Sincronizar estoque', retry: 'Reprocessar falhas', close: 'Encerrar (definitivo)',
  price_set: 'Preço: definir valor', price_add: 'Preço: somar/subtrair R$', price_percent: 'Preço: variar %', price_reset: 'Preço: voltar ao do ERP',
  title: 'Título', description: 'Descrição', pictures: 'Fotos: aplicar galeria atual', attributes: 'Atributo da categoria', apply_defaults: 'Aplicar padrões da família (itens não publicados)',
  dup_classic: 'Criar cópia Clássico', dup_premium: 'Criar cópia Premium', shopee: 'Rascunho para Shopee', delete: 'Excluir rascunhos',
} as const

function toAction(kind: keyof typeof ACTIONS, value: string, attribute: ChannelAttributeValue | null, color: string): BulkAction | string {
  if (kind === 'attributes') return attribute && (attribute.value_id || attribute.value_name) ? { type: 'attributes', attributes: [attribute], color: color || null } : 'Escolha o atributo e o valor.'
  const n = Number(value.replace(',', '.'))
  if (kind.startsWith('price_') && kind !== 'price_reset' && (!value.trim() || !Number.isFinite(n))) return 'Informe o valor.'
  if ((kind === 'title' || kind === 'description') && !value.trim()) return 'Informe o texto.'
  switch (kind) {
    case 'price_set': return { type: 'price', operation: { type: 'set', value: n } }
    case 'price_add': return { type: 'price', operation: { type: 'add', value: n } }
    case 'price_percent': return { type: 'price', operation: { type: 'percent', value: n } }
    case 'price_reset': return { type: 'price', operation: { type: 'reset' } }
    case 'title': return { type: 'title', value }
    case 'description': return { type: 'description', value }
    case 'dup_classic': return { type: 'duplicate_type', listingType: 'gold_special' }
    case 'dup_premium': return { type: 'duplicate_type', listingType: 'gold_pro' }
    case 'shopee': return { type: 'replicate', provider: 'shopee' }
    default: return { type: kind }
  }
}

const ITEM_ACTION = { publish: 'publicar', pause: 'pausar', activate: 'reativar', sync: 'sincronizar', close: 'encerrar' } as const

export function OffersCenter() {
  const [data, setData] = useState<{ offers: OfferRow[]; loose: CatalogListing[]; account: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState({ q: '', provider: '', family: '', pieces: '', modality: '', type: '', status: '' })
  const [selected, setSelected] = useState<number[]>([])
  const [open, setOpen] = useState<number[]>([])
  const [kind, setKind] = useState<keyof typeof ACTIONS>('publish')
  const [value, setValue] = useState('')
  const [preview, setPreview] = useState<{ label: string; action: BulkAction; ids: number[]; itemIds?: number[]; results: BulkResult[] } | null>(null)
  const [form, setForm] = useState<MercadoLivrePublishForm | null>(null)
  const [attribute, setAttribute] = useState<ChannelAttributeValue | null>(null)
  const [color, setColor] = useState('')
  const [results, setResults] = useState<BulkResult[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(() => apiJson<NonNullable<typeof data>>('/api/catalog/offers').then((d) => { setData(d); setError(null) }).catch((e) => setError(errorMessage(e))), [])
  useEffect(() => { load() }, [load])

  const categoryId = data?.offers.find((o) => selected.includes(o.id) && o.categoryId)?.categoryId
  useEffect(() => {
    setAttribute(null); setForm(null)
    if (kind === 'attributes' && categoryId) apiJson<MercadoLivrePublishForm>(`/api/integrations/mercadolivre/categories/${categoryId}`).then(setForm).catch((e) => toast.error(errorMessage(e)))
  }, [kind, categoryId])

  if (error) return <Card className="p-5 text-sm text-error">{error}</Card>
  if (!data) return <p className="text-sm text-text-muted">Carregando…</p>

  const rows = data.offers.filter((o) =>
    (!filter.q || `${o.name} ${o.title} ${o.items.map((i) => `${i.sku} ${i.externalListingId ?? ''}`).join(' ')}`.toLowerCase().includes(filter.q.toLowerCase()))
    && (!filter.provider || o.provider === filter.provider) && (!filter.family || String(o.familyId) === filter.family)
    && (!filter.pieces || String(o.pieces) === filter.pieces) && (!filter.modality || o.modality === filter.modality)
    && (!filter.type || o.listingType === filter.type) && (!filter.status || STATUS[filter.status](o)))
  const uniq = (list: Array<[string, string]>) => [...new Map(list)]
  const select = (label: string, key: keyof typeof filter, options: Array<[string, string]>) => (
    <select className="input-base h-9 !w-auto text-sm" aria-label={label} value={filter[key]} onChange={(e) => { setFilter({ ...filter, [key]: e.target.value }); setSelected([]); setPreview(null) }}>
      <option value="">{label}: todos</option>
      {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select>
  )

  async function call(action: BulkAction, ids: number[], isPreview: boolean, itemIds?: number[]) {
    return (await apiJson<{ results: BulkResult[] }>('/api/catalog/offers/bulk', { method: 'POST', body: JSON.stringify({ group_ids: ids, action, item_ids: itemIds, preview: isPreview, confirm: !isPreview }) })).results
  }
  async function startPreview(label: string, action: BulkAction, ids: number[], itemIds?: number[]) {
    setBusy('Calculando…'); setResults(null)
    try { setPreview({ label, action, ids, itemIds, results: await call(action, ids, true, itemIds) }) } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null) }
  }
  function doPreview() {
    const action = toAction(kind, value, attribute, color)
    if (typeof action === 'string') return toast.error(action)
    return startPreview(ACTIONS[kind], action, selected)
  }
  async function confirm() {
    if (!preview) return
    const out: BulkResult[] = []
    try {
      // Uma oferta por requisição: publicar várias pode passar do tempo limite.
      for (const [i, id] of preview.ids.entries()) {
        setBusy(`Executando ${i + 1} de ${preview.ids.length}…`)
        out.push(...await call(preview.action, [id], false, preview.itemIds))
      }
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(null); setResults(out); setPreview(null); await load() }
  }

  const defaultsSummary = (r: BulkResult[], isPreview: boolean) => {
    if (!r.some((x) => x.defaults)) return null
    const updated = r.filter((x) => x.defaults?.status === 'updated').length
    const ignored = r.filter((x) => x.defaults?.status === 'ignored').length
    const failed = r.filter((x) => !x.defaults).length
    const missing = r.filter((x) => x.defaults?.missing)
    const optional = r.filter((x) => x.defaults?.optional)
    return (
      <div className="space-y-1 text-xs">
        <p className="font-medium">{updated} oferta(s) {isPreview ? 'serão atualizadas' : 'atualizada(s)'} · {ignored} ignorada(s){failed ? ` · ${failed} com falha` : ''}</p>
        {missing.length > 0 && (
          <div className="text-warning">
            <p>{missing.length} com pendência de tabela de medidas que impede publicar:</p>
            <ul>{missing.map((x) => <li key={x.groupId}>{x.name}: {x.defaults!.missing}</li>)}</ul>
          </div>
        )}
        {optional.length > 0 && (
          <div className="text-text-muted">
            <p>{optional.length} com tabela opcional não preenchida (informativo, não impede publicar):</p>
            <ul>{optional.map((x) => <li key={x.groupId}>{x.name}: {x.defaults!.optional}</li>)}</ul>
          </div>
        )}
      </div>
    )
  }

  const list = (r: BulkResult[]) => (
    <ul className="max-h-64 overflow-y-auto text-xs">
      {r.map((x, i) => (
        <li key={i} className={x.ok ? 'text-text-secondary' : 'text-error'}>
          {x.name} · {x.target}: {x.message}{x.after != null ? ` (${x.before != null ? formatCurrency(x.before) : '—'} → ${formatCurrency(x.after)})` : ''}
        </li>
      ))}
    </ul>
  )

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap gap-2 p-3">
        <input className="input-base h-9 !w-64 text-sm" placeholder="Buscar nome, SKU ou ID externo" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
        {select('Canal', 'provider', uniq(data.offers.map((o) => [o.provider, o.provider])))}
        {data.account && <span className="self-center text-xs text-text-muted">Conta Mercado Livre: {data.account}</span>}
        {select('Família', 'family', uniq(data.offers.map((o) => [String(o.familyId), o.familyName])))}
        {select('Peças', 'pieces', uniq(data.offers.map((o) => [String(o.pieces), o.pieces === 1 ? 'Unidade' : `Kit ${o.pieces}`])))}
        {select('Composição', 'modality', uniq(data.offers.map((o) => [o.modality, MODALITY[o.modality]])))}
        {select('Tipo', 'type', uniq(data.offers.map((o) => [o.listingType, o.listingTypeLabel])))}
        {select('Situação', 'status', Object.keys(STATUS).map((s) => [s, s]))}
      </Card>

      <Card className="space-y-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{selected.length} selecionada(s)</span>
          <select className="input-base h-9 !w-auto text-sm" aria-label="Operação" value={kind} onChange={(e) => { setKind(e.target.value as keyof typeof ACTIONS); setPreview(null) }}>
            {Object.entries(ACTIONS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
          {(['price_set', 'price_add', 'price_percent', 'title', 'description'] as string[]).includes(kind) && (
            <input className="input-base h-9 !w-64 text-sm" aria-label="Valor" placeholder={kind === 'title' ? '{kit} {familia} {cor}' : kind === 'description' ? 'Texto da descrição' : 'Ex.: 59,90 ou -5'} value={value} onChange={(e) => { setValue(e.target.value); setPreview(null) }} />
          )}
          <Button size="sm" variant="secondary" disabled={!selected.length || Boolean(busy)} onClick={doPreview}>Pré-visualizar</Button>
          {busy && <span className="text-xs text-text-muted">{busy}</span>}
        </div>
        {kind === 'attributes' && (
          <div className="flex flex-wrap items-end gap-2">
            <select className="input-base h-9 !w-auto text-sm" aria-label="Atributo" value={attribute?.id ?? ''} onChange={(e) => { setAttribute(e.target.value ? { id: e.target.value } : null); setPreview(null) }}>
              <option value="">{categoryId ? 'Escolha o atributo…' : 'Selecione ofertas com categoria'}</option>
              {[...(form?.common_attributes ?? []), ...(form?.variation_attributes ?? [])].filter((d) => !['SELLER_SKU', 'COLOR', 'SIZE', 'GTIN', 'PANTIES_NUMBER_BY_PACK', 'UNITS_PER_PACK'].includes(d.id))
                .map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            {attribute && [...(form?.common_attributes ?? []), ...(form?.variation_attributes ?? [])].filter((d) => d.id === attribute.id).slice(0, 1)
              .map((d) => <AttributeInput key={d.id} def={d} value={attribute} onChange={(v) => { setAttribute(v); setPreview(null) }} />)}
            {attribute && (
              <select className="input-base h-9 !w-auto text-sm" aria-label="Cor ou composição" value={color} onChange={(e) => { setColor(e.target.value); setPreview(null) }}>
                <option value="">Todas as cores das ofertas selecionadas</option>
                {[...new Set(data.offers.filter((o) => selected.includes(o.id)).flatMap((o) => o.items.map((i) => i.option)))].map((c) => <option key={c} value={c}>Somente {c}</option>)}
              </select>
            )}
          </div>
        )}
        <p className="text-xs text-text-muted">Título publicado só muda em contas no modelo antigo do Mercado Livre; no modelo atual o próprio canal gera o título. Fotos e atributos podem levar alguns minutos para refletir nos anúncios do mesmo produto.</p>
        {preview && (
          <div className="space-y-2 rounded-lg border border-border p-3">
            <p className="text-sm font-medium">Pré-visualização: {preview.label}{preview.itemIds ? ' (um item)' : ''}</p>
            {preview.action.type === 'close' && <p className="text-xs text-warning">Encerrar não tem volta: para vender de novo é preciso publicar um anúncio novo.</p>}
            {defaultsSummary(preview.results, true)}
            {list(preview.results)}
            <Button size="sm" onClick={confirm} disabled={Boolean(busy)}>Confirmar e executar</Button>
          </div>
        )}
        {results && <div className="rounded-lg border border-border p-3"><p className="text-sm font-medium">Resultado: {results.filter((r) => r.ok).length} ok, {results.filter((r) => !r.ok).length} com falha</p>{defaultsSummary(results, false)}{list(results)}</div>}
      </Card>

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-text-muted">
              <th className="px-3 py-2"><input type="checkbox" aria-label="Selecionar todas" checked={rows.length > 0 && rows.every((o) => selected.includes(o.id))} onChange={(e) => { setSelected(e.target.checked ? rows.slice(0, 50).map((o) => o.id) : []); setPreview(null) }} /></th>
              {['Oferta', 'Tipo', 'Variações', 'Situação', ''].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {rows.map((o) => (
                <Fragment key={o.id}>
                  <tr className="border-t border-border align-top">
                    <td className="px-3 py-2"><input type="checkbox" aria-label={`Selecionar ${o.name}`} checked={selected.includes(o.id)} onChange={() => { setSelected(selected.includes(o.id) ? selected.filter((x) => x !== o.id) : [...selected, o.id]); setPreview(null) }} /></td>
                    <td className="px-3 py-2">
                      <button type="button" className="text-left font-medium hover:underline" aria-expanded={open.includes(o.id)} onClick={() => setOpen(open.includes(o.id) ? open.filter((x) => x !== o.id) : [...open, o.id])}>
                        {open.includes(o.id) ? '▾' : '▸'} {o.name}
                      </button>
                      <span className="block text-xs text-text-muted">{o.familyName} · {o.pieces === 1 ? 'unidade' : `kit ${o.pieces}`} · {MODALITY[o.modality]} · {o.title}{o.provider !== 'mercadolivre' ? ` · ${o.provider}` : ''}</span>
                    </td>
                    <td className="px-3 py-2">{o.listingTypeLabel}</td>
                    <td className="px-3 py-2">{o.counts.total}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {o.counts.draft > 0 && <Badge variant="default">{o.counts.draft} rascunho</Badge>}
                        {o.counts.active > 0 && <Badge variant="success">{o.counts.active} ativo</Badge>}
                        {o.counts.paused > 0 && <Badge variant="warning">{o.counts.paused} pausado</Badge>}
                        {o.counts.outOfStock > 0 && <Badge variant="warning">{o.counts.outOfStock} sem estoque</Badge>}
                        {o.counts.errors > 0 && <Badge variant="default">{o.counts.errors} com falha anterior</Badge>}
                        {o.counts.outdated > 0 && <Badge variant="warning">{o.counts.outdated} desatualizado</Badge>}
                        {o.grouping === 'divergent' && <Badge variant="error">canal não agrupou</Badge>}
                      </div>
                    </td>
                    <td className="px-3 py-2">{o.provider === 'mercadolivre' && <Link className="text-xs text-brand hover:underline" href={`/produtos/familias/${o.familyId}/anunciar?oferta=${o.id}`}>Editar / revisar</Link>}</td>
                  </tr>
                  {open.includes(o.id) && (
                    <tr><td /><td colSpan={5} className="px-3 pb-3">
                      <table className="w-full text-xs">
                        <thead><tr className="text-left text-text-muted">{['Cor / composição', 'Tamanho', 'SKU', 'ID externo', 'Disponível', 'No canal', 'Preço', 'Estado', 'Última tentativa (histórico)', 'Ações'].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
                        <tbody>
                          {o.items.map((i) => (
                            <tr key={i.itemId} className="border-t border-border">
                              <td className="py-1 pr-3">{i.option}</td><td className="pr-3">{i.size ?? 'Único'}</td><td className="pr-3">{i.sku}</td>
                              <td className="pr-3">{i.externalListingId ?? '—'}</td><td className="pr-3 tabular-nums">{i.available}</td><td className="pr-3 tabular-nums">{i.synced ?? '—'}</td>
                              <td className="pr-3 whitespace-nowrap">{i.price != null ? formatCurrency(i.price) : '—'}</td><td className="pr-3">{i.listingId ? 'publicado' : i.status}{i.listingId && i.status !== 'active' ? ` · ${i.status}` : ''}</td><td className={`pr-3 ${i.listingId ? 'text-error' : 'text-text-muted'}`}>{i.error}{i.warning && <span className="text-warning">{i.warning}</span>}</td>
                              <td className="whitespace-nowrap">
                                {(i.listingId ? (['pause', 'activate', 'sync', 'close'] as const) : i.status === 'encerrado' ? [] : (['publish'] as const)).map((k) => (
                                  <button key={k} type="button" className="mr-2 text-brand hover:underline" disabled={Boolean(busy)} aria-label={`${ACTIONS[k]} ${i.sku}`}
                                    onClick={() => startPreview(ACTIONS[k], { type: k }, [o.id], [i.itemId])}>{ITEM_ACTION[k]}</button>
                                ))}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td></tr>
                  )}
                </Fragment>
              ))}
              {!rows.length && <tr><td colSpan={6} className="px-3 py-4 text-text-muted">Nenhuma oferta com esses filtros.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>

      {data.loose.length > 0 && (
        <Card className="p-4">
          <h2 className="text-sm font-semibold">Anúncios avulsos (publicados pela tela do produto)</h2>
          <ul className="mt-2 space-y-1 text-xs">
            {data.loose.map((l) => (
              <li key={l.id}><Link className="text-brand hover:underline" href={`/produtos/${l.productId}`}>{l.productName}</Link> · {l.variationLabel ?? '—'} · {l.externalListingId ?? 'sem id'} · {l.status} · disponível {l.available}</li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}
