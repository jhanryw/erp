import Link from 'next/link'
import Image from 'next/image'
import { notFound } from 'next/navigation'
import { ArrowLeft, Package, Edit } from 'lucide-react'

import { createAdminClient } from '@/lib/supabase/admin'
import { listMediaByEntity } from '@/services/media.service'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { StatCard } from '@/components/ui/stat-card'
import { Card, CardHeader } from '@/components/ui/card'
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table'
import { formatCurrency, formatPercent } from '@/lib/utils/currency'
import { requirePageRole } from '@/lib/auth/requirePageRole'
import { getKitCompositionDetails, type KitCompositionDetail } from '@/services/inventory/availability.service'
import { KitCompositionPanel } from '@/components/produtos/kit-composition-panel'
import { MixKitPanel } from '@/components/produtos/mix-kit-panel'
import { ChannelListingsPanel } from '@/components/channels/channel-listings-panel'
import { hasMinRole } from '@/types/roles'
import { DeleteProductButton } from '../_components/delete-product-button'
import { NuvemshopSendButton } from '../_components/nuvemshop-send-button'

export const dynamic = 'force-dynamic'

type ProductRow = {
  id: number
  name: string
  sku: string
  base_cost: number
  base_price: number
  margin_pct: number
  photo_url: string | null
  active: boolean
  origin: string | null
  created_at: string
  company_id: number
  product_kind: 'standard' | 'kit'
  categories?: { id: number; name: string } | null
  suppliers?: { id: number; name: string } | null
  brands?: { id: number; name: string } | null
}

type AttributeRow = {
  variation_types: { name: string; slug: string } | null
  variation_values: { value: string } | null
}

type VariationRow = {
  id: number
  sku_variation: string
  cost_override: number | null
  price_override: number | null
  active: boolean
  product_variation_attributes: AttributeRow[]
}

async function getProduct(id: string, companyId: number) {
  const supabase = createAdminClient()
  const productId = Number(id)

  if (!Number.isFinite(productId)) return null

  const { data: product, error: productError } = await supabase
    .from('products')
    .select(`
      id,
      name,
      sku,
      base_cost,
      base_price,
      margin_pct,
      photo_url,
      active,
      origin,
      created_at,
      company_id,
      product_kind,
      categories:category_id (id, name),
      suppliers:supplier_id (id, name),
      brands:brand_id (id, name)
    `)
    .eq('id', productId)
    // Multi-tenant: nunca abrir produto de outra empresa por id (a leitura
    // é via service_role, então o filtro precisa ser explícito).
    .eq('company_id', companyId)
    .single()

  if (productError || !product) return null

  const row = product as unknown as ProductRow

  // Media Hub é a fonte preferida; products.photo_url é o fallback legado.
  // Falha na busca de mídia nunca quebra a página — só mantém o fallback.
  let displayUrl: string | null = row.photo_url
  try {
    const mediaResult = await listMediaByEntity('product', String(row.id), row.company_id)
    if (mediaResult.ok) {
      const primary = mediaResult.data.find((m) => m.role === 'primary')
      if (primary) displayUrl = primary.url
    }
  } catch {
    // mantém displayUrl = row.photo_url
  }

  const { data: variations } = await supabase
    .from('product_variations')
    .select(`
      id,
      sku_variation,
      cost_override,
      price_override,
      active,
      product_variation_attributes (
        variation_types:variation_type_id ( name, slug ),
        variation_values:variation_value_id ( value )
      )
    `)
    .eq('product_id', productId)
    .order('sku_variation', { ascending: true })

  const variationRows = (variations ?? []) as VariationRow[]

  // Kit: composição + disponibilidade derivada por variação (camada central).
  let kitCompositions = new Map<number, KitCompositionDetail>()
  if (row.product_kind === 'kit') {
    const details = await getKitCompositionDetails(companyId, variationRows.map((v) => v.id))
    if (details.ok) kitCompositions = details.data
  }

  return {
    product: row,
    variations: variationRows,
    displayUrl,
    kitCompositions,
  }
}

const ORIGIN_LABELS: Record<string, string> = {
  own_brand: 'Marca Própria',
  third_party: 'Terceiro',
}

export default async function ProdutoDetalhePage({
  params,
}: {
  params: { id: string }
}) {
  const profile = await requirePageRole('usuario')
  if (!profile.company_id) notFound()

  const result = await getProduct(params.id, profile.company_id)

  if (!result) notFound()

  const { product, variations, displayUrl, kitCompositions } = result
  const isKit = product.product_kind === 'kit'

  // Fase 2 (ajuste final) — usuario = admin fora dos 9 módulos bloqueados.
  // Produtos não está bloqueado: custo/margem voltam a aparecer para todos
  // os roles (a validação server-side de venda nunca confiou nesse valor
  // vindo do cliente — ver resolveAuthoritativeItemCosts, preservado).

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-2">
          <Link href="/produtos">
            <Button variant="outline" size="sm">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Voltar
            </Button>
          </Link>

          <div className="flex items-center gap-3">
            <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border bg-bg-overlay">
              {displayUrl ? (
                <Image src={displayUrl} alt={product.name} fill sizes="64px" className="object-cover" />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-text-muted">
                  <Package className="h-6 w-6" />
                </div>
              )}
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">{product.name}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <code>{product.sku}</code>
                {isKit && <Badge variant="outline">Kit</Badge>}
                {product.categories?.name && <span>{product.categories.name}</span>}
                {product.suppliers?.name && <span>· {product.suppliers.name}</span>}
                {product.brands?.name && <span>· {product.brands.name}</span>}
                <Badge variant={product.active ? 'default' : 'outline'}>
                  {product.active ? 'Ativo' : 'Inativo'}
                </Badge>
              </div>
            </div>
          </div>
        </div>

        <div className="flex gap-2">
          <NuvemshopSendButton produtoId={product.id} />
          <Link href={`/produtos/${product.id}/editar`}>
            <Button variant="outline">
              <Edit className="mr-2 h-4 w-4" />
              Editar
            </Button>
          </Link>
          <DeleteProductButton id={product.id} redirectAfter />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatCard
          title="Preço Base"
          value={formatCurrency(product.base_price)}
          icon={<Package className="h-4 w-4" />}
        />
        {isKit ? (
          <>
            <StatCard
              title="Custo (derivado)"
              value={formatCostRange([...kitCompositions.values()].map((k) => k.unit_cost))}
              icon={<Package className="h-4 w-4" />}
            />
            <StatCard
              title="Disponível (kits)"
              value={String([...kitCompositions.values()].reduce((sum, k) => sum + k.available_online, 0))}
              icon={<Package className="h-4 w-4" />}
            />
          </>
        ) : (
          <>
            <StatCard
              title="Custo Base"
              value={formatCurrency(product.base_cost)}
              icon={<Package className="h-4 w-4" />}
            />
            <StatCard
              title="Margem"
              value={formatPercent(product.margin_pct)}
              icon={<Package className="h-4 w-4" />}
            />
          </>
        )}
        <StatCard
          title="Origem"
          value={ORIGIN_LABELS[product.origin ?? ''] ?? '—'}
          icon={<Package className="h-4 w-4" />}
        />
      </div>

      <Card>
        <CardHeader>
          <h2 className="text-lg font-semibold">Variações ({variations.length})</h2>
        </CardHeader>

        {variations.length === 0 ? (
          <div className="px-6 pb-6 text-sm text-muted-foreground">
            Nenhuma variação cadastrada para este produto.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SKU Variação</TableHead>
                  <TableHead>Atributos</TableHead>
                  <TableHead>Custo</TableHead>
                  <TableHead>Preço</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>

              <TableBody>
                {variations.map((v) => {
                  // product_variation_attributes vem null/undefined (não [])
                  // quando a variação não tem nenhum atributo (ex.: criada
                  // sem cor nem tamanho) — mesmo padrão já tratado em outros
                  // 8+ pontos do projeto que consomem este embed.
                  const attrs = (v.product_variation_attributes ?? [])
                    .map((a) => a.variation_values?.value)
                    .filter(Boolean)
                    .join(' / ')

                  return (
                    <TableRow key={v.id}>
                      <TableCell>
                        <code>{v.sku_variation}</code>
                      </TableCell>
                      <TableCell>{attrs || '—'}</TableCell>
                      <TableCell>
                        {isKit
                          ? `${formatCurrency(kitCompositions.get(v.id)?.unit_cost ?? 0)} (derivado)`
                          : v.cost_override != null
                            ? formatCurrency(v.cost_override)
                            : 'base'}
                      </TableCell>
                      <TableCell>
                        {v.price_override != null
                          ? formatCurrency(v.price_override)
                          : 'base'}
                      </TableCell>
                      <TableCell>
                        <Badge variant={v.active ? 'default' : 'outline'}>
                          {v.active ? 'Ativa' : 'Inativa'}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {isKit && (
        <Card>
          <CardHeader>
            <h2 className="text-lg font-semibold">Composição do kit</h2>
          </CardHeader>
          <div className="space-y-4 p-5">
            {[...kitCompositions.values()].some((k) => k.composition_type === 'mixed') ? (
              <MixKitPanel
                productId={product.id}
                canEdit={hasMinRole(profile.role, 'gerente')}
                variations={variations.map((v) => ({
                  id: v.id,
                  label: (v.product_variation_attributes ?? []).map((a) => a.variation_values?.value).filter(Boolean).join(' / ') || v.sku_variation,
                }))}
              />
            ) : variations.map((v) => (
              <KitCompositionPanel
                key={v.id}
                variationId={v.id}
                sku={v.sku_variation}
                label={(v.product_variation_attributes ?? []).map((a) => a.variation_values?.value).filter(Boolean).join(' / ') || null}
                initial={kitCompositions.get(v.id) ?? null}
              />
            ))}
          </div>
        </Card>
      )}
      {hasMinRole(profile.role, 'gerente') && <ChannelListingsPanel productId={product.id} />}
    </div>
  )
}

function formatCostRange(costs: number[]): string {
  if (costs.length === 0) return '—'
  const min = Math.min(...costs)
  const max = Math.max(...costs)
  return min === max ? formatCurrency(min) : `${formatCurrency(min)} – ${formatCurrency(max)}`
}
