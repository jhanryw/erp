'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Card } from '@/components/ui/card'
import { filterListings, OFFER_KIND_LABEL, type CatalogListing, type OfferKind } from '@/lib/kits/listingFilters'

const uniq = <T,>(values: T[]) => [...new Set(values)]

/** Anúncios vinculados (todos os canais), com filtros. Somente leitura: a gestão fica na página do produto. */
export function CatalogListings({ rows, showFamily = false }: { rows: CatalogListing[]; showFamily?: boolean }) {
  const [family, setFamily] = useState('')
  const [product, setProduct] = useState('')
  const [kind, setKind] = useState('')
  const [pieces, setPieces] = useState('')

  // Kits de família entram como UM item por quantidade, não um por cor.
  const groupKey = (r: CatalogListing) => (r.pieces > 1 && r.familyId != null ? `k:${r.familyId}:${r.pieces}` : String(r.productId))
  const visible = filterListings(rows, {
    familyId: family === '' ? null : family === 'none' ? 'none' : Number(family),
    productId: null,
    kind: (kind || null) as OfferKind | null,
    pieces: pieces === '' ? null : Number(pieces),
  }).filter((r) => product === '' || groupKey(r) === product)
  const families = uniq(rows.map((r) => r.familyId)).map((id) => ({ id, name: rows.find((r) => r.familyId === id)!.familyName }))
  const products = uniq(rows.map(groupKey)).map((id) => {
    const r = rows.find((x) => groupKey(x) === id)!
    return { id, name: id.startsWith('k:') ? `Kit ${r.pieces} ${r.familyName}` : r.productName }
  })

  const select = (label: string, value: string, set: (v: string) => void, all: string, options: Array<{ value: string; label: string }>) => (
    <select className="input-base sm:!w-auto" aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{all}</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )

  return (
    <Card>
      <h2 className="border-b border-border px-5 py-3 text-sm font-semibold">Anúncios vinculados ({visible.length})</h2>
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-text-muted">Nenhum anúncio vinculado ainda. O vínculo é feito na página do produto ou do kit.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 px-5 py-3">
            {showFamily && select('Filtrar por família', family, setFamily, 'Todas as famílias',
              families.map((f) => ({ value: f.id == null ? 'none' : String(f.id), label: f.name ?? 'Sem família' })))}
            {select('Filtrar por produto ou kit', product, setProduct, 'Todos os produtos e kits', products.map((p) => ({ value: p.id, label: p.name })))}
            {select('Filtrar por modalidade', kind, setKind, 'Todas as modalidades',
              uniq(rows.map((r) => r.kind)).map((k) => ({ value: k, label: OFFER_KIND_LABEL[k] })))}
            {select('Filtrar por quantidade de peças', pieces, setPieces, 'Qualquer quantidade',
              uniq(rows.map((r) => r.pieces)).sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} peça${n === 1 ? '' : 's'}` })))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-text-muted">
                  <th className="px-5 py-2 font-medium">Anúncio</th>
                  <th className="px-3 py-2 text-right font-medium" title="Calculado do estoque físico, agora">Disponível</th>
                  <th className="px-3 py-2 text-right font-medium" title="Teto desta oferta; não reserva estoque">Limite</th>
                  <th className="px-3 py-2 text-right font-medium" title="Disponível respeitando o limite">Anunciável</th>
                  <th className="px-5 py-2 text-right font-medium" title="Última quantidade confirmada no canal">Publicado</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id} className="border-t border-border">
                    <td className="px-5 py-2">
                      <Link href={r.pieces > 1 && r.familyId != null ? `/produtos/familias/${r.familyId}/kits/${r.pieces}` : `/produtos/${r.productId}`} className="text-text-primary hover:underline">{r.productName}</Link>
                      {r.variationLabel && <span className="ml-1 text-xs text-text-muted">{r.variationLabel}</span>}
                      <p className="text-xs text-text-muted">{r.provider} · {OFFER_KIND_LABEL[r.kind]} · {r.externalListingId ?? 'sem ID externo'} · {r.status}</p>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.available}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.maxQuantity ?? '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.advertisable}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{r.published ?? '—'}</td>
                  </tr>
                ))}
                {visible.length === 0 && <tr><td colSpan={5} className="px-5 py-3 text-xs text-text-muted">Nenhum anúncio com esses filtros.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="border-t border-border px-5 py-2 text-[11px] text-text-muted">
            Ofertas que usam as mesmas peças mostram cada uma a sua disponibilidade teórica; não somam nem reservam estoque.
          </p>
        </>
      )}
    </Card>
  )
}
