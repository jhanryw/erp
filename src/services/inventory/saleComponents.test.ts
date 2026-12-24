import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }))

import { describeSoldComponents } from './saleComponents'
import { capListingQuantity } from '@/services/channels/listings.service'

const sku = (id: number) => `SKU${id}`

describe('componentes consumidos em vendas de kit', () => {
  it('kit estático: uma linha por composição', () => {
    expect(describeSoldComponents([
      { sale_item_id: 1, component_product_variation_id: 2, quantity: 2 },
      { sale_item_id: 1, component_product_variation_id: 1, quantity: 3 },
    ], sku)).toBe('3× SKU1 · 2× SKU2')
  })

  it('vários sortidos: separados por kit', () => {
    expect(describeSoldComponents([
      { sale_item_id: 1, component_product_variation_id: 1, quantity: 2, kit_unit_index: 2 },
      { sale_item_id: 1, component_product_variation_id: 2, quantity: 2, kit_unit_index: 1 },
    ], sku)).toBe('Kit 1: 2× SKU2 | Kit 2: 2× SKU1')
  })
})

describe('limite anunciado por oferta', () => {
  it('só reduz a quantidade; nunca aumenta', () => {
    expect(capListingQuantity(50, null)).toBe(50)
    expect(capListingQuantity(50, 10)).toBe(10)
    expect(capListingQuantity(3, 10)).toBe(3)
    expect(capListingQuantity(3, 0)).toBe(0)
  })
})
