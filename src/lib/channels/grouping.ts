/**
 * Agrupamento comercial — regras PURAS (sem banco, sem canal).
 *
 * "Opção" é o que o comprador escolhe além do tamanho:
 *   unit / single_color → a cor;  fixed / mixed → o kit (composição).
 */

/** combined = cor única + fixo + sortido como opções da mesma oferta. */
export type GroupModality = 'unit' | 'single_color' | 'fixed' | 'mixed' | 'combined'
/** grouped = uma oferta com todas as opções e tamanhos; by_option = uma por cor/composição. */
export type GroupMode = 'grouped' | 'by_option'

export interface GroupCandidate {
  productId: number
  productName: string
  variationId: number
  sku: string
  modality: GroupModality
  pieces: number
  optionKey: string
  optionLabel: string
  colorId: number | null
  color: string | null
  sizeId: number | null
  size: string | null
  available: number
  active: boolean
}

export interface GroupAttribute {
  id: string
  value_id?: string | null
  value_name?: string | null
}

export interface GroupConfig {
  option_keys: string[]
  size_ids: number[]
  category_id: string | null
  domain_id: string | null
  listing_type_id: string
  offer_key: string | null
  /** Nome genérico da família no canal (sem cor nem tamanho). */
  family_name: string
  /** by_option: nome de cada agrupamento (padrão: family_name + opção). */
  partition_names: Record<string, string>
  description: string | null
  common_attributes: GroupAttribute[]
  option_attributes: Record<string, GroupAttribute[]>
  size_attributes: Record<string, GroupAttribute[]>
  /**
   * Fotos EFETIVAS de itens já publicados (por variação), congeladas quando a oferta
   * parcialmente publicada muda para os rascunhos. Gravado só pelo servidor.
   * Atributos e descrição publicados ficam no metadata de cada anúncio.
   */
  published_pictures?: Record<string, PublishedPictures>
  item_attributes: Record<string, GroupAttribute[]>
  price: number | null
  item_prices: Record<string, number>
  max_quantity: number | null
  /** public_id das mídias, na ordem (a primeira é a principal). */
  option_pictures: Record<string, string[]>
  common_pictures: string[]
  keep_own_pictures?: boolean
  /** Usuário confirmou usar foto de UNIDADE como principal de um kit. */
  allow_unit_main_photo: boolean
  /** Usuário aceitou publicar mesmo havendo outra oferta da variação no mesmo tipo de anúncio. */
  allow_duplicate?: boolean
}

export interface GroupPhoto {
  publicId: string
  url: string
  /** kit = foto cadastrada no próprio kit; unit = foto de uma peça. */
  kind: 'kit' | 'unit'
  productId: number
  variationId: number | null
  optionKey: string | null
  label: string
}

export interface PublishedPictures { common_pictures: string[]; option_pictures: string[]; keep_own_pictures: boolean }

/** Guarda as fotos atuais dos publicados que ainda não têm registro. */
export function freezePublishedPictures(config: GroupConfig, published: Array<{ variationId: number; optionKey: string }>): GroupConfig {
  const saved = { ...(config.published_pictures ?? {}) }
  for (const item of published) {
    saved[String(item.variationId)] ??= {
      common_pictures: config.common_pictures, option_pictures: config.option_pictures[item.optionKey] ?? [],
      keep_own_pictures: Boolean(config.keep_own_pictures),
    }
  }
  return { ...config, published_pictures: saved }
}

/** Configuração de fotos de um item: a congelada, se ele está publicado; senão a da oferta. */
export function effectivePictureConfig(config: GroupConfig, item: { variationId: number; optionKey: string }, published: boolean): GroupConfig {
  const saved = published ? config.published_pictures?.[String(item.variationId)] : undefined
  if (!saved) return config
  return { ...config, common_pictures: saved.common_pictures, keep_own_pictures: saved.keep_own_pictures, option_pictures: { [item.optionKey]: saved.option_pictures } }
}

export const MAX_PICTURES = 12

export function emptyConfig(): GroupConfig {
  return {
    option_keys: [], size_ids: [], category_id: null, domain_id: null, listing_type_id: 'gold_special', offer_key: null,
    family_name: '', partition_names: {}, description: null, common_attributes: [], option_attributes: {},
    size_attributes: {}, item_attributes: {}, price: null, item_prices: {}, max_quantity: null,
    option_pictures: {}, common_pictures: [], allow_unit_main_photo: false,
  }
}

export function inModality(c: Pick<GroupCandidate, 'modality'>, modality: GroupModality): boolean {
  return modality === 'combined' ? c.modality !== 'unit' : c.modality === modality
}

export interface Combination {
  optionKey: string
  sizeId: number | null
  candidate: GroupCandidate
}

/** Cruza opções × tamanhos selecionados. Combinação sem variação cadastrada vai em `missing`. */
export function buildCombinations(
  candidates: GroupCandidate[],
  selection: { modality: GroupModality; pieces: number; optionKeys: string[]; sizeIds: number[] },
): { combinations: Combination[]; missing: Array<{ optionKey: string; sizeId: number }> } {
  const pool = candidates.filter((c) => inModality(c, selection.modality) && c.pieces === selection.pieces)
  const combinations: Combination[] = []
  const missing: Array<{ optionKey: string; sizeId: number }> = []
  for (const optionKey of [...new Set(selection.optionKeys)]) {
    for (const sizeId of [...new Set(selection.sizeIds)]) {
      const found = pool.filter((c) => c.optionKey === optionKey && c.sizeId === sizeId)
      // Duas variações para a mesma cor×tamanho: prefere a ativa de menor id.
      const candidate = found.sort((a, b) => Number(b.active) - Number(a.active) || a.variationId - b.variationId)[0]
      if (candidate) combinations.push({ optionKey, sizeId, candidate })
      else missing.push({ optionKey, sizeId })
    }
  }
  return { combinations, missing }
}

export function partitionKeyOf(mode: GroupMode, optionKey: string): string {
  return mode === 'by_option' ? optionKey : 'all'
}

/** Nome enviado ao canal para cada item. */
export function familyNameFor(mode: GroupMode, config: GroupConfig, optionKey: string, optionLabel: string): string {
  if (mode === 'grouped') return config.family_name.trim()
  return (config.partition_names[optionKey]?.trim() || `${config.family_name.trim()} ${optionLabel}`).trim()
}

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** `term` aparece em `name` como palavra inteira (sem acento/caixa)? */
export function containsTerm(name: string, term: string): boolean {
  const t = fold(term).trim()
  if (!t) return false
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(fold(name))
}

/** Remove `term` (palavra inteira, sem acento/caixa) do nome; sobrando nada, mantém o nome. */
export function withoutTerm(name: string, term: string | null | undefined): string {
  if (!term || !containsTerm(name, term)) return name
  const wanted = fold(term).split(/[\s-]+/).filter(Boolean)
  const words = name.split(/\s+/)
  const at = words.findIndex((_, i) => wanted.every((w, j) => fold(words[i + j] ?? '') === w))
  if (at < 0) return name
  return words.filter((_, i) => i < at || i >= at + wanted.length).join(' ') || name
}

/**
 * Regras do nome genérico. Cor ou tamanho no nome separam a família no canal.
 * Tamanhos de uma letra (P, M, G) só contam quando há barra (P/M, G/GG) ou
 * duas letras, para não recusar nomes legítimos.
 */
export function validateFamilyNames(input: {
  mode: GroupMode
  config: GroupConfig
  options: Array<{ key: string; label: string }>
  colors: string[]
  sizes: string[]
  maxLength: number
}): string[] {
  const errors: string[] = []
  const base = input.config.family_name.trim()
  if (!base) return ['Informe o nome da família no canal.']
  const names = input.options.map((o) => familyNameFor(input.mode, input.config, o.key, o.label))
  const unique = input.mode === 'grouped' ? [base] : names
  for (const n of unique) {
    if (n.length > input.maxLength) errors.push(`Nome "${n}" passa de ${input.maxLength} caracteres (o canal cortaria o final).`)
  }
  for (const size of input.sizes) {
    if (size.trim().length < 2) continue
    if (unique.some((n) => containsTerm(n, size))) errors.push(`O nome não pode conter o tamanho "${size}".`)
  }
  if (input.mode === 'grouped') {
    if (input.options.length > 1) {
      for (const color of input.colors) {
        if (containsTerm(base, color)) errors.push(`O nome agrupado não pode conter a cor "${color}".`)
      }
    }
  } else if (new Set(names.map(fold)).size !== names.length) {
    errors.push('Cada agrupamento separado precisa de um nome diferente.')
  }
  return [...new Set(errors)]
}

/**
 * Fotos de um item: as escolhidas para a cor e depois as comuns. Sem seleção
 * alguma, as do próprio cadastro. keep_own_pictures (padrões da família): as
 * comuns COMPLEMENTAM as fotos do cadastro em vez de substituí-las.
 */
export function picturesForItem(
  config: GroupConfig,
  library: GroupPhoto[],
  item: { productId: number; variationId: number; optionKey: string },
): GroupPhoto[] {
  const byId = new Map(library.map((p) => [p.publicId, p]))
  const resolve = (ids: string[]) => ids.map((id) => byId.get(id)).filter((p): p is GroupPhoto => Boolean(p))
  const chosen = resolve(config.option_pictures[item.optionKey] ?? [])
  const useOwn = !chosen.length && (config.keep_own_pictures || !config.common_pictures.length)
  // Foto do cadastro escolhida para OUTRA cor não serve de padrão para esta (kits guardam todas as cores no mesmo produto).
  const otherColors = new Set(Object.entries(config.option_pictures).filter(([k]) => k !== item.optionKey).flatMap(([, ids]) => ids))
  const own = !useOwn ? chosen : library
    .filter((p) => p.productId === item.productId && (p.variationId === null || p.variationId === item.variationId) && !(p.variationId === null && otherColors.has(p.publicId)))
    // Fotos da própria variação antes das do produto (mesma ordem da publicação individual).
    .sort((a, b) => Number(a.variationId === null) - Number(b.variationId === null))
  const list = [...own, ...resolve(config.common_pictures)]
  const seen = new Set<string>()
  return list.filter((p) => !seen.has(p.url) && Boolean(seen.add(p.url))).slice(0, MAX_PICTURES)
}

/** Atributos do item: comuns ← cor/composição ← tamanho ← ajuste do item (o mais específico vence). */
export function attributesForItem(
  config: GroupConfig,
  item: { variationId: number; optionKey: string; sizeId: number | null },
): { common: GroupAttribute[]; specific: GroupAttribute[] } {
  const merged = new Map<string, GroupAttribute>()
  for (const list of [
    config.option_attributes[item.optionKey],
    item.sizeId == null ? undefined : config.size_attributes[String(item.sizeId)],
    config.item_attributes[String(item.variationId)],
  ]) {
    for (const a of list ?? []) {
      if ((a.value_id ?? '').toString().trim() || (a.value_name ?? '').toString().trim()) merged.set(a.id, a)
    }
  }
  return { common: config.common_attributes.filter((a) => !merged.has(a.id)), specific: [...merged.values()] }
}

export type ItemState = 'published' | 'publishing' | 'failed' | 'pending'

/**
 * Situação ATUAL de um item. Erro da última tentativa é histórico: quem decide
 * se dá para publicar é a pré-validação de agora (bloqueios do item e da oferta).
 */
export function itemReadiness(item: { state: ItemState; blockers: string[] }, offerBlocked: boolean): 'published' | 'publishing' | 'blocked' | 'ready' {
  if (item.state === 'published' || item.state === 'publishing') return item.state
  return offerBlocked || item.blockers.length ? 'blocked' : 'ready'
}

/**
 * confirmed   → todos publicados e o canal devolveu o MESMO id de grupo;
 * partial     → ainda há itens sem publicar;
 * unconfirmed → publicados, mas o canal não devolveu o id de grupo;
 * divergent   → o canal colocou itens da mesma partição em grupos diferentes.
 */
export type GroupingState = 'not_published' | 'partial' | 'confirmed' | 'unconfirmed' | 'divergent'

export function groupingState(items: Array<{ state: ItemState; externalGroupId: string | null }>): GroupingState {
  const published = items.filter((i) => i.state === 'published')
  if (published.length === 0) return 'not_published'
  const ids = new Set(published.map((i) => i.externalGroupId).filter(Boolean))
  if (ids.size > 1) return 'divergent'
  if (published.length < items.length) return 'partial'
  return ids.size === 1 && published.every((i) => i.externalGroupId) ? 'confirmed' : 'unconfirmed'
}
