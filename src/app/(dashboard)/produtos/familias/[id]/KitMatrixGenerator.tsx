'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DEFAULT_QUANTITIES, suggestedMixRule, type MatrixRequest, type MixRule, type PlannedKit } from '@/lib/kits/matrix'
import { formatCurrency } from '@/lib/utils/currency'

interface Option { id: number; name: string }
interface Props {
  familyId: number
  colors: Option[]
  sizes: Option[]
  mixDefaults: Record<string, MixRule>
}
interface Recipe { label: string; quantities: Record<number, string> }

const STATUS_LABEL: Record<PlannedKit['status'], string> = {
  new: 'novo', add_sizes: 'acrescenta tamanhos', exists: 'já existe', unavailable: 'indisponível',
}
const selectable = (k: PlannedKit) => k.status === 'new' || k.status === 'add_sizes'
const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])

function Checks({ legend, options, selected, onToggle }: { legend: string; options: Option[]; selected: number[]; onToggle: (id: number) => void }) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-xs font-medium text-text-muted">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((o) => (
          <label key={o.id} className="flex cursor-pointer items-center gap-1.5 text-sm text-text-primary">
            <input type="checkbox" className="accent-brand" checked={selected.includes(o.id)} onChange={() => onToggle(o.id)} />
            {o.name}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** Gerador da matriz de kits: marcar → pré-visualizar → criar. Nunca movimenta estoque. */
export function KitMatrixGenerator({ familyId, colors, sizes, mixDefaults }: Props) {
  const router = useRouter()
  const [sizeIds, setSizeIds] = useState<number[]>(sizes.map((s) => s.id))
  const [quantities, setQuantities] = useState<number[]>([2, 3, 5])
  const [custom, setCustom] = useState('')
  const [single, setSingle] = useState(true)
  const [colorIds, setColorIds] = useState<number[]>(colors.map((c) => c.id))
  const [mixed, setMixed] = useState(true)
  const [excluded, setExcluded] = useState<number[]>([])
  const [rules, setRules] = useState<Record<string, MixRule>>({})
  const [safety, setSafety] = useState('0')
  const [saveDefaults, setSaveDefaults] = useState(false)
  const [recipes, setRecipes] = useState<Recipe[]>([])
  const [prices, setPrices] = useState<Record<string, string>>({})
  const [plan, setPlan] = useState<{ kits: PlannedKit[]; errors: string[] } | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  const allQuantities = [...new Set([...DEFAULT_QUANTITIES, ...quantities])].sort((a, b) => a - b)
  const recipePieces = (r: Recipe) => Object.values(r.quantities).reduce((s, q) => s + (Number(q) || 0), 0)
  const priced = [...new Set([...(single || mixed ? quantities : []), ...recipes.map(recipePieces).filter((n) => n >= 2)])].sort((a, b) => a - b)
  const ruleFor = (n: number) => rules[String(n)] ?? mixDefaults[String(n)] ?? suggestedMixRule(n)

  // Qualquer mudança invalida a pré-visualização: só se cria o que foi visto.
  const changed = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPlan(null) }

  function request(): MatrixRequest {
    return {
      sizeIds,
      singleColor: single ? { colorIds, quantities } : undefined,
      fixed: recipes.map((r) => ({
        label: r.label.trim() || 'Sem nome',
        recipe: Object.entries(r.quantities).map(([colorId, q]) => ({ colorId: Number(colorId), quantity: Math.floor(Number(q) || 0) })),
      })),
      mixed: mixed ? {
        quantities,
        excludedColorIds: excluded,
        rules: Object.fromEntries(quantities.map((n) => [String(n), ruleFor(n)])),
        safetyStock: Math.max(0, Math.floor(Number(safety) || 0)),
      } : undefined,
      prices: Object.fromEntries(priced.map((n) => [String(n), Number(String(prices[String(n)] ?? '').replace(',', '.'))]).filter(([, p]) => Number(p) > 0)),
    }
  }

  async function send(action: 'preview' | 'generate') {
    if (action === 'generate' && !window.confirm(`Criar ${selected.length} kit(s)? O estoque físico não será movimentado.`)) return
    setBusy(true)
    try {
      const res = await fetch(`/api/familias/${familyId}/matriz`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, request: request(), selected, saveDefaults: action === 'generate' && saveDefaults }),
      })
      const json = await res.json()
      if (!res.ok) { toast.error(action === 'preview' ? 'Não foi possível pré-visualizar' : 'Não foi possível criar', { description: json.error }); return }
      if (action === 'preview') {
        setPlan(json)
        setSelected((json.kits as PlannedKit[]).filter(selectable).map((k) => k.signature))
        return
      }
      const results = json.results as Array<{ name: string; error: string | null }>
      const failed = results.filter((r) => r.error)
      if (failed.length) toast.error(`${failed.length} kit(s) com erro`, { description: failed.map((f) => `${f.name}: ${f.error}`).join(' · ') })
      if (results.length > failed.length) toast.success(`${results.length - failed.length} kit(s) criados ou completados`)
      setPlan(null)
      router.refresh()
    } catch {
      toast.error('Erro inesperado')
    } finally {
      setBusy(false)
    }
  }

  function addQuantity() {
    const n = Math.floor(Number(custom))
    if (n >= 2 && n <= 100 && !quantities.includes(n)) changed(setQuantities)([...quantities, n])
    setCustom('')
  }

  const setRecipe = (i: number, patch: Partial<Recipe>) => changed(setRecipes)(recipes.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="text-sm font-semibold">Criar kits</h2>
        <p className="text-xs text-text-muted">Kits não têm estoque próprio: a disponibilidade vem das peças físicas. A unidade (1 peça) usa o próprio produto.</p>
      </div>

      <Checks legend="Tamanhos" options={sizes} selected={sizeIds} onToggle={(id) => changed(setSizeIds)(toggle(sizeIds, id))} />

      <div className="flex flex-wrap items-end gap-3">
        <Checks legend="Quantidade de peças" options={allQuantities.map((n) => ({ id: n, name: String(n) }))} selected={quantities} onToggle={(n) => changed(setQuantities)(toggle(quantities, n))} />
        <input className="input-base w-20" inputMode="numeric" aria-label="Outra quantidade" placeholder="Outra" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <Button size="sm" variant="secondary" onClick={addQuantity} disabled={!custom}>Incluir</Button>
      </div>

      <div className="space-y-2 rounded-lg border border-border p-3">
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="accent-brand" checked={single} onChange={(e) => changed(setSingle)(e.target.checked)} />Kits de cor única</label>
        {single && <Checks legend="Cores" options={colors} selected={colorIds} onToggle={(id) => changed(setColorIds)(toggle(colorIds, id))} />}
      </div>

      <div className="space-y-2 rounded-lg border border-border p-3">
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="accent-brand" checked={mixed} onChange={(e) => changed(setMixed)(e.target.checked)} />Kits sortidos</label>
        {mixed && (
          <>
            <p className="text-xs text-text-muted">As cores com mais saldo saem primeiro, respeitando o mínimo de cores e o máximo por cor.</p>
            <Checks legend="Cores que NÃO entram" options={colors} selected={excluded} onToggle={(id) => changed(setExcluded)(toggle(excluded, id))} />
            {quantities.slice().sort((a, b) => a - b).map((n) => (
              <div key={n} className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                <span className="w-16 font-medium">{n} peças</span>
                <label className="flex items-center gap-1">mín. cores
                  <input className="input-base w-16" type="number" min={1} max={n} value={ruleFor(n).minColors} onChange={(e) => changed(setRules)({ ...rules, [n]: { ...ruleFor(n), minColors: Number(e.target.value) } })} />
                </label>
                <label className="flex items-center gap-1">máx. por cor
                  <input className="input-base w-16" type="number" min={1} max={n} value={ruleFor(n).maxPerColor} onChange={(e) => changed(setRules)({ ...rules, [n]: { ...ruleFor(n), maxPerColor: Number(e.target.value) } })} />
                </label>
              </div>
            ))}
            <label className="flex items-center gap-2 text-xs text-text-secondary">Estoque de segurança por cor
              <input className="input-base w-20" type="number" min={0} value={safety} onChange={(e) => changed(setSafety)(e.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              <input type="checkbox" className="accent-brand" checked={saveDefaults} onChange={(e) => setSaveDefaults(e.target.checked)} />
              Guardar estas regras como padrão
            </label>
          </>
        )}
      </div>

      <div className="space-y-2 rounded-lg border border-border p-3">
        <p className="text-sm font-medium">Composições fixas</p>
        {recipes.map((r, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <input className="input-base w-44" aria-label="Nome da composição" placeholder="Nome (ex.: Neutras)" value={r.label} maxLength={60} onChange={(e) => setRecipe(i, { label: e.target.value })} />
            {colors.map((c) => (
              <label key={c.id} className="flex items-center gap-1 text-xs text-text-secondary">{c.name}
                <input className="input-base w-14" type="number" min={0} value={r.quantities[c.id] ?? ''} onChange={(e) => setRecipe(i, { quantities: { ...r.quantities, [c.id]: e.target.value } })} />
              </label>
            ))}
            <span className="text-xs text-text-muted">{recipePieces(r)} peças</span>
            <button type="button" aria-label="Remover composição" className="p-1 text-text-muted hover:text-error" onClick={() => changed(setRecipes)(recipes.filter((_, j) => j !== i))}><X className="h-4 w-4" /></button>
          </div>
        ))}
        <Button size="sm" variant="secondary" onClick={() => changed(setRecipes)([...recipes, { label: '', quantities: {} }])}><Plus className="h-3.5 w-3.5" /> Composição fixa</Button>
      </div>

      {priced.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {priced.map((n) => (
            <label key={n} className="space-y-1 text-xs text-text-muted">Preço do kit {n}
              <input className="input-base block w-28" inputMode="decimal" placeholder="0,00" value={prices[String(n)] ?? ''} onChange={(e) => changed(setPrices)({ ...prices, [String(n)]: e.target.value })} />
            </label>
          ))}
        </div>
      )}

      <Button variant="secondary" loading={busy && !plan} disabled={busy} onClick={() => send('preview')}>Pré-visualizar</Button>

      {plan && (
        <div className="space-y-2">
          {plan.errors.map((e) => <p key={e} className="text-xs text-error">{e}</p>)}
          <ul className="divide-y divide-border rounded-lg border border-border">
            {plan.kits.map((k) => (
              <li key={k.signature} className="px-3 py-2 text-sm">
                <label className="flex flex-wrap items-center gap-2">
                  <input type="checkbox" className="accent-brand" disabled={!selectable(k)} checked={selected.includes(k.signature)}
                    onChange={() => setSelected((prev) => (prev.includes(k.signature) ? prev.filter((s) => s !== k.signature) : [...prev, k.signature]))} />
                  <span className="text-text-primary">{k.name}</span>
                  <span className="text-xs text-text-muted">{STATUS_LABEL[k.status]} · {k.variations.map((v) => v.size ?? 'Único').join(', ') || '—'} · {formatCurrency(k.price)}</span>
                </label>
                {k.skippedSizes.map((s) => <p key={s.size} className="pl-6 text-xs text-amber-700">{s.size}: {s.reason}</p>)}
                {k.warnings.map((w) => <p key={w} className="pl-6 text-xs text-amber-700">{w}</p>)}
              </li>
            ))}
            {plan.kits.length === 0 && <li className="px-3 py-2 text-xs text-text-muted">Nada a criar com essas marcações.</li>}
          </ul>
          <Button loading={busy} disabled={busy || plan.errors.length > 0 || selected.length === 0} onClick={() => send('generate')}>
            Criar {selected.length} kit{selected.length === 1 ? '' : 's'}
          </Button>
        </div>
      )}
    </Card>
  )
}
