/**
 * Matriz comercial de kits de uma família — planejamento PURO (sem banco).
 *
 * Recebe os produtos físicos da família e o que o usuário marcou, devolve os
 * kits que seriam criados. Cada kit tem uma `signature` estável: é ela que
 * torna a geração idempotente (única por empresa em `kit_specs`).
 * Nada aqui movimenta estoque, e a unidade (1 peça) nunca vira kit.
 */

export type CompositionType = 'single_color' | 'fixed' | 'mixed'

export interface FamilyVariation {
  id: number
  colorId: number | null
  color: string | null
  sizeId: number | null
  size: string | null
  active: boolean
  stock: number
}
export interface FamilyProduct {
  productId: number
  name: string
  active: boolean
  variations: FamilyVariation[]
}

export interface MixRule {
  minColors: number
  maxPerColor: number
}

export const DEFAULT_QUANTITIES = [2, 3, 4, 5, 6, 7, 10] as const

const SUGGESTED_RULES: Record<number, MixRule> = {
  2: { minColors: 2, maxPerColor: 1 },
  3: { minColors: 2, maxPerColor: 2 },
  4: { minColors: 2, maxPerColor: 3 },
  5: { minColors: 2, maxPerColor: 3 },
  6: { minColors: 2, maxPerColor: 4 },
  7: { minColors: 3, maxPerColor: 4 },
  10: { minColors: 3, maxPerColor: 6 },
}

export function suggestedMixRule(pieces: number): MixRule {
  return SUGGESTED_RULES[pieces] ?? { minColors: pieces >= 7 ? 3 : 2, maxPerColor: Math.max(1, Math.ceil(pieces * 0.6)) }
}

export interface MatrixRequest {
  /** Vazio = todos os tamanhos da família. */
  sizeIds: number[]
  singleColor?: { colorIds: number[]; quantities: number[] }
  fixed?: Array<{ label: string; recipe: Array<{ colorId: number; quantity: number }> }>
  mixed?: {
    quantities: number[]
    excludedColorIds?: number[]
    rules?: Record<string, MixRule>
    safetyStock?: number
  }
  /** Preço por quantidade de peças. */
  prices: Record<string, number>
}

export interface ExistingKit {
  signature: string
  sizeIds: Array<number | null>
}

export interface PlannedVariation {
  sizeId: number | null
  size: string | null
  sku: string
  colorValueId: number | null
  components: Array<{ variationId: number; quantity: number }>
}

export interface PlannedKit {
  signature: string
  type: CompositionType
  pieces: number
  name: string
  sku: string
  price: number
  excludedColorIds: number[]
  minColors: number
  maxPerColor: number
  safetyStock: number
  variations: PlannedVariation[]
  skippedSizes: Array<{ size: string; reason: string }>
  warnings: string[]
  status: 'new' | 'add_sizes' | 'exists' | 'unavailable'
}

/** djb2 — só para SKUs curtos e estáveis (a identidade é a signature). */
function shortHash(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0
  return h.toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

const skuPart = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '')

export function familyColors(products: FamilyProduct[]): Array<{ id: number; name: string }> {
  const map = new Map<number, string>()
  for (const p of products) if (p.active) for (const v of p.variations) if (v.active && v.colorId != null) map.set(v.colorId, v.color ?? String(v.colorId))
  return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
}

export function familySizes(products: FamilyProduct[]): Array<{ id: number | null; name: string }> {
  const map = new Map<number | null, string>()
  for (const p of products) if (p.active) for (const v of p.variations) if (v.active) map.set(v.sizeId, v.size ?? 'Único')
  return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
}

/** Variação física daquela cor+tamanho; se houver cadastro repetido, a de maior saldo (com aviso). */
function pickVariation(products: FamilyProduct[], colorId: number, sizeId: number | null): { variation: FamilyVariation | null; duplicated: boolean } {
  const found = products.filter((p) => p.active).flatMap((p) => p.variations)
    .filter((v) => v.active && v.colorId === colorId && v.sizeId === sizeId)
    .sort((a, b) => b.stock - a.stock || a.id - b.id)
  return { variation: found[0] ?? null, duplicated: found.length > 1 }
}

export function planKitMatrix(input: {
  familyId: number
  familyName: string
  products: FamilyProduct[]
  request: MatrixRequest
  existing: ExistingKit[]
}): { kits: PlannedKit[]; errors: string[] } {
  const { familyId, familyName, products, request, existing } = input
  const colors = new Map(familyColors(products).map((c) => [c.id, c.name]))
  const allSizes = familySizes(products)
  const sizes = request.sizeIds.length ? allSizes.filter((s) => s.id != null && request.sizeIds.includes(s.id)) : allSizes
  const existingBySignature = new Map(existing.map((e) => [e.signature, e]))
  const kits: PlannedKit[] = []
  const errors: string[] = []
  if (sizes.length === 0) errors.push('Nenhum tamanho selecionado.')

  const validQuantities = (list: number[]) => [...new Set(list)].filter((n) => Number.isInteger(n) && n >= 2 && n <= 100).sort((a, b) => a - b)

  function push(kit: Omit<PlannedKit, 'status' | 'price' | 'variations' | 'skippedSizes'>, build: (size: { id: number | null; name: string }) => PlannedVariation['components'] | string, colorValueId: number | null) {
    if (kits.some((k) => k.signature === kit.signature)) return
    const price = Number(request.prices[String(kit.pieces)] ?? 0)
    if (!(price > 0)) {
      errors.push(`Informe o preço do kit de ${kit.pieces} peças.`)
      return
    }
    const variations: PlannedVariation[] = []
    const skippedSizes: PlannedKit['skippedSizes'] = []
    const used = new Set<string>()
    for (const size of sizes) {
      const components = build(size)
      if (typeof components === 'string') {
        skippedSizes.push({ size: size.name, reason: components })
        continue
      }
      let sku = size.id == null ? `${kit.sku}-U` : `${kit.sku}-${skuPart(size.name) || size.id}`
      if (used.has(sku)) sku = `${sku}-${size.id}`
      used.add(sku)
      variations.push({ sizeId: size.id, size: size.id == null ? null : size.name, sku, colorValueId, components })
    }
    const previous = existingBySignature.get(kit.signature)
    const status: PlannedKit['status'] =
      variations.length === 0 ? 'unavailable'
        : !previous ? 'new'
          : variations.every((v) => previous.sizeIds.includes(v.sizeId)) ? 'exists' : 'add_sizes'
    kits.push({ ...kit, price, variations, skippedSizes, status })
  }

  const staticBase = { excludedColorIds: [], minColors: 1, safetyStock: 0 }

  if (request.singleColor) {
    for (const n of validQuantities(request.singleColor.quantities)) {
      for (const colorId of request.singleColor.colorIds) {
        const color = colors.get(colorId)
        if (!color) continue
        const warnings: string[] = []
        push({
          ...staticBase, type: 'single_color', pieces: n, maxPerColor: n, warnings,
          signature: `fam:${familyId}|single|c${colorId}|n${n}`,
          name: `Kit ${n} ${familyName} ${color}`,
          sku: `KF${familyId}-U${n}-C${colorId}`,
        }, (size) => {
          const { variation, duplicated } = pickVariation(products, colorId, size.id)
          if (!variation) return `sem ${color} neste tamanho`
          if (duplicated && !warnings.length) warnings.push(`Há mais de um produto ${color} na família; usado o de maior saldo.`)
          return [{ variationId: variation.id, quantity: n }]
        }, colorId)
      }
    }
  }

  for (const preset of request.fixed ?? []) {
    const merged = new Map<number, number>()
    for (const line of preset.recipe) if (line.quantity > 0) merged.set(line.colorId, (merged.get(line.colorId) ?? 0) + line.quantity)
    const recipe = [...merged].sort((a, b) => a[0] - b[0])
    const pieces = recipe.reduce((sum, [, q]) => sum + q, 0)
    const label = preset.label.trim()
    if (!label || pieces < 2 || recipe.some(([id]) => !colors.has(id))) {
      errors.push(`Composição fixa "${label || 'sem nome'}": informe nome, cores da família e ao menos 2 peças.`)
      continue
    }
    const signature = `fam:${familyId}|fixed|${recipe.map(([c, q]) => `${c}x${q}`).join(',')}`
    const warnings: string[] = []
    push({
      ...staticBase, type: 'fixed', pieces, maxPerColor: pieces, warnings, signature,
      name: `Kit ${pieces} ${familyName} ${label}`,
      sku: `KF${familyId}-F${pieces}-${shortHash(signature)}`,
    }, (size) => {
      const components: PlannedVariation['components'] = []
      for (const [colorId, quantity] of recipe) {
        const { variation } = pickVariation(products, colorId, size.id)
        if (!variation) return `sem ${colors.get(colorId)} neste tamanho`
        components.push({ variationId: variation.id, quantity })
      }
      return components
    }, null)
  }

  if (request.mixed) {
    const excluded = [...new Set(request.mixed.excludedColorIds ?? [])].filter((id) => colors.has(id)).sort((a, b) => a - b)
    const eligible = [...colors.keys()].filter((id) => !excluded.includes(id))
    for (const n of validQuantities(request.mixed.quantities)) {
      const rule = request.mixed.rules?.[String(n)] ?? suggestedMixRule(n)
      if (rule.minColors < 1 || rule.maxPerColor < 1 || rule.minColors > n) {
        errors.push(`Regras inválidas para o sortido de ${n} peças.`)
        continue
      }
      const signature = `fam:${familyId}|mixed|n${n}${excluded.length ? `|x${excluded.join(',')}` : ''}`
      const without = excluded.length ? ` sem ${excluded.map((id) => colors.get(id)).join(' e ')}` : ''
      push({
        type: 'mixed', pieces: n, excludedColorIds: excluded, minColors: rule.minColors, maxPerColor: rule.maxPerColor,
        safetyStock: Math.max(0, Math.floor(request.mixed.safetyStock ?? 0)), warnings: [], signature,
        name: `Kit ${n} ${familyName} Sortido${without}`,
        sku: `KF${familyId}-S${n}-${shortHash(signature)}`,
      }, (size) => {
        const here = eligible.filter((colorId) => pickVariation(products, colorId, size.id).variation)
        if (here.length < rule.minColors) return `só ${here.length} cor(es) elegível(is); mínimo ${rule.minColors}`
        if (here.length * rule.maxPerColor < n) return `máximo por cor não permite completar ${n} peças`
        return []
      }, null)
    }
  }

  return { kits, errors: [...new Set(errors)] }
}
