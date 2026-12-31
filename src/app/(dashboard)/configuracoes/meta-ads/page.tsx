import { requirePageRole } from '@/lib/auth/requirePageRole'
import { MetaAdsIntegration } from './MetaAdsIntegration'

export const dynamic = 'force-dynamic'

/** Configurações → Integrações → Meta Ads (Conversions API). Somente admin. */
export default async function MetaAdsPage() {
  await requirePageRole('admin')
  return <MetaAdsIntegration />
}
