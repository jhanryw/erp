import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { requirePageRole } from '@/lib/auth/requirePageRole'
import { loadCommercialKits } from '@/services/catalog/catalogCommercial.service'
import { loadGroupFamily, loadGroupPhotos } from '@/services/channels/listingGroups.service'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { KitEditor } from './KitEditor'

export const dynamic = 'force-dynamic'

export default async function KitComercialPage({ params }: { params: { id: string; pieces: string } }) {
  const profile = await requirePageRole('gerente')
  if (!profile.company_id) return <p className="text-sm text-error">Usuário sem empresa vinculada.</p>
  const familyId = Number(params.id)
  const pieces = Number(params.pieces)
  if (!Number.isInteger(familyId) || !Number.isInteger(pieces)) notFound()
  const result = await loadCommercialKits(profile.company_id, familyId)
  if (!result.ok) {
    if (result.status === 404) notFound()
    return <Card className="p-5 text-sm text-error">{result.error}</Card>
  }
  const kit = result.data.kits.find((k) => k.pieces === pieces)
  if (!kit) notFound()
  const family = await loadGroupFamily(profile.company_id, familyId)
  const photos = (await loadGroupPhotos(profile.company_id, family))
    .filter((p) => p.kind === 'unit' || kit.variations.some((v) => v.productId === p.productId))

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link href={`/produtos/familias/${familyId}`}><Button variant="ghost" size="icon" aria-label="Voltar para a família"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <div className="min-w-[12rem] flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{kit.name}</h1>
          <p className="text-sm text-text-muted">
            {result.data.family.name} · {pieces} peças · {kit.options.length} opção(ões) × {kit.sizes.length} tamanho(s). Kit não tem estoque próprio: a disponibilidade de cada linha usa o mesmo estoque físico (não some as linhas).
          </p>
        </div>
        <Link href={`/produtos/familias/${familyId}/gerar?pecas=${pieces}`}><Button>Gerar anúncios</Button></Link>
      </div>
      {!result.data.profiles.available && <Card className="p-4 text-sm text-warning">Nome, fotos e modelos só podem ser salvos depois da migration 202612251000.</Card>}
      <KitEditor familyId={familyId} kit={kit} photos={photos} profile={result.data.profiles.byPieces[pieces] ?? {}} />
    </div>
  )
}
