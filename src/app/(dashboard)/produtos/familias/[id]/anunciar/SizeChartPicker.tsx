'use client'

/** Tabela de medidas do Mercado Livre: usada na oferta individual e nos padrões da família. */
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { CreateSizeChartForm } from '@/components/channels/channel-listings-panel'
import { apiJson, errorMessage } from '@/lib/api/json'
import type { ChannelAttributeValue } from '@/lib/channels/types'
import type { SizeChart, SizeChartSummary } from '@/lib/integrations/mercadolivre/sizeCharts'
import type { MercadoLivrePublishForm } from '@/services/channels/mercadolivreChannel'

const withValue = (list: ChannelAttributeValue[] | undefined, v: ChannelAttributeValue) => [...(list ?? []).filter((a) => a.id !== v.id), v]
const norm = (x: string) => x.toUpperCase().replace(/\s+/g, '')

export function SizeChartPicker({ domainId, grid, productName, sizes, commonAttributes, sizeAttributes, onChange }: {
  domainId: string | null
  grid: NonNullable<MercadoLivrePublishForm['size_grid']>
  productName: string
  sizes: Array<{ sizeId: number; size: string }>
  commonAttributes: ChannelAttributeValue[]
  sizeAttributes: Record<string, ChannelAttributeValue[]>
  onChange: (patch: { common_attributes?: ChannelAttributeValue[]; size_attributes?: Record<string, ChannelAttributeValue[]> }) => void
}) {
  const [charts, setCharts] = useState<SizeChartSummary[] | null>(null)
  const [chart, setChart] = useState<SizeChart | null>(null)
  const [creating, setCreating] = useState(false)
  const selectedId = commonAttributes.find((a) => a.id === grid.grid_attribute_id)?.value_name ?? ''

  const load = (id: string) => apiJson<{ chart: SizeChart }>(`/api/integrations/mercadolivre/size-charts/${id}`).then((r) => r.chart)
  useEffect(() => {
    if (selectedId && chart?.id !== selectedId) load(selectedId).then(setChart).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  async function find() {
    if (!domainId) return toast.error('Escolha a categoria pela sugestão para buscar tabelas.')
    try {
      const r = await apiJson<{ charts: SizeChartSummary[] }>('/api/integrations/mercadolivre/size-charts/search', {
        method: 'POST', body: JSON.stringify({ domain_id: domainId, attributes: commonAttributes.filter((a) => a.id !== grid.grid_attribute_id) }),
      })
      setCharts(r.charts)
    } catch (e) { toast.error('Tabela de medidas', { description: errorMessage(e) }) }
  }

  async function choose(id: string) {
    if (!id) return
    try {
      const picked = await load(id)
      setChart(picked)
      const next = { ...sizeAttributes }
      for (const s of sizes) {
        const hits = picked.rows.filter((r) => r.sizes.some((x) => norm(x) === norm(s.size)))
        if (hits.length === 1) next[String(s.sizeId)] = withValue(next[String(s.sizeId)], { id: grid.row_attribute_id, value_name: hits[0].id })
      }
      onChange({ size_attributes: next, common_attributes: withValue(commonAttributes, { id: grid.grid_attribute_id, value_name: picked.id }) })
    } catch (e) { toast.error('Tabela de medidas', { description: errorMessage(e) }) }
  }

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase text-text-muted">Tabela de medidas</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={find}>Buscar tabelas</Button>
        {charts && charts.length > 0 && (
          <select className="input-base h-9 !w-auto max-w-md text-sm" value={chart?.id ?? ''} onChange={(e) => choose(e.target.value)} aria-label="Tabela de medidas">
            <option value="">Escolha a tabela…</option>
            {charts.map((c) => <option key={c.id} value={c.id}>{c.name || c.id}</option>)}
          </select>
        )}
        {charts && !creating && <button type="button" className="text-xs text-brand hover:underline" onClick={() => setCreating(true)}>Criar tabela</button>}
        {selectedId && <span className="text-xs text-text-muted">Tabela selecionada: {selectedId}</span>}
      </div>
      {creating && domainId && (
        <CreateSizeChartForm domainId={domainId} productName={productName} commonValues={commonAttributes}
          sizes={sizes.map((s) => s.size)} onCancel={() => setCreating(false)}
          onCreated={(c) => { setCreating(false); setCharts([{ id: c.id, name: c.name, type: c.type, main_attribute_id: c.main_attribute_id }, ...(charts ?? [])]); choose(c.id) }} />
      )}
      {chart && (
        <div className="grid gap-3 sm:grid-cols-4">
          {sizes.map((s) => (
            <label key={s.sizeId} className="block text-xs text-text-muted">Linha para {s.size}
              <select className="input-base mt-0.5 h-9 text-sm" value={sizeAttributes[String(s.sizeId)]?.find((a) => a.id === grid.row_attribute_id)?.value_name ?? ''}
                onChange={(e) => onChange({ size_attributes: { ...sizeAttributes, [String(s.sizeId)]: withValue(sizeAttributes[String(s.sizeId)], { id: grid.row_attribute_id, value_name: e.target.value }) } })}>
                <option value="">—</option>
                {chart.rows.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
