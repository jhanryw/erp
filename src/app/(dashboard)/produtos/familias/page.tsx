import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePageRole } from '@/lib/auth/requirePageRole'
import { hasMinRole } from '@/types/roles'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { CatalogListings } from '@/components/channels/catalog-listings'
import { listCatalogListings } from '@/services/catalog/catalogListings.service'

export const dynamic = 'force-dynamic'

/** Lista das famílias (product_color_groups) com a porta de entrada para kits e estoque. */
export default async function FamiliasPage() {
  const profile = await requirePageRole('gerente')
  if (!profile.company_id) return <p className="text-sm text-error">Usuário sem empresa vinculada.</p>
  const admin = createAdminClient() as any
  const [groups, members, ungrouped] = await Promise.all([
    admin.from('product_color_groups').select('id, name').eq('company_id', profile.company_id).order('name'),
    admin.from('products').select('color_group_id').eq('company_id', profile.company_id).not('color_group_id', 'is', null),
    admin.from('products').select('id', { count: 'exact', head: true })
      .eq('company_id', profile.company_id).eq('active', true).eq('product_kind', 'standard').is('color_group_id', null),
  ])
  const listings = await listCatalogListings(profile.company_id)
  const count = new Map<number, number>()
  for (const m of (members.data ?? []) as Array<{ color_group_id: number }>) count.set(m.color_group_id, (count.get(m.color_group_id) ?? 0) + 1)
  const families = (groups.data ?? []) as Array<{ id: number; name: string }>

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/produtos"><Button variant="ghost" size="icon" aria-label="Voltar para produtos"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <div className="min-w-[14rem] flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">Famílias de produtos</h1>
          <p className="text-sm text-text-muted">
            {families.length} família{families.length === 1 ? '' : 's'} · {ungrouped.count ?? 0} produto(s) ativo(s) sem família
          </p>
        </div>
        {hasMinRole(profile.role, 'admin') && (
          <Link href="/configuracoes/atacado/cores"><Button variant="outline">Organizar famílias</Button></Link>
        )}
      </div>
      {groups.error && <Card className="p-5 text-sm text-error">Não foi possível carregar as famílias: {groups.error.message}</Card>}
      {!groups.error && families.length === 0 && (
        <Card className="p-5 text-sm text-text-muted">Nenhuma família ainda. Agrupe as cores do mesmo modelo em “Organizar famílias”.</Card>
      )}
      {families.length > 0 && (
        <Card className="divide-y divide-border">
          {families.map((f) => (
            <Link key={f.id} href={`/produtos/familias/${f.id}`} className="flex items-center justify-between px-5 py-3 text-sm hover:bg-bg-hover">
              <span className="font-medium text-text-primary">{f.name}</span>
              <span className="text-xs text-text-muted">{count.get(f.id) ?? 0} produto(s)</span>
            </Link>
          ))}
        </Card>
      )}
      {listings.ok
        ? <CatalogListings rows={listings.data} showFamily />
        : <Card className="p-5 text-sm text-error">Não foi possível carregar os anúncios: {listings.error}</Card>}
    </div>
  )
}
