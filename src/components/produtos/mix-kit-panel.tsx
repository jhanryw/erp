'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { MixKitRules, MixSimulation } from '@/services/catalog/familyCatalog.service'

interface Props {
  productId: number
  variations: Array<{ id: number; label: string }>
  canEdit: boolean
}

/** Kit sortido: regras e simulação de quais cores sairiam agora. Nada aqui movimenta estoque. */
export function MixKitPanel({ productId, variations, canEdit }: Props) {
  const router = useRouter()
  const [rules, setRules] = useState<MixKitRules | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [variationId, setVariationId] = useState(variations[0]?.id ?? 0)
  const [kits, setKits] = useState('1')
  const [simulation, setSimulation] = useState<MixSimulation | null>(null)
  const [simulating, setSimulating] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/produtos/kits/${productId}/regras`)
    const json = await res.json()
    if (!res.ok) setError(json.error ?? 'Não foi possível carregar as regras.')
    else setRules(json)
  }, [productId])
  useEffect(() => { void load() }, [load])

  async function save() {
    if (!rules) return
    setSaving(true)
    try {
      const res = await fetch(`/api/produtos/kits/${productId}/regras`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minColors: rules.minColors, maxPerColor: rules.maxPerColor,
          safetyStock: rules.safetyStock, excludedColorIds: rules.excludedColorIds,
        }),
      })
      const json = await res.json()
      if (!res.ok) { toast.error('Não foi possível salvar as regras', { description: json.error }); return }
      toast.success('Regras salvas')
      setSimulation(null)
      router.refresh()
    } finally { setSaving(false) }
  }

  async function simulate() {
    setSimulating(true)
    try {
      const res = await fetch(`/api/produtos/kits/variacoes/${variationId}/simulacao?kits=${Math.max(1, Math.floor(Number(kits) || 1))}`)
      const json = await res.json()
      if (!res.ok) { toast.error('Simulação indisponível', { description: json.error }); return }
      setSimulation(json)
    } finally { setSimulating(false) }
  }

  if (error) return <p className="text-sm text-error">{error}</p>
  if (!rules) return <p className="text-sm text-text-muted">Carregando regras do sortido...</p>

  const colorName = new Map(simulation?.colors.map((c) => [c.color_value_id, c.color]) ?? [])
  const number = (label: string, key: 'minColors' | 'maxPerColor' | 'safetyStock', min: number) => (
    <label className="space-y-1 text-xs text-text-muted">{label}
      <input className="input-base block w-24" type="number" min={min} disabled={!canEdit} value={rules[key]}
        onChange={(e) => setRules({ ...rules, [key]: Number(e.target.value) })} />
    </label>
  )

  return (
    <div className="space-y-4">
      <p className="text-sm text-text-muted">
        Sortido de {rules.pieces} peças da família{' '}
        <Link href={`/produtos/familias/${rules.familyId}`} className="text-brand hover:underline">{rules.familyName}</Link>.
        As cores são escolhidas na hora da venda, começando pelas de maior saldo.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        {number('Mínimo de cores', 'minColors', 1)}
        {number('Máximo por cor', 'maxPerColor', 1)}
        {number('Estoque de segurança', 'safetyStock', 0)}
      </div>
      <fieldset className="space-y-1">
        <legend className="text-xs font-medium text-text-muted">Cores que entram</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {rules.colors.map((c) => (
            <label key={c.id} className="flex items-center gap-1.5 text-sm text-text-primary">
              <input type="checkbox" className="accent-brand" disabled={!canEdit} checked={!rules.excludedColorIds.includes(c.id)}
                onChange={(e) => setRules({ ...rules, excludedColorIds: e.target.checked ? rules.excludedColorIds.filter((x) => x !== c.id) : [...rules.excludedColorIds, c.id] })} />
              {c.name}
            </label>
          ))}
        </div>
      </fieldset>
      {canEdit && <Button size="sm" loading={saving} onClick={save}>Salvar regras</Button>}

      <div className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-xs text-text-muted">Variação
            <select className="input-base block" value={variationId} onChange={(e) => { setVariationId(Number(e.target.value)); setSimulation(null) }}>
              {variations.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-xs text-text-muted">Kits
            <input className="input-base block w-20" type="number" min={1} max={50} value={kits} onChange={(e) => { setKits(e.target.value); setSimulation(null) }} />
          </label>
          <Button size="sm" variant="secondary" loading={simulating} onClick={simulate}>Simular com o estoque atual</Button>
        </div>
        {simulation && (
          <div className="space-y-2 text-sm">
            <p className="text-text-primary">Disponíveis agora: <strong>{simulation.capacity}</strong> kit(s), com as regras salvas.</p>
            <p className="text-xs text-text-muted">Saldo por cor: {simulation.colors.map((c) => `${c.color} ${c.available}`).join(' · ')}</p>
            {!simulation.possible && <p className="text-xs text-error">Não há composição válida para essa quantidade.</p>}
            <ol className="space-y-0.5 text-xs text-text-secondary">
              {simulation.units.map((unit, i) => (
                <li key={i}>Kit {i + 1}: {unit.map((u) => `${u.quantity}× ${colorName.get(u.color_value_id) ?? u.color_value_id}`).join(' + ')}</li>
              ))}
            </ol>
            <p className="text-[11px] text-text-muted">Simulação somente leitura. A composição real é definida e registrada quando o pedido é processado.</p>
          </div>
        )}
      </div>
    </div>
  )
}
