import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { requirePageRole } from '@/lib/auth/requirePageRole'
import { Button } from '@/components/ui/button'
import { loadProfiles } from '@/services/catalog/catalogCommercial.service'
import { loadGroupFamily, loadGroupPhotos } from '@/services/channels/listingGroups.service'
import { OfferGenerator } from './OfferGenerator'

export const dynamic = 'force-dynamic'

export default async function GerarAnunciosPage({ params, searchParams }: { params: { id: string }; searchParams?: { pecas?: string } }) {
  const profile = await requirePageRole('gerente')
  if (!profile.company_id) return <p className="text-sm text-error">Usuário sem empresa vinculada.</p>
  const familyId = Number(params.id)
  if (!Number.isInteger(familyId) || familyId <= 0) notFound()
  const profiles = await loadProfiles(profile.company_id, familyId)
  if (!profiles.ok) return <p className="text-sm text-error">{profiles.error}</p>
  const photos = await loadGroupPhotos(profile.company_id, await loadGroupFamily(profile.company_id, familyId))
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Link href={`/produtos/familias/${familyId}`}><Button variant="ghost" size="icon" aria-label="Voltar para a família"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Gerar anúncios em massa</h1>
          <p className="text-sm text-text-muted">Escolha quantidades e formatos, revise a matriz e salve como rascunhos. Nada é publicado aqui e nenhum estoque é reservado.</p>
        </div>
      </div>
      <OfferGenerator familyId={familyId} initialPieces={Number(searchParams?.pecas) || null} initialLevels={profiles.data} photos={photos} />
    </div>
  )
}
