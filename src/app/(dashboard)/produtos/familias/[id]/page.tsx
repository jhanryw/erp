import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { requirePageRole } from '@/lib/auth/requirePageRole'
import { loadFamilyCatalog, type FamilyCatalog } from '@/services/catalog/familyCatalog.service'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { listCatalogListings } from '@/services/catalog/catalogListings.service'
import { CatalogListings } from '@/components/channels/catalog-listings'
import { KitMatrixGenerator } from './KitMatrixGenerator'

export const dynamic = 'force-dynamic'

const TYPE_LABEL = { single_color: 'Cor única', fixed: 'Fixo', mixed: 'Sortido' } as const

export default async function FamiliaPage({ params }: { params: { id: string } }) {
  const profile = await requirePageRole('gerente')
  if (!profile.company_id) return <p className="text-sm text-error">Usuário sem empresa vinculada.</p>
  const familyId = Number(params.id)
  if (!Number.isInteger(familyId) || familyId <= 0) notFound()
  const result = await loadFamilyCatalog(profile.company_id, familyId)
  if (!result.ok) {
    if (result.status === 404) notFound()
    return <Card className="p-5 text-sm text-error">{result.error}</Card>
  }
  const family = result.data
  const listings = await listCatalogListings(profile.company_id, familyId)

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Link href="/produtos/familias"><Button variant="ghost" size="icon" aria-label="Voltar para famílias"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <div className="flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{family.name}</h1>
          <p className="text-sm text-text-muted">
            {family.products.length} produto(s) · {family.colors.length} cor(es) · {family.sizes.length} tamanho(s) · {family.totalStock} peça(s) disponíveis · {family.kits.length} kit(s)
          </p>
        </div>
        <Link href={`/produtos/familias/${family.id}/anunciar`}><Button>Criar anúncios agrupados</Button></Link>
      </div>
      <StockGrid family={family} />
      <KitsTable family={family} />
      {listings.ok
        ? <CatalogListings rows={listings.data} />
        : <Card className="p-5 text-sm text-error">Não foi possível carregar os anúncios: {listings.error}</Card>}
      <KitMatrixGenerator
        familyId={family.id}
        colors={family.colors}
        sizes={family.sizes.filter((s): s is { id: number; name: string } => s.id != null)}
        mixDefaults={family.mixDefaults}
      />
    </div>
  )
}

function StockGrid({ family }: { family: FamilyCatalog }) {
  return (
    <Card>
      <h2 className="border-b border-border px-5 py-3 text-sm font-semibold">Estoque disponível por cor e tamanho</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-text-muted">
              <th className="px-5 py-2 font-medium">Produto</th>
              {family.sizes.map((s) => <th key={s.id ?? 0} className="px-3 py-2 text-right font-medium">{s.name}</th>)}
              <th className="px-5 py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {family.products.map((p) => {
              const colors = [...new Set(p.variations.map((v) => v.color).filter(Boolean))].join(', ')
              return (
                <tr key={p.productId} className="border-t border-border">
                  <td className="px-5 py-2">
                    <Link href={`/produtos/${p.productId}`} className="text-text-primary hover:underline">{p.name}</Link>
                    <span className="ml-2 text-xs text-text-muted">{colors || 'sem cor'}{p.active ? '' : ' · inativo'}</span>
                  </td>
                  {family.sizes.map((s) => {
                    const cell = p.variations.filter((v) => v.sizeId === s.id)
                    return <td key={s.id ?? 0} className="px-3 py-2 text-right tabular-nums">{cell.length ? cell.reduce((t, v) => t + v.stock, 0) : '—'}</td>
                  })}
                  <td className="px-5 py-2 text-right font-medium tabular-nums">{p.variations.reduce((t, v) => t + v.stock, 0)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function KitsTable({ family }: { family: FamilyCatalog }) {
  return (
    <Card>
      <h2 className="border-b border-border px-5 py-3 text-sm font-semibold">Kits desta família</h2>
      {family.kits.length === 0 ? (
        <p className="px-5 py-4 text-sm text-text-muted">Nenhum kit ainda. Gere abaixo — criar kit não movimenta estoque.</p>
      ) : (
        <ul className="divide-y divide-border">
          {family.kits.map((k) => (
            <li key={k.productId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm">
              <Link href={`/produtos/${k.productId}`} className="font-medium text-text-primary hover:underline">{k.name}</Link>
              <span className="rounded bg-bg-overlay px-1.5 text-xs text-text-secondary">{TYPE_LABEL[k.type]}</span>
              {!k.active && <span className="text-xs text-text-muted">inativo</span>}
              <span className="ml-auto text-xs tabular-nums text-text-muted">
                disponível: {k.variations.map((v) => `${v.size ?? 'Único'} ${v.available}`).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
