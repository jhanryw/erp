import { requirePageRole } from '@/lib/auth/requirePageRole'
import { OffersCenter } from './OffersCenter'

export const dynamic = 'force-dynamic'

export default async function AnunciosPage() {
  const profile = await requirePageRole('gerente')
  if (!profile.company_id) return <p className="text-sm text-error">Usuário sem empresa vinculada.</p>
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Central de anúncios</h1>
        <p className="text-sm text-text-muted">Uma linha por oferta comercial. Expanda para ver cores, tamanhos, identificadores e estado. Para gerar em massa, abra uma família em Produtos → Famílias.</p>
      </div>
      <OffersCenter />
    </div>
  )
}
