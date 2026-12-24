import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { requirePageRole } from '@/lib/auth/requirePageRole'
import { Button } from '@/components/ui/button'
import { loadProfiles } from '@/services/catalog/catalogCommercial.service'
import { GroupPublisher } from './GroupPublisher'

export const dynamic = 'force-dynamic'

export default async function AnunciarFamiliaPage({ params, searchParams }: { params: { id: string }; searchParams?: { oferta?: string } }) {
  const profile = await requirePageRole('gerente')
  if (!profile.company_id) return <p className="text-sm text-error">Usuário sem empresa vinculada.</p>
  const familyId = Number(params.id)
  if (!Number.isInteger(familyId) || familyId <= 0) notFound()
  const profiles = await loadProfiles(profile.company_id, familyId)
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Link href={`/produtos/familias/${familyId}`}><Button variant="ghost" size="icon" aria-label="Voltar para a família"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Oferta individual</h1>
          <p className="text-sm text-text-muted">Uma configuração para várias cores e tamanhos. O estoque continua único: anunciar não reserva nem divide peças.</p>
        </div>
      </div>
      <GroupPublisher familyId={familyId} initialGroupId={Number(searchParams?.oferta) || null} defaults={profiles.ok ? profiles.data : undefined} />
    </div>
  )
}
