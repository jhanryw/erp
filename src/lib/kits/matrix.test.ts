import { describe, expect, it } from 'vitest'
import { DEFAULT_QUANTITIES, familyColors, planKitMatrix, suggestedMixRule, type FamilyProduct, type MatrixRequest } from './matrix'

const COLORS: Array<[number, string, number]> = [[1, 'Preta', 100], [2, 'Nude', 60], [3, 'Branca', 40]]
const family: FamilyProduct[] = COLORS.map(([colorId, color, stock]) => ({
  productId: colorId, name: `Low ${color}`, active: true,
  variations: [[11, 'P'], [12, 'M']].map(([sizeId, size]) => ({
    id: colorId * 100 + (sizeId as number), colorId, color, sizeId: sizeId as number, size: size as string, active: true, stock,
  })),
}))

const prices = Object.fromEntries(DEFAULT_QUANTITIES.map((n) => [String(n), n * 10]))
const plan = (request: Partial<MatrixRequest>, existing: Parameters<typeof planKitMatrix>[0]['existing'] = [], products = family) =>
  planKitMatrix({ familyId: 7, familyName: 'Low', products, existing, request: { sizeIds: [], prices, ...request } })

describe('matriz de kits de família', () => {
  it('cor única usa a peça da própria cor e tamanho; unidade nunca vira kit', () => {
    const { kits, errors } = plan({ singleColor: { colorIds: [1], quantities: [1, 2, 3] } })
    expect(errors).toEqual([])
    expect(kits.map((k) => k.pieces)).toEqual([2, 3])
    expect(kits[1].variations.map((v) => v.components)).toEqual([[{ variationId: 111, quantity: 3 }], [{ variationId: 112, quantity: 3 }]])
  })

  it('assinaturas e SKUs são estáveis, e o que já existe não é recriado', () => {
    const request = { singleColor: { colorIds: [1], quantities: [2] } }
    const first = plan(request).kits[0]
    expect(plan(request).kits[0]).toEqual(first)
    expect(plan(request, [{ signature: first.signature, sizeIds: [11, 12] }]).kits[0].status).toBe('exists')
    expect(plan(request, [{ signature: first.signature, sizeIds: [11] }]).kits[0].status).toBe('add_sizes')
  })

  it('composição fixa independe da ordem das cores e pula tamanho sem a cor', () => {
    const noNudeP = family.map((p) => (p.productId === 2 ? { ...p, variations: p.variations.filter((v) => v.sizeId !== 11) } : p))
    const preset = (recipe: Array<{ colorId: number; quantity: number }>) => plan({ fixed: [{ label: 'Neutras', recipe }] }, [], noNudeP).kits[0]
    const a = preset([{ colorId: 1, quantity: 2 }, { colorId: 2, quantity: 1 }])
    const b = preset([{ colorId: 2, quantity: 1 }, { colorId: 1, quantity: 2 }])
    expect(a.signature).toBe(b.signature)
    expect(a.pieces).toBe(3)
    expect(a.variations.map((v) => v.size)).toEqual(['M'])
    expect(a.skippedSizes).toEqual([{ size: 'P', reason: 'sem Nude neste tamanho' }])
  })

  it('sortido não tem componentes fixos e respeita cores excluídas', () => {
    const { kits } = plan({ mixed: { quantities: [5], excludedColorIds: [3] } })
    expect(kits[0]).toMatchObject({ type: 'mixed', minColors: 2, maxPerColor: 3, excludedColorIds: [3] })
    expect(kits[0].variations.every((v) => v.components.length === 0)).toBe(true)
  })

  it('sortido impossível pelas regras fica indisponível', () => {
    const { kits } = plan({ mixed: { quantities: [10], rules: { '10': { minColors: 3, maxPerColor: 3 } } } })
    expect(kits[0].status).toBe('unavailable')
  })

  it('exige preço e ignora produto inativo', () => {
    expect(plan({ singleColor: { colorIds: [1], quantities: [2] }, prices: {} }).errors).toEqual(['Informe o preço do kit de 2 peças.'])
    expect(familyColors(family.map((p) => ({ ...p, active: p.productId !== 3 }))).map((c) => c.id)).toEqual([2, 1])
  })

  it('regras sugeridas da especificação', () => {
    expect(DEFAULT_QUANTITIES.map((n) => { const r = suggestedMixRule(n); return [n, r.minColors, r.maxPerColor] }))
      .toEqual([[2, 2, 1], [3, 2, 2], [4, 2, 3], [5, 2, 3], [6, 2, 4], [7, 3, 4], [10, 3, 6]])
  })
})
