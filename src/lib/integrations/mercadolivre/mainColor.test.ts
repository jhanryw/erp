import { describe, expect, it } from 'vitest'
import { suggestMainColor } from './mainColor'
import { planOffers } from '@/lib/catalog/offerPlanner'

const values = ['Preto', 'Azul', 'Rosa', 'Bege', 'Verde', 'Multicolorido', 'Azul celeste', 'Branco'].map((name, i) => ({ id: String(i), name }))

describe('MAIN_COLOR', () => {
  it.each([
    ['Azul Claro', 'Azul'], ['Azul Escuro', 'Azul'], ['Rosê', 'Rosa'], ['Rosa Claro', 'Rosa'], ['Sortido', 'Multicolorido'],
    ['preto', 'Preto'], ['Nude', 'Bege'], ['Verde-musgo', 'Verde'], ['Azul celeste', 'Azul celeste'], ['Preta', 'Preto'], ['Branca', 'Branco'],
  ])('%s → %s', (from, to) => expect(suggestMainColor(from, values)?.name).toBe(to))

  it('sem correspondência segura não inventa', () => {
    for (const name of ['Furta-cor', 'Preto e Branco', 'Preto/Bege', '', null]) expect(suggestMainColor(name, values)).toBeNull()
  })
})

describe('nome gerado sem a cor', () => {
  it('oferta de uma cor não repete a cor no nome do canal', () => {
    const offers = planOffers({
      familyName: 'Invisible Low Preto',
      candidates: [{
        productId: 1, productName: 'x', variationId: 1, sku: 's', modality: 'single_color', pieces: 3, optionKey: '1', optionLabel: 'Preto',
        colorId: 1, color: 'Preto', sizeId: 1, size: 'P/M', available: 3, active: true,
      }],
      profiles: { byPieces: {} }, existingKeys: [],
      selection: { pieces: [3], all: false, byColor: ['1'], custom: [], mixed: false, fixed: false, combined: false, sizeIds: [], listingTypes: ['gold_special'] },
    })
    expect(offers[0].config.family_name).toBe('Kit 3 Invisible Low')
    expect(offers[0].name).toContain('Preto')
    expect(offers[0].config.description).toContain('Quantidade: 3 peças')
  })
})
