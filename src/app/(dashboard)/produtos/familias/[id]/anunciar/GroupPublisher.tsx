'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { AttributeInput } from '@/components/channels/channel-listings-panel'
import { SizeChartPicker } from './SizeChartPicker'
import { MainColorSelect } from '@/components/channels/main-color-select'
import { adaptToCategory, fillMissing } from '@/lib/channels/sizeRows'
import { mergeProfiles, type CatalogProfile } from '@/lib/catalog/offerPlanner'
import { ProductMediaManager } from '@/app/(dashboard)/produtos/_components/product-media'
import { formatCurrency } from '@/lib/utils/currency'
import { emptyConfig, inModality, itemReadiness, type GroupCandidate, type GroupConfig, type GroupMode, type GroupModality, type GroupPhoto, type GroupingState } from '@/lib/channels/grouping'
import type { GroupView } from '@/services/channels/listingGroups.service'
import type { MercadoLivrePublishForm } from '@/services/channels/mercadolivreChannel'
import type { CategorySuggestion } from '@/lib/integrations/mercadolivre/catalog'
import type { ChannelAttributeValue } from '@/lib/channels/types'

interface Options {
  family: { id: number; name: string }
  candidates: GroupCandidate[]
  photos: GroupPhoto[]
  connection: { state: string; nickname: string | null; is_test_user: boolean }
}
interface Summary { id: number; name: string; modality: GroupModality; pieces: number; mode: GroupMode }

const MODALITY: Record<GroupModality, string> = { unit: 'Unidade', single_color: 'Kit de cor única', fixed: 'Kit fixo (composição definida)', mixed: 'Kit sortido', combined: 'Todas as composições (cor única, fixo e sortido)' }
const GROUPING: Record<GroupingState, { label: string; variant: 'success' | 'warning' | 'error' | 'default' }> = {
  not_published: { label: 'não publicado', variant: 'default' },
  partial: { label: 'publicação parcial', variant: 'warning' },
  confirmed: { label: 'agrupado (confirmado pelo canal)', variant: 'success' },
  unconfirmed: { label: 'publicado, agrupamento não confirmado', variant: 'warning' },
  divergent: { label: 'canal NÃO agrupou', variant: 'error' },
}
const READINESS = {
  published: { label: 'publicado', variant: 'default' },
  publishing: { label: 'publicando', variant: 'default' },
  blocked: { label: 'com pendências', variant: 'error' },
  ready: { label: 'apta para publicar', variant: 'success' },
} as const

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? `Erro ${res.status}`)
  return json as T
}
const message = (e: unknown) => (e instanceof Error ? e.message : 'Falha inesperada.')
const uniq = <T,>(list: T[], key: (x: T) => unknown) => [...new Map(list.map((x) => [key(x), x])).values()]
const toggle = <T,>(list: T[], item: T): T[] => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item])
const money = (raw: string) => { const n = Number(raw.replace(',', '.')); return raw.trim() && n > 0 ? n : null }

/** Galeria para escolher e ordenar fotos já cadastradas (nada é copiado). */
export function PhotoPicker({ photos, selected, onChange, first }: { photos: GroupPhoto[]; selected: string[]; onChange: (ids: string[]) => void; first?: string }) {
  const library = uniq(photos, (p) => p.publicId).sort((a, b) => Number(b.optionKey === first) - Number(a.optionKey === first))
  if (!library.length) return <p className="text-xs text-warning">Nenhuma foto cadastrada nesta família.</p>
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {library.map((p) => {
        const n = selected.indexOf(p.publicId)
        return (
          <button key={p.publicId} type="button" onClick={() => onChange(toggle(selected, p.publicId))}
            className={`w-24 shrink-0 rounded-lg border p-1 text-left ${n >= 0 ? 'border-brand bg-brand/10' : 'border-border'}`} aria-pressed={n >= 0}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt={p.label} className="h-20 w-full rounded object-cover" />
            <span className={`block truncate text-[11px] ${p.kind === 'unit' ? 'text-warning' : 'text-text-muted'}`}>{p.label}</span>
            {n >= 0 && <span className="text-[11px] font-semibold text-brand">{n === 0 ? '1ª (principal)' : `${n + 1}ª`}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function GroupPublisher({ familyId, initialGroupId = null, defaults }: {
  familyId: number; initialGroupId?: number | null
  /** Padrões salvos da família/quantidade: a oferta nova já nasce preenchida. */
  defaults?: { family: CatalogProfile; byPieces: Record<number, CatalogProfile> }
}) {
  const opened = useRef(false)
  const [options, setOptions] = useState<Options | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [groups, setGroups] = useState<Summary[]>([])
  const [groupId, setGroupId] = useState<number | null>(null)
  const [view, setView] = useState<GroupView | null>(null)

  const [name, setName] = useState('')
  const [pieces, setPieces] = useState(0)
  const [modality, setModality] = useState<GroupModality>('single_color')
  const [mode, setMode] = useState<GroupMode>('grouped')
  const [config, setConfig] = useState<GroupConfig>(emptyConfig())
  const [dirty, setDirty] = useState(true)

  const [query, setQuery] = useState('')
  const [suggestions, setSuggestions] = useState<CategorySuggestion[]>([])
  const [form, setForm] = useState<MercadoLivrePublishForm | null>(null)
  const [listingTypes, setListingTypes] = useState<Array<{ id: string; name: string }>>([])
  const [uploadFor, setUploadFor] = useState<number | null>(null)

  const [busy, setBusy] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)

  const loadOptions = useCallback(async () => {
    try {
      const [o, g] = await Promise.all([
        api<Options>(`/api/channels/groups/options?family_id=${familyId}`),
        api<{ groups: Summary[] }>(`/api/channels/groups?family_id=${familyId}`),
      ])
      setOptions(o)
      setGroups(g.groups)
      setQuery((q) => q || o.family.name)
      setPieces((p) => p || [...new Set(o.candidates.map((c) => c.pieces))].sort((a, b) => a - b).find((n) => n > 1) || 1)
    } catch (e) {
      setLoadError(message(e))
    }
  }, [familyId])
  useEffect(() => { loadOptions() }, [loadOptions])
  // Atalho da central de anúncios: ?oferta=<id> abre a oferta direto.
  useEffect(() => {
    const target = groups.find((g) => g.id === initialGroupId)
    if (target && !opened.current) { opened.current = true; open(target) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, initialGroupId])

  // Oferta nova nasce com os padrões da família (e os do Kit N por cima).
  useEffect(() => {
    if (!defaults || !options || !pieces || groupId) return
    const p = mergeProfiles(defaults.family, defaults.byPieces[pieces])
    if (!p.category_id) return
    setConfig((c) => (c.category_id ? c : {
      ...c, category_id: p.category_id!, domain_id: p.domain_id ?? null, common_attributes: p.common_attributes ?? [],
      size_attributes: p.size_attributes ?? {}, common_pictures: p.common_pictures ?? [], keep_own_pictures: true, option_pictures: p.option_pictures ?? {},
      description: p.description_template && !/\{\w+\}/.test(p.description_template) ? p.description_template : c.description,
    }))
    loadCategory(p.category_id, options.candidates.find((x) => x.pieces === pieces)?.productId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, pieces, groupId])

  const change = (patch: Partial<GroupConfig>) => { setConfig((c) => ({ ...c, ...patch })); setDirty(true); setConfirmed(false) }

  if (loadError) return <Card className="p-5 text-sm text-error">{loadError}</Card>
  if (!options) return <p className="text-sm text-text-muted">Carregando…</p>

  const piecesList = [...new Set(options.candidates.map((c) => c.pieces))].sort((a, b) => a - b)
  const kinds = [...new Set(options.candidates.filter((c) => c.pieces === pieces).map((c) => c.modality))]
  const modalities: GroupModality[] = kinds.length > 1 ? [...kinds, 'combined'] : kinds
  const activeModality = modalities.includes(modality) ? modality : modalities[0] ?? 'unit'
  const pool = options.candidates.filter((c) => c.pieces === pieces && inModality(c, activeModality))
  const optionList = uniq(pool, (c) => c.optionKey)
  const sizeList = uniq(pool.filter((c) => c.sizeId != null), (c) => c.sizeId)
  const published = view?.items.some((i) => i.state === 'published') ?? false
  const grid = form?.size_grid ?? null
  const chosenOptions = optionList.filter((o) => config.option_keys.includes(o.optionKey))
  const chosenSizes = sizeList.filter((s) => config.size_ids.includes(s.sizeId!))
  const combos = pool.filter((c) => config.option_keys.includes(c.optionKey) && config.size_ids.includes(c.sizeId ?? -1)).length

  const commonDefs = form
    ? [...form.common_attributes, ...form.variation_attributes.filter((d) => !['COLOR', 'SIZE', 'GTIN'].includes(d.id))]
      .filter((d) => !['SELLER_SKU', 'PANTIES_NUMBER_BY_PACK', 'IS_KIT'].includes(d.id)
        // Cor principal é por cor (abaixo); só aparece aqui se já houver um valor comum a remover.
        && (d.id !== 'MAIN_COLOR' || config.common_attributes.some((a) => a.id === 'MAIN_COLOR' && (a.value_id || a.value_name))) && (d.required || d.new_required || d.conditional_required || !d.hidden)).slice(0, 40)
    : []
  const defOf = (id: string) => form?.variation_attributes.find((d) => d.id === id)
  const valueOf = (list: ChannelAttributeValue[] | undefined, id: string) => list?.find((a) => a.id === id)
  const withValue = (list: ChannelAttributeValue[] | undefined, v: ChannelAttributeValue) => [...(list ?? []).filter((a) => a.id !== v.id), v]

  function reset(nextPieces = pieces) {
    setGroupId(null); setView(null); setName(''); setPieces(nextPieces); setConfig(emptyConfig())
    setForm(null); setSuggestions([]); setDirty(true); setConfirmed(false)
  }

  async function searchCategory() {
    try {
      const r = await api<{ suggestions: CategorySuggestion[] }>(`/api/integrations/mercadolivre/categories/search?q=${encodeURIComponent(query)}`)
      setSuggestions(r.suggestions)
    } catch (e) { toast.error(message(e)) }
  }

  /** Mesma categoria: nada é apagado. Categoria nova: mantém o compatível e confirma o descarte. */
  async function chooseCategory(s: CategorySuggestion) {
    const suggested = s.suggested_attributes ?? []
    if (s.category_id === config.category_id) {
      change({ domain_id: s.domain_id ?? config.domain_id, common_attributes: fillMissing(config.common_attributes, suggested) })
      if (!form) await loadCategory(s.category_id, pool[0]?.productId)
      return
    }
    try {
      const next = await api<MercadoLivrePublishForm>(`/api/integrations/mercadolivre/categories/${s.category_id}${pool[0] ? `?product_id=${pool[0].productId}` : ''}`)
      const { dropped, ...kept } = adaptToCategory(config, next, Boolean(s.domain_id) && s.domain_id === config.domain_id)
      if (dropped.length && !window.confirm(`Ao trocar para "${s.category_name}", estas configurações serão descartadas: ${dropped.join(', ')}. Continuar?`)) return
      change({ ...kept, category_id: s.category_id, domain_id: s.domain_id ?? null, common_attributes: fillMissing(kept.common_attributes, suggested) })
      await loadCategory(s.category_id, pool[0]?.productId)
    } catch (e) { toast.error(message(e)) }
  }

  async function loadCategory(categoryId: string, productId: number | undefined) {
    try {
      const [f, t] = await Promise.all([
        api<MercadoLivrePublishForm>(`/api/integrations/mercadolivre/categories/${categoryId}${productId ? `?product_id=${productId}` : ''}`),
        api<{ listing_types: Array<{ id: string; name: string }> }>(`/api/integrations/mercadolivre/listing-types?category_id=${categoryId}`).catch(() => ({ listing_types: [] })),
      ])
      setForm(f); setListingTypes(t.listing_types)
    } catch (e) { toast.error(message(e)); setForm(null) }
  }

  async function open(g: Summary) {
    reset(g.pieces)
    setBusy('open')
    try {
      const v = await api<GroupView>(`/api/channels/groups/${g.id}`)
      setGroupId(g.id); setView(v); setName(v.group.name); setModality(v.group.modality); setMode(v.group.mode); setConfig(v.group.config); setDirty(false)
      if (v.group.config.category_id) await loadCategory(v.group.config.category_id, v.items[0]?.productId)
    } catch (e) { toast.error(message(e)) } finally { setBusy(null) }
  }

  async function save() {
    setBusy('save')
    try {
      const body = JSON.stringify({
        family_id: familyId, name: name.trim() || `${MODALITY[activeModality]} ${pieces} · ${config.family_name}`.slice(0, 120),
        modality: activeModality, pieces, mode: activeModality === 'mixed' ? 'grouped' : mode, config,
      })
      const { id } = await api<{ id: number }>(groupId ? `/api/channels/groups/${groupId}` : '/api/channels/groups', { method: groupId ? 'PUT' : 'POST', body })
      setGroupId(id)
      setView(await api<GroupView>(`/api/channels/groups/${id}`))
      setDirty(false); setConfirmed(false)
      setGroups((await api<{ groups: Summary[] }>(`/api/channels/groups?family_id=${familyId}`)).groups)
    } catch (e) { toast.error('Não foi possível salvar', { description: message(e) }) } finally { setBusy(null) }
  }

  const offerBlocked = Boolean(view?.errors.length)
  const ready = view?.items.filter((i) => itemReadiness(i, false) === 'ready') ?? []
  const blocked = view?.items.filter((i) => itemReadiness(i, offerBlocked) === 'blocked').length ?? 0

  async function publish() {
    if (!groupId) return
    const ids = ready.map((i) => i.id)
    try {
      for (let i = 0; i < ids.length; i += 3) {
        setBusy(`Publicando ${Math.min(i + 3, ids.length)} de ${ids.length}…`)
        const r = await api<{ stopped: boolean }>(`/api/channels/groups/${groupId}/publish`, { method: 'POST', body: JSON.stringify({ confirm: true, item_ids: ids.slice(i, i + 3) }) })
        setView(await api<GroupView>(`/api/channels/groups/${groupId}`))
        if (r.stopped) { toast.error('Publicação interrompida: veja o erro nas combinações. Pode repetir depois.'); break }
      }
    } catch (e) {
      toast.error('Publicação interrompida', { description: `${message(e)} Repetir é seguro: o que já foi criado não é publicado de novo.` })
    } finally {
      setBusy(null); setConfirmed(false)
      api<GroupView>(`/api/channels/groups/${groupId}`).then(setView).catch(() => {})
    }
  }

  async function verify() {
    setBusy('verify')
    try { setView(await api<GroupView>(`/api/channels/groups/${groupId}/verify`, { method: 'POST' })) }
    catch (e) { toast.error(message(e)) } finally { setBusy(null) }
  }

  async function remove() {
    try {
      await api(`/api/channels/groups/${groupId}`, { method: 'DELETE' })
      setGroups((g) => g.filter((x) => x.id !== groupId)); reset()
    } catch (e) { toast.error(message(e)) }
  }

  async function saveAsDefault() {
    const stored = defaults?.family.category_id
    if (stored && stored !== config.category_id && !window.confirm(`O padrão da família usa a categoria ${stored}. Trocar para ${config.category_id} descarta a tabela de medidas e os atributos por tamanho salvos. Continuar?`)) return
    try {
      // Só os tamanhos desta oferta são enviados; os demais do padrão ficam como estão.
      const edited = Object.fromEntries(Object.entries(config.size_attributes).filter(([k]) => config.size_ids.includes(Number(k))))
      const r = await api<{ removed_rows: number }>(`/api/catalog/families/${familyId}/profile`, { method: 'PUT', body: JSON.stringify({ pieces: 0, channel: 'mercadolivre', preserve_sizes: true, config: {
        category_id: config.category_id, domain_id: config.domain_id, common_attributes: config.common_attributes, size_attributes: edited,
      } }) })
      toast.success('Categoria, atributos e tabela de medidas viraram o padrão da família.')
      if (r.removed_rows) toast.warning(`${r.removed_rows} tamanho(s) do padrão tinham linha de outra tabela: a linha foi removida. Confira nos padrões da família.`)
    } catch (e) { toast.error(message(e)) }
  }

  const heading = (t: string) => <h2 className="text-sm font-semibold">{t}</h2>
  const label = 'block text-xs text-text-muted'
  const input = 'input-base mt-0.5 h-9 text-sm'

  return (
    <div className="space-y-4">
      <Card className="space-y-2 p-4">
        <p className="text-sm">
          Canal: <strong>Mercado Livre</strong>{' '}
          {options.connection.state === 'connected'
            ? <>· conta <strong>{options.connection.nickname}</strong>{options.connection.is_test_user ? ' (TEST)' : ' (conta real)'}</>
            : <Link href="/configuracoes/mercadolivre" className="text-brand hover:underline">· conectar conta</Link>}
        </p>
        {groups.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-text-muted">Agrupamentos salvos:</span>
            {groups.map((g) => (
              <button key={g.id} type="button" onClick={() => open(g)} className={`rounded-lg border px-3 py-1.5 ${g.id === groupId ? 'border-brand text-brand' : 'border-border hover:bg-bg-overlay'}`}>{g.name}</button>
            ))}
            <button type="button" onClick={() => reset()} className="text-brand hover:underline">+ novo</button>
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-4">
        {heading('1. O que anunciar')}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}>Peças por anúncio
            <select className={input} value={pieces} disabled={published} onChange={(e) => reset(Number(e.target.value))}>
              {piecesList.map((n) => <option key={n} value={n}>{n === 1 ? '1 (unidade)' : `Kit ${n}`}</option>)}
            </select>
          </label>
          <label className={label}>Modalidade
            <select className={input} value={activeModality} disabled={published} onChange={(e) => { setModality(e.target.value as GroupModality); change({ option_keys: [], size_ids: [] }) }}>
              {modalities.map((m) => <option key={m} value={m}>{MODALITY[m]}</option>)}
            </select>
          </label>
          <label className={label}>Forma de agrupar
            <select className={input} value={activeModality === 'mixed' ? 'grouped' : mode} disabled={published || activeModality === 'mixed'} onChange={(e) => { setMode(e.target.value as GroupMode); setDirty(true) }}>
              <option value="grouped">Uma oferta com todas as opções e tamanhos</option>
              <option value="by_option">{activeModality === 'fixed' || activeModality === 'mixed' ? 'Separada por composição' : 'Separada por cor (tamanhos juntos)'}</option>
            </select>
          </label>
        </div>
        <div className="space-y-1 text-sm">
          <p className="text-xs text-text-muted">
            {activeModality === 'fixed' || activeModality === 'mixed' ? 'Composições' : 'Cores'}{' '}
            <button type="button" className="text-brand hover:underline" onClick={() => change({ option_keys: optionList.map((o) => o.optionKey), size_ids: sizeList.map((s) => s.sizeId!) })}>selecionar tudo</button>
          </p>
          <div className="flex flex-wrap gap-3">
            {optionList.map((o) => (
              <label key={o.optionKey} className="flex items-center gap-1.5">
                <input type="checkbox" checked={config.option_keys.includes(o.optionKey)} onChange={() => change({ option_keys: toggle(config.option_keys, o.optionKey) })} />{o.optionLabel}
              </label>
            ))}
          </div>
          <p className="pt-1 text-xs text-text-muted">Tamanhos</p>
          <div className="flex flex-wrap gap-3">
            {sizeList.map((s) => (
              <label key={s.sizeId} className="flex items-center gap-1.5">
                <input type="checkbox" checked={config.size_ids.includes(s.sizeId!)} onChange={() => change({ size_ids: toggle(config.size_ids, s.sizeId!) })} />{s.size}
              </label>
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-xs text-text-muted">
            <input type="checkbox" checked={Boolean(config.allow_duplicate)} onChange={(e) => change({ allow_duplicate: e.target.checked })} />
            Permitir duplicado (variação já anunciada em outra oferta do mesmo tipo; o canal pode recusar)
          </label>
          <p className="pt-1 text-xs text-text-muted">{combos} combinação(ões) de produtos já cadastrados.</p>
        </div>
      </Card>

      <Card className="space-y-3 p-4">
        {heading('2. Oferta comercial (informada uma vez)')}
        <div className="flex gap-2">
          <input className="input-base h-9 text-sm" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar categoria" />
          <Button size="sm" variant="secondary" onClick={searchCategory}>Sugerir categoria</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {suggestions.map((s) => (
            <button key={s.category_id} type="button" className={`rounded-lg border px-3 py-1.5 text-xs ${config.category_id === s.category_id ? 'border-brand text-brand' : 'border-border'}`}
              onClick={() => chooseCategory(s)}>
              {s.category_name} ({s.category_id})
            </button>
          ))}
        </div>
        {config.category_id && <p className="text-xs text-text-muted">{form ? form.category.path.map((p) => p.name).join(' › ') : config.category_id}</p>}
        {config.category_id && <button type="button" className="text-xs text-brand hover:underline" onClick={saveAsDefault}>Salvar categoria, atributos e tabela como padrão da família</button>}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}>Nome no canal, sem cor nem tamanho *
            <input className={input} maxLength={form?.category.max_title_length ?? 60} placeholder={`Kit ${pieces} ${options.family.name}`} value={config.family_name} onChange={(e) => change({ family_name: e.target.value })} />
          </label>
          <label className={label}>Nome interno do agrupamento
            <input className={input} maxLength={120} value={name} onChange={(e) => { setName(e.target.value); setDirty(true) }} />
          </label>
          <label className={label}>Tipo de anúncio
            <select className={input} value={config.listing_type_id} disabled={published} onChange={(e) => change({ listing_type_id: e.target.value })}>
              {!listingTypes.some((t) => t.id === config.listing_type_id) && <option value={config.listing_type_id}>{config.listing_type_id}</option>}
              {listingTypes.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.id})</option>)}
            </select>
          </label>
          <label className={label}>Preço no canal (vazio = preço de cada produto)
            <input className={input} inputMode="decimal" defaultValue={config.price ?? ''} key={`price-${groupId}`} onChange={(e) => change({ price: money(e.target.value) })} />
          </label>
          <label className={label}>Teto de quantidade anunciada (opcional)
            <input className={input} inputMode="numeric" value={config.max_quantity ?? ''} onChange={(e) => change({ max_quantity: Number(e.target.value.replace(/\D/g, '')) || null })} />
            <span>Limite comercial. Não impede venda simultânea em outro canal.</span>
          </label>
          <label className={label}>Identificador da oferta (opcional)
            <input className={input} maxLength={60} disabled={published} value={config.offer_key ?? ''} onChange={(e) => change({ offer_key: e.target.value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || null })} />
          </label>
        </div>
        {mode === 'by_option' && activeModality !== 'mixed' && (
          <div className="grid gap-3 sm:grid-cols-3">
            {chosenOptions.map((o) => (
              <label key={o.optionKey} className={label}>Nome do anúncio · {o.optionLabel}
                <input className={input} placeholder={`${config.family_name} ${o.optionLabel}`.trim()} value={config.partition_names[o.optionKey] ?? ''} onChange={(e) => change({ partition_names: { ...config.partition_names, [o.optionKey]: e.target.value } })} />
              </label>
            ))}
          </div>
        )}
        <label className={label}>Descrição
          <textarea className="input-base mt-0.5 min-h-20 text-sm" value={config.description ?? ''} onChange={(e) => change({ description: e.target.value || null })} />
        </label>
        {form && (
          <>
            <p className="text-xs font-semibold uppercase text-text-muted">Atributos iguais para todas as combinações (inclua aqui as medidas de embalagem, se a categoria pedir)</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {commonDefs.map((d) => <AttributeInput key={d.id} def={d} value={valueOf(config.common_attributes, d.id)} onChange={(v) => change({ common_attributes: withValue(config.common_attributes, v) })} />)}
            </div>
            {defOf('COLOR') && activeModality !== 'mixed' && (
              <div className="grid gap-3 sm:grid-cols-3">
                {chosenOptions.map((o) => (
                  <div key={o.optionKey}>
                    <AttributeInput def={{ ...defOf('COLOR')!, name: `Cor no canal · ${o.optionLabel}`, required: false, new_required: false }}
                      value={valueOf(config.option_attributes[o.optionKey], 'COLOR')}
                      onChange={(v) => change({ option_attributes: { ...config.option_attributes, [o.optionKey]: withValue(config.option_attributes[o.optionKey], v) } })} />
                    <p className="text-[11px] text-text-muted">Vazio = {o.color ?? 'sem cor no cadastro'}</p>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {defOf('MAIN_COLOR') && activeModality !== 'mixed' && (
          <div className="grid gap-3 sm:grid-cols-3">
            {chosenOptions.map((o) => (
              <MainColorSelect key={o.optionKey} label={`Cor principal · ${o.optionLabel}`} color={o.color} values={defOf('MAIN_COLOR')!.values}
                value={valueOf(config.option_attributes[o.optionKey], 'MAIN_COLOR')}
                onChange={(v) => change({ option_attributes: { ...config.option_attributes, [o.optionKey]: withValue(config.option_attributes[o.optionKey], v) } })} />
            ))}
          </div>
        )}
        {grid && (
          <SizeChartPicker key={`${groupId ?? 'new'}-${config.category_id}`} domainId={config.domain_id} grid={grid} productName={config.family_name || options.family.name}
            sizes={chosenSizes.map((x) => ({ sizeId: x.sizeId!, size: x.size! }))} commonAttributes={config.common_attributes} sizeAttributes={config.size_attributes} onChange={change} />
        )}
      </Card>

      <Card className="space-y-3 p-4">
        {heading('3. Fotos')}
        <p className="text-xs text-text-muted">Sem seleção, cada combinação usa as fotos cadastradas no próprio produto/kit. Clique na ordem desejada; a primeira é a principal. Nada é copiado.</p>
        {chosenOptions.map((o) => (
          <div key={o.optionKey} className="space-y-1">
            <p className="text-sm">{o.optionLabel}{' '}
              <button type="button" className="text-xs text-brand hover:underline" onClick={() => setUploadFor(uploadFor === o.productId ? null : o.productId)}>
                {uploadFor === o.productId ? 'fechar envio' : 'enviar foto deste item'}
              </button>
            </p>
            {uploadFor === o.productId && (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <ProductMediaManager productId={o.productId} />
                <Button size="sm" variant="secondary" onClick={() => loadOptions()}>Atualizar galeria</Button>
              </div>
            )}
            <PhotoPicker photos={options.photos} first={o.optionKey} selected={config.option_pictures[o.optionKey] ?? []} onChange={(ids) => change({ option_pictures: { ...config.option_pictures, [o.optionKey]: ids } })} />
          </div>
        ))}
        <p className="text-sm">Fotos comuns (vão depois das fotos de cada opção)</p>
        <PhotoPicker photos={options.photos} selected={config.common_pictures} onChange={(ids) => change({ common_pictures: ids })} />
        {pieces > 1 && (
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={config.allow_unit_main_photo} onChange={(e) => change({ allow_unit_main_photo: e.target.checked })} />
            Permitir foto de UNIDADE como principal. Só marque se a imagem e o anúncio deixam claro que são {pieces} peças.
          </label>
        )}
      </Card>

      <div className="flex justify-end gap-2">
        {groupId && !published && <Button variant="secondary" onClick={remove}>Excluir rascunho</Button>}
        <Button onClick={save} loading={busy === 'save'} disabled={busy != null || combos === 0 || !config.family_name.trim()}>Salvar e pré-visualizar</Button>
      </div>

      {view && (
        <Card className="space-y-3 p-4">
          {heading('4. Pré-visualização e publicação')}
          {dirty && <p className="text-xs text-warning">Há alterações não salvas. Salve para atualizar a pré-visualização.</p>}
          {!dirty && blocked > 0 && <p className="text-sm text-error">{blocked} combinação(ões) com pendências atuais: corrija antes de publicar.</p>}
          {!dirty && blocked === 0 && ready.length > 0 && <p className="rounded-lg bg-success/10 px-3 py-2 text-sm text-success">Oferta apta para publicação: {ready.length} combinação(ões) sem pendências.</p>}
          {view.errors.map((e) => <p key={e} className="rounded-lg bg-error/10 px-3 py-2 text-xs text-error">{e}</p>)}
          {view.warnings.map((w) => <p key={w} className="text-xs text-warning">{w}</p>)}
          {view.missing.length > 0 && <p className="text-xs text-warning">Sem produto/kit cadastrado (não serão publicadas): {view.missing.join('; ')}.</p>}
          <div className="flex flex-wrap gap-2 text-xs">
            {view.partitions.map((p) => (
              <span key={p.key} className="rounded-lg border border-border px-2 py-1">
                {p.familyName} · {p.published}/{p.total} <Badge variant={GROUPING[p.state].variant}>{GROUPING[p.state].label}</Badge>
              </span>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-text-muted">
                <th className="py-2 pr-3">Combinação</th><th className="pr-3">Fotos</th><th className="pr-3 text-right">Preço</th><th className="pr-3 text-right">Qtd</th><th>Situação</th>
              </tr></thead>
              <tbody>
                {view.items.map((i) => (
                  <tr key={i.id} className="border-t border-border align-top">
                    <td className="py-2 pr-3">
                      <Link href={`/produtos/${i.productId}`} className="hover:underline">{i.optionLabel} · {i.size ?? '—'}</Link>
                      <span className="block font-mono text-[11px] text-text-muted">{i.sku}</span>
                    </td>
                    <td className="pr-3">
                      <div className="flex gap-1">
                        {i.pictures.slice(0, 3).map((p) => (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img key={p.url} src={p.url} alt={p.kind === 'unit' ? 'foto de unidade' : 'foto do kit'} title={p.kind === 'unit' ? 'unidade' : 'kit'} className="h-10 w-10 rounded object-cover" />
                        ))}
                        {i.pictures.length === 0 && <span className="text-xs text-warning">sem foto</span>}
                      </div>
                    </td>
                    <td className="pr-3 text-right">
                      {i.state === 'published' ? (i.price != null ? formatCurrency(i.price) : '—') : (
                        <input className="input-base h-8 w-24 text-right text-sm" inputMode="decimal" key={`${groupId}-${i.variationId}`}
                          defaultValue={config.item_prices[String(i.variationId)] ?? ''} placeholder={i.price?.toFixed(2)} aria-label={`Preço ${i.optionLabel} ${i.size}`}
                          onChange={(e) => {
                            const prices = { ...config.item_prices }; const v = money(e.target.value)
                            if (v) prices[String(i.variationId)] = v; else delete prices[String(i.variationId)]
                            change({ item_prices: prices })
                          }} />
                      )}
                    </td>
                    <td className="pr-3 text-right tabular-nums">{i.quantity}{i.quantity !== i.available && <span className="block text-[11px] text-text-muted">de {i.available}</span>}</td>
                    <td className="text-xs">
                      <Badge variant={READINESS[itemReadiness(i, offerBlocked)].variant}>{READINESS[itemReadiness(i, offerBlocked)].label}</Badge>
                      {i.permalink && <> · <a href={i.permalink} target="_blank" rel="noreferrer" className="text-brand hover:underline">{i.externalListingId}</a></>}
                      {i.blockers.map((b) => <span key={b} className="block text-error">{b}</span>)}
                      {i.warnings.map((w) => <span key={w} className="block text-warning">{w}</span>)}
                      {i.error && (
                        <span className="mt-1 block border-l-2 border-border pl-2 text-text-muted">
                          <span className="font-medium">Última tentativa (histórico):</span> {i.error}
                        </span>
                      )}
                      {i.state !== 'published' && ['GTIN', 'COLOR', 'MAIN_COLOR', 'SIZE'].filter((id) => defOf(id)).length > 0 && (
                        <details>
                          <summary className="cursor-pointer text-text-muted">ajustar atributos</summary>
                          <div className="grid gap-2 sm:grid-cols-3">
                            {['COLOR', 'MAIN_COLOR', 'SIZE', 'GTIN'].map((id) => defOf(id)).filter(Boolean).map((d) => (
                              <AttributeInput key={d!.id} def={d!} value={valueOf(config.item_attributes[String(i.variationId)], d!.id)}
                                onChange={(v) => change({ item_attributes: { ...config.item_attributes, [String(i.variationId)]: withValue(config.item_attributes[String(i.variationId)], v) } })} />
                            ))}
                          </div>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {ready.length > 0 && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={confirmed} disabled={dirty} onChange={(e) => setConfirmed(e.target.checked)} />
              Revisei nomes, fotos, preços e quantidades. Publicar {ready.length} anúncio(s) na conta {view.channel.accountLabel}{view.channel.isTestAccount ? ' (TEST)' : ' (REAL)'}.
            </label>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {busy && busy !== 'save' && <span className="text-xs text-text-muted">{busy.startsWith('Publicando') ? busy : 'Aguarde…'}</span>}
            {published && <Button variant="secondary" onClick={verify} disabled={busy != null}>Conferir agrupamento no canal</Button>}
            <Button onClick={publish} disabled={!confirmed || dirty || busy != null || ready.length === 0 || view.errors.length > 0}>Publicar {ready.length} combinação(ões)</Button>
          </div>
        </Card>
      )}
    </div>
  )
}
