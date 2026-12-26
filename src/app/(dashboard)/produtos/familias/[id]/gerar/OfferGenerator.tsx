'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { FamilyDefaults, type ProfileLevels } from './FamilyDefaults'
import { apiJson, errorMessage } from '@/lib/api/json'
import { formatCurrency } from '@/lib/utils/currency'
import { LISTING_TYPES, type ListingType, type OfferSelection, type PlannedOffer } from '@/lib/catalog/offerPlanner'
import type { GroupCandidate, GroupPhoto } from '@/lib/channels/grouping'

const uniq = <T,>(list: T[], key: (x: T) => unknown) => [...new Map(list.map((x) => [key(x), x])).values()]
const toggle = <T,>(list: T[], item: T): T[] => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item])
const NEUTRAL = ['preta', 'preto', 'branca', 'branco', 'bege', 'nude']

function Checks<T extends string | number>({ items, selected, onChange }: { items: Array<{ id: T; name: string }>; selected: T[]; onChange: (v: T[]) => void }) {
  return (
    <div className="flex flex-wrap gap-3 text-sm">
      {items.map((i) => <label key={i.id} className="flex items-center gap-1.5"><input type="checkbox" checked={selected.includes(i.id)} onChange={() => onChange(toggle(selected, i.id))} />{i.name}</label>)}
    </div>
  )
}

export function OfferGenerator({ familyId, initialPieces, initialLevels, photos }: { familyId: number; initialPieces: number | null; initialLevels: ProfileLevels; photos: GroupPhoto[] }) {
  const [data, setData] = useState<{ family: { name: string }; candidates: GroupCandidate[] } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [sel, setSel] = useState<OfferSelection>({
    pieces: initialPieces ? [initialPieces] : [], all: true, byColor: [], custom: [], mixed: false, fixed: false, combined: false, sizeIds: [], listingTypes: ['gold_special'],
  })
  const [offers, setOffers] = useState<PlannedOffer[] | null>(null)
  const [marked, setMarked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Array<{ key: string; name: string; status: string; message: string | null }> | null>(null)

  const [levels, setLevels] = useState<ProfileLevels>(initialLevels)

  useEffect(() => {
    apiJson<{ family: { name: string }; candidates: GroupCandidate[] }>(`/api/channels/groups/options?family_id=${familyId}`)
      .then(setData).catch((e) => setLoadError(errorMessage(e)))
  }, [familyId])

  if (loadError) return <Card className="p-5 text-sm text-error">{loadError}</Card>
  if (!data) return <p className="text-sm text-text-muted">Carregando…</p>

  const piecesList = uniq(data.candidates, (c) => c.pieces).map((c) => c.pieces).sort((a, b) => a - b)
  const colors = uniq(data.candidates.filter((c) => c.modality === 'single_color' || c.modality === 'unit'), (c) => c.optionKey).map((c) => ({ id: c.optionKey, name: c.optionLabel }))
  const sizes = uniq(data.candidates.filter((c) => c.sizeId != null), (c) => c.sizeId).map((c) => ({ id: c.sizeId!, name: c.size! }))
  const kitCount = data.candidates.filter((c) => c.modality !== 'unit').length
  const has = (m: string) => data.candidates.some((c) => c.modality === m)
  const set = (patch: Partial<OfferSelection>) => { setSel({ ...sel, ...patch }); setOffers(null); setDone(null) }

  async function plan() {
    if (!sel.pieces.length) return toast.error('Escolha ao menos uma quantidade.')
    setBusy(true); setDone(null)
    try {
      const r = await apiJson<{ offers: PlannedOffer[] }>(`/api/catalog/families/${familyId}/offers`, { method: 'POST', body: JSON.stringify({ step: 'plan', selection: sel }) })
      setOffers(r.offers); setMarked(r.offers.filter((o) => o.status !== 'exists' && o.combinations > 0).map((o) => o.key))
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  async function create() {
    setBusy(true)
    try {
      const r = await apiJson<{ results: NonNullable<typeof done> }>(`/api/catalog/families/${familyId}/offers`, { method: 'POST', body: JSON.stringify({ step: 'create', selection: sel, keys: marked }) })
      setDone(r.results)
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <h2 className="text-sm font-semibold">1. Quantidades e formatos</h2>
        <p className="text-xs text-text-muted">{data.candidates.length - kitCount} variação(ões) unitárias e {kitCount} de kit encontradas nesta família.</p>
        <Checks items={piecesList.map((n) => ({ id: n, name: n === 1 ? 'Unidade' : `Kit ${n}` }))} selected={sel.pieces} onChange={(pieces) => set({ pieces })} />
        <div className="space-y-2 border-t border-border pt-3 text-sm">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={sel.all} onChange={() => set({ all: !sel.all })} />A. Todas as cores e tamanhos (uma oferta por quantidade)</label>
          <div><p className="text-xs text-text-muted">B. Uma oferta separada para cada cor marcada</p><Checks items={colors} selected={sel.byColor} onChange={(byColor) => set({ byColor })} /></div>
          <div className="space-y-1">
            <p className="text-xs text-text-muted">C. Seleções personalizadas
              <button type="button" className="ml-2 text-brand hover:underline" onClick={() => set({ custom: [...sel.custom, { label: '', colorKeys: [] }] })}>+ adicionar</button>
              <button type="button" className="ml-2 text-brand hover:underline" onClick={() => set({ custom: [...sel.custom, { label: 'Cores neutras', colorKeys: colors.filter((c) => NEUTRAL.includes(c.name.toLowerCase())).map((c) => c.id) }] })}>+ neutras</button>
            </p>
            {sel.custom.map((c, i) => (
              <div key={i} className="flex flex-wrap items-center gap-3">
                <input className="input-base h-8 !w-44 text-sm" placeholder="Nome (ex.: Cores neutras)" value={c.label} onChange={(e) => set({ custom: sel.custom.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                <Checks items={colors} selected={c.colorKeys} onChange={(colorKeys) => set({ custom: sel.custom.map((x, j) => (j === i ? { ...x, colorKeys } : x)) })} />
                <button type="button" className="text-xs text-error" onClick={() => set({ custom: sel.custom.filter((_, j) => j !== i) })}>remover</button>
              </div>
            ))}
          </div>
          {has('mixed') && <label className="flex items-center gap-1.5"><input type="checkbox" checked={sel.mixed} onChange={() => set({ mixed: !sel.mixed })} />D. Sortidos</label>}
          {has('fixed') && <label className="flex items-center gap-1.5"><input type="checkbox" checked={sel.fixed} onChange={() => set({ fixed: !sel.fixed })} />E. Composições fixas</label>}
          {(has('mixed') || has('fixed')) && <label className="flex items-center gap-1.5"><input type="checkbox" checked={sel.combined} onChange={() => set({ combined: !sel.combined })} />F. Cor única, sortido e fixas na mesma oferta</label>}
        </div>
        <div className="flex flex-wrap gap-6 border-t border-border pt-3">
          <div><p className="text-xs text-text-muted">Tamanhos (nenhum marcado = todos)</p><Checks items={sizes} selected={sel.sizeIds} onChange={(sizeIds) => set({ sizeIds })} /></div>
          <div><p className="text-xs text-text-muted">Tipo de anúncio</p><Checks items={(Object.keys(LISTING_TYPES) as ListingType[]).map((t) => ({ id: t, name: LISTING_TYPES[t] }))} selected={sel.listingTypes} onChange={(listingTypes) => listingTypes.length && set({ listingTypes })} /></div>
        </div>
      </Card>

      <FamilyDefaults colors={colors} familyId={familyId} familyName={data.family.name} levels={levels} pieces={piecesList} photos={photos}
        sizes={sizes.map((x) => ({ sizeId: x.id, size: x.name }))} productId={data.candidates.find((c) => c.modality === 'unit')?.productId ?? data.candidates[0]?.productId ?? null}
        onSaved={(next) => { setLevels(next); setOffers(null) }} />

      <Card className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">3. Matriz de ofertas</h2>
          <Button size="sm" variant="secondary" onClick={plan} disabled={busy}>Montar matriz</Button>
        </div>
        {offers && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-text-muted">{['', 'Oferta / título', 'Peças', 'Cores / composição', 'Tamanhos', 'Variações', 'Preço', 'Validação'].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr></thead>
                <tbody>
                  {offers.map((o) => (
                    <tr key={o.key} className="border-t border-border align-top">
                      <td className="px-2 py-2"><input type="checkbox" aria-label={`Incluir ${o.name}`} disabled={o.status === 'exists' || !o.combinations} checked={marked.includes(o.key)} onChange={() => setMarked(toggle(marked, o.key))} /></td>
                      <td className="px-2 py-2">{o.name}<span className="block text-xs text-text-muted">{o.config.family_name}</span></td>
                      <td className="px-2 py-2">{o.pieces}</td>
                      <td className="px-2 py-2 text-xs">{o.colors.join(', ')}</td>
                      <td className="px-2 py-2 text-xs">{o.sizes.join(', ')}</td>
                      <td className="px-2 py-2">{o.combinations}</td>
                      <td className="px-2 py-2 whitespace-nowrap">{o.price ? formatCurrency(o.price) : 'ERP'}</td>
                      <td className="px-2 py-2 text-xs">
                        <Badge variant={o.status === 'ready' ? 'success' : o.status === 'exists' ? 'default' : 'warning'}>{o.status === 'ready' ? 'pronta' : o.status === 'exists' ? 'já existe' : 'completar'}</Badge>
                        {o.issues.map((i) => <span key={i} className="block text-warning">{i}</span>)}
                      </td>
                    </tr>
                  ))}
                  {!offers.length && <tr><td colSpan={8} className="px-2 py-3 text-text-muted">Nenhuma oferta possível com essa seleção.</td></tr>}
                </tbody>
              </table>
            </div>
            <Button onClick={create} disabled={busy || !marked.length}>Salvar {marked.length} rascunho(s)</Button>
          </>
        )}
        {done && (
          <div className="rounded-lg border border-border p-3 text-sm">
            <p>{done.filter((r) => r.status === 'created').length} rascunho(s) criado(s), {done.filter((r) => r.status === 'exists').length} já existia(m), {done.filter((r) => r.status === 'failed').length} falha(s). <Link href="/anuncios" className="text-brand hover:underline">Abrir central de anúncios</Link></p>
            {done.filter((r) => r.status === 'failed').map((r) => <p key={r.key} className="text-xs text-error">{r.name}: {r.message}</p>)}
          </div>
        )}
      </Card>
    </div>
  )
}
