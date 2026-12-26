'use client'

/**
 * Padrões reutilizáveis da família no Mercado Livre (catalog_profiles). Preenche
 * uma vez; o nível "Kit N" sobrescreve só o que for diferente, e a oferta ou a
 * variação ainda podem sobrescrever na tela da oferta.
 */
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { AttributeInput } from '@/components/channels/channel-listings-panel'
import { apiJson, errorMessage } from '@/lib/api/json'
import { DEFAULT_TITLE, mergeProfiles, type CatalogProfile } from '@/lib/catalog/offerPlanner'
import type { GroupPhoto } from '@/lib/channels/grouping'
import type { ChannelAttributeValue } from '@/lib/channels/types'
import type { MercadoLivrePublishForm } from '@/services/channels/mercadolivreChannel'
import type { CategorySuggestion } from '@/lib/integrations/mercadolivre/catalog'
import { SizeChartPicker } from '../anunciar/SizeChartPicker'
import { adaptToCategory, fillMissing } from '@/lib/channels/sizeRows'
import { KitGallery } from '../kits/[pieces]/KitGallery'
import { MainColorSelect } from '@/components/channels/main-color-select'

export type ProfileLevels = { family: CatalogProfile; byPieces: Record<number, CatalogProfile> }

// Logística e ausência de GTIN são atributos da categoria no canal; aparecem mesmo quando marcados como ocultos.
const ALWAYS = /^(SELLER_PACKAGE_|EMPTY_GTIN_REASON$)/
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function FamilyDefaults({ familyId, familyName, levels, pieces, sizes, photos, productId, colors, onSaved }: {
  familyId: number
  familyName: string
  levels: ProfileLevels
  pieces: number[]
  sizes: Array<{ sizeId: number; size: string }>
  photos: GroupPhoto[]
  productId: number | null
  colors: Array<{ id: string; name: string }>
  onSaved: (levels: ProfileLevels) => void
}) {
  const [level, setLevel] = useState(0)
  const effective = (n: number) => (n === 0 ? levels.family : mergeProfiles(levels.family, levels.byPieces[n]))
  const [draft, setDraft] = useState<CatalogProfile>(() => effective(0))
  const [form, setForm] = useState<MercadoLivrePublishForm | null>(null)
  const [query, setQuery] = useState(familyName)
  const [suggestions, setSuggestions] = useState<CategorySuggestion[]>([])
  const attributes = draft.common_attributes ?? []
  const set = (patch: Partial<CatalogProfile>) => setDraft((d) => ({ ...d, ...patch }))
  const setAttribute = (v: ChannelAttributeValue) => set({ common_attributes: [...attributes.filter((a) => a.id !== v.id), v] })

  useEffect(() => {
    if (!draft.category_id) return setForm(null)
    apiJson<MercadoLivrePublishForm>(`/api/integrations/mercadolivre/categories/${draft.category_id}`).then(setForm).catch((e) => toast.error(errorMessage(e)))
  }, [draft.category_id])

  const fields = form ? [...form.common_attributes, ...form.variation_attributes.filter((d) => !['COLOR', 'SIZE', 'GTIN'].includes(d.id))]
    .filter((d) => (d.id !== 'MAIN_COLOR' || attributes.some((a) => a.id === 'MAIN_COLOR' && (a.value_id || a.value_name))) && !['SELLER_SKU', 'PANTIES_NUMBER_BY_PACK', 'IS_KIT', form.size_grid?.grid_attribute_id, form.size_grid?.row_attribute_id].includes(d.id)
      && (d.required || d.new_required || d.conditional_required || !d.hidden || ALWAYS.test(d.id))).slice(0, 40) : []
  const mainColor = form?.variation_attributes.find((d) => d.id === 'MAIN_COLOR')
  const mainColorOf = (key: string) => draft.option_attributes?.[key]?.find((a) => a.id === 'MAIN_COLOR')
  const setMainColor = (key: string, v: ChannelAttributeValue) => set({ option_attributes: {
    ...draft.option_attributes,
    [key]: [...(draft.option_attributes?.[key] ?? []).filter((a) => a.id !== 'MAIN_COLOR'), ...(v.value_id ? [v] : [])],
  } })
  const required = fields.filter((d) => d.required || d.new_required)
  const missing = required.filter((d) => !attributes.some((a) => a.id === d.id && (a.value_id || a.value_name)))

  /** Mesma categoria: nada é apagado. Categoria nova: mantém o compatível e confirma o descarte. */
  async function chooseCategory(s: CategorySuggestion) {
    const suggested = s.suggested_attributes ?? []
    if (s.category_id === draft.category_id) return set({ domain_id: s.domain_id ?? draft.domain_id, common_attributes: fillMissing(attributes, suggested) })
    try {
      const next = await apiJson<MercadoLivrePublishForm>(`/api/integrations/mercadolivre/categories/${s.category_id}`)
      const { dropped, common_attributes, size_attributes } = adaptToCategory(draft, next, Boolean(s.domain_id) && s.domain_id === draft.domain_id)
      if (dropped.length && !window.confirm(`Ao trocar para "${s.category_name}", estas configurações serão descartadas: ${dropped.join(', ')}. Continuar?`)) return
      set({ category_id: s.category_id, domain_id: s.domain_id ?? null, common_attributes: fillMissing(common_attributes, suggested), size_attributes })
    } catch (e) { toast.error(errorMessage(e)) }
  }

  async function save() {
    // Num kit, grava só o que difere da família — o resto continua herdado.
    const base = level === 0 ? {} as CatalogProfile : levels.family
    const config: CatalogProfile = {
      category_id: draft.category_id === base.category_id ? null : draft.category_id ?? null,
      domain_id: draft.category_id === base.category_id ? null : draft.domain_id ?? null,
      common_attributes: level === 0 ? attributes : attributes.filter((a) => !same(a, base.common_attributes?.find((b) => b.id === a.id))),
      size_attributes: level === 0 ? draft.size_attributes ?? {} : Object.fromEntries(Object.entries(draft.size_attributes ?? {}).filter(([k, v]) => !same(v, base.size_attributes?.[k]))),
      option_attributes: level === 0 ? draft.option_attributes ?? {} : Object.fromEntries(Object.entries(draft.option_attributes ?? {}).filter(([k, v]) => !same(v, base.option_attributes?.[k]))),
      title_template: draft.title_template === base.title_template ? null : draft.title_template?.trim() || null,
      description_template: draft.description_template === base.description_template ? null : draft.description_template?.trim() || null,
      common_pictures: same(draft.common_pictures, base.common_pictures) ? [] : draft.common_pictures ?? [],
    }
    try {
      await apiJson(`/api/catalog/families/${familyId}/profile`, { method: 'PUT', body: JSON.stringify({ pieces: level, channel: 'mercadolivre', config }) })
      const stored = level === 0 ? levels.family : levels.byPieces[level]
      const saved = { ...stored, ...config }
      onSaved(level === 0 ? { ...levels, family: saved } : { ...levels, byPieces: { ...levels.byPieces, [level]: saved } })
      toast.success(level === 0 ? 'Padrões da família salvos.' : `Ajustes do Kit ${level} salvos.`)
    } catch (e) { toast.error(errorMessage(e)) }
  }

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">2. Padrões no Mercado Livre (preencha uma vez)</h2>
        <label className="ml-auto text-xs text-text-muted">Valem para{' '}
          <select className="input-base h-8 !w-auto text-sm" aria-label="Nível dos padrões" value={level}
            onChange={(e) => { const n = Number(e.target.value); setLevel(n); setDraft(effective(n)) }}>
            <option value={0}>Toda a família</option>
            {pieces.filter((n) => n > 1).map((n) => <option key={n} value={n}>Somente Kit {n}</option>)}
          </select>
        </label>
      </div>
      <p className="text-xs text-text-muted">Preços por tipo de anúncio e fotos por cor de cada kit ficam na tela do kit. GTIN é único por variação e se informa na oferta; aqui vai o motivo de ausência, quando a categoria permitir.</p>
      <div className="flex gap-2">
        <input className="input-base h-9 text-sm" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar categoria" />
        <Button size="sm" variant="secondary" onClick={() => apiJson<{ suggestions: CategorySuggestion[] }>(`/api/integrations/mercadolivre/categories/search?q=${encodeURIComponent(query)}`).then((r) => setSuggestions(r.suggestions)).catch((e) => toast.error(errorMessage(e)))}>Sugerir categoria</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {suggestions.map((s) => (
          <button key={s.category_id} type="button" className={`rounded-lg border px-3 py-1.5 text-xs ${draft.category_id === s.category_id ? 'border-brand text-brand' : 'border-border'}`}
            onClick={() => chooseCategory(s)}>{s.category_name} ({s.category_id})</button>
        ))}
      </div>
      {draft.category_id && <p className="text-xs text-text-muted">Categoria: {form ? form.category.path.map((p) => p.name).join(' › ') : draft.category_id}</p>}
      {fields.length > 0 && (
        <>
          <p className="text-xs font-semibold uppercase text-text-muted">Atributos (marca, modelo, material, embalagem e demais da categoria)</p>
          {missing.length > 0 && <p className="text-xs text-warning">Obrigatórios ainda vazios: {missing.map((d) => d.name).join(', ')}.</p>}
          <div className="grid gap-3 sm:grid-cols-3">
            {fields.map((def) => <AttributeInput key={def.id} def={def} value={attributes.find((a) => a.id === def.id)} onChange={setAttribute} />)}
          </div>
        </>
      )}
      {mainColor && colors.length > 0 && (
        <>
          <p className="text-xs font-semibold uppercase text-text-muted">Cor principal no Mercado Livre, por cor do cadastro</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {colors.map((c) => <MainColorSelect key={c.id} label={c.name} color={c.name} values={mainColor.values} value={mainColorOf(c.id)} onChange={(v) => setMainColor(c.id, v)} />)}
          </div>
        </>
      )}
      {form?.size_grid && (
        <SizeChartPicker key={`${level}-${draft.category_id}`} domainId={draft.domain_id ?? null} grid={form.size_grid} productName={familyName} sizes={sizes}
          commonAttributes={attributes} sizeAttributes={draft.size_attributes ?? {}} onChange={set} />
      )}
      <label className="block text-xs text-text-muted">Modelo de título — {'{kit} {familia} {composicao} {cor} {marca} {material} {tamanhos}'}
        <input className="input-base mt-0.5 h-9 text-sm" maxLength={160} placeholder={DEFAULT_TITLE} value={draft.title_template ?? ''} onChange={(e) => set({ title_template: e.target.value })} />
      </label>
      <label className="block text-xs text-text-muted">Modelo de descrição
        <textarea className="input-base mt-0.5 min-h-[72px] text-sm" value={draft.description_template ?? ''} onChange={(e) => set({ description_template: e.target.value })} />
      </label>
      {productId && <KitGallery title="Fotos padrão (vão depois das fotos de cada cor)" productId={productId} photos={photos} selected={draft.common_pictures ?? []} onChange={(ids) => set({ common_pictures: ids })} />}
      <Button size="sm" onClick={save}>{level === 0 ? 'Salvar padrões da família' : `Salvar ajustes do Kit ${level}`}</Button>
    </Card>
  )
}
