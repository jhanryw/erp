import { describe, expect, it } from 'vitest'
import { defaultDescription } from '@/lib/catalog/offerPlanner'
import { emptyConfig, picturesForItem, type GroupPhoto } from './grouping'

const photo = (publicId: string, productId: number): GroupPhoto => ({ publicId, url: `https://x/${publicId}.jpg`, label: publicId, kind: 'kit', optionKey: 'c1', productId, variationId: null })
const library = [photo('own', 1), photo('common', 2), photo('chosen', 1)]
const item = { productId: 1, variationId: 10, optionKey: 'c1' }
const ids = (patch: object) => picturesForItem({ ...emptyConfig(), ...patch }, library, item).map((p) => p.publicId)

describe('fotos de um item', () => {
  it('oferta manual: fotos comuns substituem as do cadastro (comportamento publicado)', () => {
    expect(ids({ common_pictures: ['common'] })).toEqual(['common'])
  })
  it('padrões da família: fotos comuns complementam as do cadastro', () => {
    expect(ids({ common_pictures: ['common'], keep_own_pictures: true })).toEqual(['own', 'chosen', 'common'])
  })
  it('seleção por cor respeita a ordem e vem antes das comuns', () => {
    expect(ids({ option_pictures: { c1: ['chosen'] }, common_pictures: ['common'], keep_own_pictures: true })).toEqual(['chosen', 'common'])
  })
})

describe('descrição inicial da oferta', () => {
  it('usa só o que está cadastrado e não promete cor no sortido', () => {
    const values = { kit: 'Kit 3', qtd: '3', familia: 'Calcinha X', tamanhos: 'P/M', marca: '', material: '' }
    expect(defaultDescription(values, ['Sortido'], true)).toBe('Kit 3 Calcinha X\n\nQuantidade: 3 peças por unidade vendida.\nCores sortidas, definidas na separação do pedido.\nTamanhos: P/M.')
  })
})
