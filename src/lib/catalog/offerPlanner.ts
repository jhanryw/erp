/**
 * Gerador de ofertas em massa — PURO. Recebe o que já existe na família
 * (unidades e kits), as configurações reutilizáveis e a seleção; devolve a
 * matriz de ofertas. Nada é publicado, criado no canal ou movimentado.
 */
import {
  buildCombinations, emptyConfig, inModality, withoutTerm,
  type GroupAttribute, type GroupCandidate, type GroupConfig, type GroupModality,
} from '@/lib/channels/grouping'

export const LISTING_TYPES = { gold_special: 'Clássico', gold_pro: 'Premium' } as const
export type ListingType = keyof typeof LISTING_TYPES

/** Configuração reutilizável (catalog_profiles.config). Tudo opcional. */
export interface CatalogProfile {
  /** Nome comercial do kit (só no nível de quantidade). */
  name?: string | null
  category_id?: string | null
  domain_id?: string | null
  common_attributes?: GroupAttribute[]
  size_attributes?: Record<string, GroupAttribute[]>
  /** Por cor (id da cor como texto): ex.: MAIN_COLOR escolhida à mão. */
  option_attributes?: Record<string, GroupAttribute[]>
  /** Modelos: {kit} {qtd} {familia} {composicao} {cor} {marca} {material} {tamanhos}. */
  title_template?: string | null
  description_template?: string | null
  /** Preço no canal por tipo de anúncio. Ausente = preço do ERP. */
  prices?: Partial<Record<ListingType, number | null>>
  /** Galeria central: public_id das mídias, na ordem. */
  common_pictures?: string[]
  option_pictures?: Record<string, string[]>
  marca?: string | null
  material?: string | null
}

export const DEFAULT_TITLE = '{kit} {familia} {composicao} {cor}'

export function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? '').replace(/[ \t]+/g, ' ').replace(/ +([,.;:])/g, '$1').trim()
}

/** Descrição inicial só com o que está cadastrado; editável e substituída pelo modelo, se houver. */
export function defaultDescription(values: Record<string, string>, colors: string[], mixed: boolean): string {
  const pieces = Number(values.qtd)
  return [
    `${values.kit} ${values.familia}`.trim(),
    '',
    `Quantidade: ${pieces} peça${pieces === 1 ? '' : 's'} por unidade vendida.`,
    mixed ? 'Cores sortidas, definidas na separação do pedido.' : colors.length ? `Cores/composições disponíveis: ${colors.join(', ')}.` : '',
    values.tamanhos && `Tamanhos: ${values.tamanhos}.`,
    values.marca && `Marca: ${values.marca}.`,
    values.material && `Material: ${values.material}.`,
  ].filter((line, i) => i === 1 || line).join('\n')
}

export const attributeText = (profile: CatalogProfile, id: string) => profile.common_attributes?.find((a) => a.id === id)?.value_name ?? ''

/** Aplica os atributos por cor do padrão sobre os da oferta, só nas opções que ela vende. */
export function withColorDefaults(
  current: Record<string, GroupAttribute[]>, defaults: Record<string, GroupAttribute[]> | undefined, optionKeys: string[],
): Record<string, GroupAttribute[]> {
  const out = { ...current }
  for (const key of optionKeys) {
    const add = defaults?.[key]?.filter((a) => a.value_id || a.value_name) ?? []
    if (add.length) out[key] = [...new Map([...(out[key] ?? []), ...add].map((a) => [a.id, a])).values()]
  }
  return out
}

/** Padrões da família ← padrões da quantidade (o mais específico vence; vazio não apaga). */
export function mergeProfiles(family: CatalogProfile | undefined, pieces: CatalogProfile | undefined): CatalogProfile {
  const base: CatalogProfile = { ...(family ?? {}) }
  for (const [key, value] of Object.entries(pieces ?? {})) {
    if (value == null || value === '') continue
    if (key === 'common_attributes') {
      const map = new Map([...(base.common_attributes ?? []), ...(value as GroupAttribute[])].map((a) => [a.id, a]))
      base.common_attributes = [...map.values()]
    } else if (key === 'prices' || key === 'option_pictures' || key === 'size_attributes' || key === 'option_attributes') {
      (base as any)[key] = { ...((base as any)[key] ?? {}), ...(value as object) }
    } else if (!(Array.isArray(value) && value.length === 0)) (base as any)[key] = value
  }
  return base
}

export interface OfferSelection {
  pieces: number[]
  /** A: todas as cores juntas. */
  all: boolean
  /** B: uma oferta por cor escolhida. */
  byColor: string[]
  /** C: seleções personalizadas de cores. */
  custom: Array<{ label: string; colorKeys: string[] }>
  /** D / E / F. */
  mixed: boolean
  fixed: boolean
  combined: boolean
  /** Vazio = todos. */
  sizeIds: number[]
  listingTypes: ListingType[]
}

export interface PlannedOffer {
  /** Identidade estável: também é o offer_key (repetir não duplica). */
  key: string
  name: string
  format: 'all' | 'color' | 'custom' | 'mixed' | 'fixed' | 'combined'
  pieces: number
  modality: GroupModality
  listingType: ListingType
  colors: string[]
  sizes: string[]
  combinations: number
  price: number | null
  config: GroupConfig
  issues: string[]
  status: 'ready' | 'incomplete' | 'exists'
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const uniq = <T,>(list: T[]) => [...new Set(list)]
function hash(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0
  return h.toString(36)
}

export function planOffers(input: {
  familyName: string
  candidates: GroupCandidate[]
  profiles: { family?: CatalogProfile; byPieces: Record<number, CatalogProfile> }
  selection: OfferSelection
  /** offer_key das ofertas já salvas desta família. */
  existingKeys: string[]
  maxTitleLength?: number
}): PlannedOffer[] {
  const { selection, candidates, familyName } = input
  const existing = new Set(input.existingKeys)
  const offers: PlannedOffer[] = []
  const max = input.maxTitleLength ?? 60

  for (const pieces of uniq(selection.pieces).sort((a, b) => a - b)) {
    const profile = mergeProfiles(input.profiles.family, input.profiles.byPieces[pieces])
    const here = candidates.filter((c) => c.pieces === pieces && c.active)
    const primary: GroupModality = pieces === 1 ? 'unit' : 'single_color'

    const formats: Array<{ format: PlannedOffer['format']; modality: GroupModality; optionKeys: string[]; label: string }> = []
    const keysOf = (modality: GroupModality) => uniq(here.filter((c) => inModality(c, modality)).map((c) => c.optionKey))
    const labelOf = (key: string) => here.find((c) => c.optionKey === key)?.optionLabel ?? key
    if (selection.all) formats.push({ format: 'all', modality: primary, optionKeys: keysOf(primary), label: '' })
    for (const key of selection.byColor) {
      if (keysOf(primary).includes(key)) formats.push({ format: 'color', modality: primary, optionKeys: [key], label: labelOf(key) })
    }
    for (const c of selection.custom) {
      const keys = keysOf(primary).filter((k) => c.colorKeys.includes(k))
      if (keys.length) formats.push({ format: 'custom', modality: primary, optionKeys: keys, label: c.label.trim() || keys.map(labelOf).join(' e ') })
    }
    if (pieces > 1) {
      if (selection.mixed && keysOf('mixed').length) formats.push({ format: 'mixed', modality: 'mixed', optionKeys: keysOf('mixed'), label: 'Sortido' })
      if (selection.fixed && keysOf('fixed').length) formats.push({ format: 'fixed', modality: 'fixed', optionKeys: keysOf('fixed'), label: '' })
      if (selection.combined && uniq(here.map((c) => c.modality)).length > 1) formats.push({ format: 'combined', modality: 'combined', optionKeys: keysOf('combined'), label: '' })
    }

    for (const f of formats) {
      for (const listingType of uniq(selection.listingTypes)) {
        const pool = here.filter((c) => inModality(c, f.modality) && f.optionKeys.includes(c.optionKey))
        const sizeIds = uniq(pool.map((c) => c.sizeId).filter((s): s is number => s != null))
          .filter((s) => !selection.sizeIds.length || selection.sizeIds.includes(s))
        const { combinations, missing } = buildCombinations(candidates, { modality: f.modality, pieces, optionKeys: f.optionKeys, sizeIds })
        const colors = uniq(combinations.map((c) => (c.candidate.modality === 'mixed' ? 'Sortido' : c.candidate.color ?? c.candidate.optionLabel)))
        const sizes = uniq(combinations.map((c) => c.candidate.size).filter((s): s is string => Boolean(s)))
        const values = {
          kit: pieces > 1 ? `Kit ${pieces}` : '', qtd: String(pieces), familia: familyName,
          composicao: f.format === 'mixed' ? 'Sortido' : '',
          cor: f.format === 'color' || f.format === 'custom' || (f.format === 'all' && f.optionKeys.length === 1) ? f.label : '',
          marca: profile.marca ?? attributeText(profile, 'BRAND'), material: profile.material ?? attributeText(profile, 'MATERIAL'), tamanhos: sizes.join(', '),
        }
        // A cor fica na descrição e no nome interno; no nome do canal o Mercado Livre já a acrescenta.
        let title = renderTemplate(profile.title_template?.trim() || DEFAULT_TITLE, { ...values, cor: '' })
        if (f.optionKeys.length === 1 && f.modality !== 'mixed') for (const color of colors) title = withoutTerm(title, color)
        // Formatos diferentes precisam de nomes diferentes, senão o canal pode juntá-los.
        if (f.format === 'fixed') title = `${title} Composições`
        if (f.format === 'combined') title = `${title} Variados`

        const key = `${f.format}-${pieces}-${listingType === 'gold_pro' ? 'premium' : listingType === 'gold_special' ? 'classico' : listingType}`
          + (f.format === 'color' || f.format === 'custom' ? `-${hash([...f.optionKeys].sort().join(','))}` : '')
        const price = profile.prices?.[listingType] ?? null

        const mixedAttributes: Record<string, GroupAttribute[]> = {}
        for (const c of combinations) {
          if (f.modality === 'combined' && c.candidate.modality === 'mixed') mixedAttributes[c.optionKey] = [{ id: 'COLOR', value_name: 'Sortido' }]
          if (f.modality === 'mixed') mixedAttributes[c.optionKey] = [{ id: 'COLOR', value_name: 'Sortido' }]
        }
        const config: GroupConfig = {
          ...emptyConfig(),
          option_keys: f.optionKeys, size_ids: sizeIds, listing_type_id: listingType, offer_key: key, family_name: title,
          category_id: profile.category_id ?? null, domain_id: profile.domain_id ?? null,
          description: profile.description_template?.trim() ? renderTemplate(profile.description_template, values) : defaultDescription(values, colors, f.format === 'mixed'),
          common_attributes: profile.common_attributes ?? [], size_attributes: profile.size_attributes ?? {},
          option_attributes: withColorDefaults(mixedAttributes, profile.option_attributes, f.optionKeys), price,
          common_pictures: profile.common_pictures ?? [], keep_own_pictures: true,
          option_pictures: Object.fromEntries(Object.entries(profile.option_pictures ?? {}).filter(([k, v]) => f.optionKeys.includes(k) && v.length)),
        }

        const issues: string[] = []
        if (!config.category_id) issues.push('Sem categoria (preencha os padrões da família).')
        if (!combinations.length) issues.push('Nenhuma combinação cadastrada.')
        if (missing.length) issues.push(`${missing.length} combinação(ões) não cadastrada(s).`)
        if (title.length > max) issues.push(`Nome com ${title.length} caracteres (máximo ${max}).`)
        if (combinations.length && combinations.every((c) => c.candidate.available < 1)) issues.push('Sem estoque em todas as combinações.')
        if (f.format === 'combined') issues.push('Misturar composições numa oferta pode não ser aceito pela categoria; há o formato separado como alternativa.')

        offers.push({
          key, format: f.format, pieces, modality: f.modality, listingType, colors, sizes,
          combinations: combinations.length, price, config, issues,
          name: `${pieces > 1 ? `Kit ${pieces}` : 'Unidade'} ${familyName} · ${f.format === 'all' ? 'Todas as cores' : f.format === 'fixed' ? 'Composições fixas' : f.format === 'combined' ? 'Todas as composições' : f.label} · ${LISTING_TYPES[listingType] ?? listingType}`.slice(0, 120),
          status: existing.has(key) ? 'exists' : !combinations.length || title.length > max ? 'incomplete' : issues.length && !config.category_id ? 'incomplete' : 'ready',
        })
      }
    }
  }

  // Mesmo nome em ofertas diferentes do mesmo tipo: o canal pode agrupá-las.
  const names = new Map<string, PlannedOffer[]>()
  for (const o of offers) {
    const k = `${o.listingType}|${fold(o.config.family_name)}`
    names.set(k, [...(names.get(k) ?? []), o])
  }
  for (const list of names.values()) {
    if (list.length > 1) for (const o of list) o.issues.push('Outra oferta usa o mesmo nome: o Mercado Livre reúne as duas numa só família. Publique cada variação em apenas uma delas.')
  }
  return offers
}

// ─── Preços em massa ──────────────────────────────────────────────────────────

export type PriceOperation =
  | { type: 'set'; value: number }
  | { type: 'add'; value: number }
  | { type: 'percent'; value: number }
  | { type: 'reset' }

/** null = voltar ao preço do ERP. Lança se o resultado não for positivo. */
export function applyPriceOperation(current: number, erp: number, op: PriceOperation): number | null {
  if (op.type === 'reset') return null
  const next = op.type === 'set' ? op.value : op.type === 'add' ? current + op.value : current * (1 + op.value / 100)
  const rounded = Math.round(next * 100) / 100
  if (!(rounded > 0)) throw new Error(`Preço resultante inválido para ${erp}.`)
  return rounded
}
