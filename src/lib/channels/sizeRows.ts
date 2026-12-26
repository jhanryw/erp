/**
 * Tabela de medidas × linhas por tamanho, e compatibilidade de atributos entre
 * categorias. PURO (usado na tela e no servidor). Nada aqui adivinha medida:
 * linha só é preenchida quando o tamanho é idêntico ao de UMA linha da tabela.
 */
import type { ChannelAttributeValue } from '@/lib/channels/types'

export const GRID_ID_ATTRIBUTE = 'SIZE_GRID_ID'
export const GRID_ROW_ATTRIBUTE = 'SIZE_GRID_ROW_ID'

export type SizeAttributes = Record<string, ChannelAttributeValue[]>

const valueOf = (list: ChannelAttributeValue[] | undefined, id: string) =>
  (list?.find((a) => a.id === id)?.value_name ?? '').toString().trim()
const filled = (a: ChannelAttributeValue) => Boolean((a.value_id ?? '').toString().trim() || (a.value_name ?? '').toString().trim())

const normalizeSize = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, '').replace(/,/g, '.')

/** Linha cujo tamanho coincide com o da variação. Sem correspondência única → null. */
export function matchSizeChartRow<R extends { sizes: string[] }>(rows: R[], size: string | null | undefined): R | null {
  if (!size?.trim()) return null
  const target = normalizeSize(size)
  const hits = rows.filter((r) => r.sizes.some((s) => normalizeSize(s) === target))
  return hits.length === 1 ? hits[0] : null
}

/** O id da linha do ML é "<tabela>:<n>". Sem esse prefixo não há o que conferir. */
export function rowBelongsToChart(rowId: string, chartId: string): boolean {
  const at = rowId.indexOf(':')
  return at < 0 || rowId.slice(0, at) === chartId
}

/** Remove só as LINHAS que são de outra tabela; o resto de cada tamanho fica. */
export function dropForeignRows(sizes: SizeAttributes, chartId: string, rowAttributeId = GRID_ROW_ATTRIBUTE): { next: SizeAttributes; removed: string[] } {
  const removed: string[] = []
  const next: SizeAttributes = {}
  for (const [sizeId, list] of Object.entries(sizes)) {
    const row = valueOf(list, rowAttributeId)
    if (row && !rowBelongsToChart(row, chartId)) {
      removed.push(sizeId)
      next[sizeId] = list.filter((a) => a.id !== rowAttributeId)
    } else next[sizeId] = list
  }
  return { next, removed }
}

/**
 * Escolha de uma tabela: descarta linhas que não existem nela e preenche os
 * tamanhos com correspondência exata e única. `unmatched` = ficaram sem linha.
 */
export function applySizeChart(
  current: SizeAttributes,
  chart: { id: string; rows: Array<{ id: string; sizes: string[] }> },
  sizes: Array<{ sizeId: number; size: string }>,
  rowAttributeId = GRID_ROW_ATTRIBUTE,
): { next: SizeAttributes; unmatched: string[] } {
  const rowIds = new Set(chart.rows.map((r) => r.id))
  const next: SizeAttributes = {}
  for (const [sizeId, list] of Object.entries(current)) {
    const row = valueOf(list, rowAttributeId)
    next[sizeId] = row && !rowIds.has(row) ? list.filter((a) => a.id !== rowAttributeId) : list
  }
  const unmatched: string[] = []
  for (const s of sizes) {
    const key = String(s.sizeId)
    const hit = matchSizeChartRow(chart.rows, s.size)
    if (hit) next[key] = [...(next[key] ?? []).filter((a) => a.id !== rowAttributeId), { id: rowAttributeId, value_name: hit.id }]
    else if (!valueOf(next[key], rowAttributeId)) unmatched.push(s.size)
  }
  return { next, unmatched }
}

/**
 * "Salvar como padrão" a partir de uma oferta: os tamanhos enviados substituem os
 * do padrão; os demais são preservados (linhas de outra tabela saem).
 */
export function preserveOtherSizes(
  current: { category_id?: string | null; common_attributes?: ChannelAttributeValue[]; size_attributes?: SizeAttributes },
  incoming: { category_id?: string | null; common_attributes?: ChannelAttributeValue[]; size_attributes?: SizeAttributes },
): { common_attributes: ChannelAttributeValue[]; size_attributes: SizeAttributes; removedRows: string[] } {
  let common = incoming.common_attributes ?? []
  const sameCategory = !current.category_id || !incoming.category_id || current.category_id === incoming.category_id
  if (!sameCategory) return { common_attributes: common, size_attributes: incoming.size_attributes ?? {}, removedRows: [] }
  const savedGrid = current.common_attributes?.find((a) => a.id === GRID_ID_ATTRIBUTE && filled(a))
  // Oferta sem tabela escolhida não apaga a tabela já salva.
  if (savedGrid && !common.some((a) => a.id === GRID_ID_ATTRIBUTE && filled(a))) {
    common = [...common.filter((a) => a.id !== GRID_ID_ATTRIBUTE), savedGrid]
  }
  const merged: SizeAttributes = { ...(current.size_attributes ?? {}), ...(incoming.size_attributes ?? {}) }
  const chartId = valueOf(common, GRID_ID_ATTRIBUTE)
  const { next, removed } = chartId ? dropForeignRows(merged, chartId) : { next: merged, removed: [] as string[] }
  return { common_attributes: common, size_attributes: next, removedRows: removed }
}

export interface AttributeShape { id: string; name?: string; value_type?: string; values?: Array<{ id?: string | null; name?: string | null }> }

/** Separa o que a nova categoria aceita do que seria descartado. */
export function splitByCategory(list: ChannelAttributeValue[], definitions: AttributeShape[]): { kept: ChannelAttributeValue[]; dropped: string[] } {
  const byId = new Map(definitions.map((d) => [d.id, d]))
  const kept: ChannelAttributeValue[] = []
  const dropped: string[] = []
  for (const a of list) {
    if (!filled(a)) continue
    const def = byId.get(a.id)
    const valueId = (a.value_id ?? '').toString()
    if (!def) dropped.push(a.id)
    else if (!valueId || !def.values?.length || def.values.some((v) => v.id === valueId)) kept.push(a)
    else if (def.value_type === 'string' && a.value_name) kept.push({ id: a.id, value_name: a.value_name })
    else dropped.push(def.name ?? a.id)
  }
  return { kept, dropped }
}

export interface CategoryBoundAttributes {
  common_attributes: ChannelAttributeValue[]
  size_attributes: SizeAttributes
  option_attributes: SizeAttributes
  item_attributes: SizeAttributes
}

/**
 * Troca REAL de categoria: mantém os atributos compatíveis; a tabela de medidas
 * só permanece no mesmo domínio. `dropped` = o que o usuário precisa confirmar.
 */
export function adaptToCategory(
  current: Partial<CategoryBoundAttributes>,
  form: { common_attributes: AttributeShape[]; variation_attributes: AttributeShape[]; size_grid: { grid_attribute_id: string; row_attribute_id: string } | null },
  sameDomain: boolean,
): CategoryBoundAttributes & { dropped: string[] } {
  const keepGrid = sameDomain && form.size_grid != null
  const gridDefs: AttributeShape[] = keepGrid ? [{ id: form.size_grid!.grid_attribute_id }, { id: form.size_grid!.row_attribute_id }] : []
  const definitions = [...form.common_attributes, ...form.variation_attributes, ...gridDefs]
  const dropped = new Set<string>()
  const label = (id: string) => (id === GRID_ID_ATTRIBUTE || id === GRID_ROW_ATTRIBUTE ? 'tabela de medidas' : id)
  const run = (list: ChannelAttributeValue[]) => {
    const r = splitByCategory(list, definitions)
    r.dropped.forEach((d) => dropped.add(label(d)))
    return r.kept
  }
  const map = (record: SizeAttributes | undefined) =>
    Object.fromEntries(Object.entries(record ?? {}).map(([k, v]) => [k, run(v)] as const).filter(([, v]) => v.length))
  return {
    common_attributes: run(current.common_attributes ?? []),
    size_attributes: map(current.size_attributes),
    option_attributes: map(current.option_attributes),
    item_attributes: map(current.item_attributes),
    dropped: [...dropped],
  }
}

/** Sugestões da categoria só preenchem o que está vazio. */
export function fillMissing(current: ChannelAttributeValue[], suggested: ChannelAttributeValue[]): ChannelAttributeValue[] {
  const have = new Set(current.filter(filled).map((a) => a.id))
  const add = suggested.filter((a) => !have.has(a.id))
  const ids = new Set(add.map((a) => a.id))
  return [...current.filter((a) => !ids.has(a.id)), ...add]
}
