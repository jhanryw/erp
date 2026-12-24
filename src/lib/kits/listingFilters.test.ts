import { describe, expect, it } from 'vitest'
import { filterListings, type CatalogListing } from './listingFilters'

const row = (id: number, patch: Partial<CatalogListing>): CatalogListing => ({
  id, provider: 'mercadolivre', externalListingId: null, status: 'active', productId: id, productName: `P${id}`, variationLabel: null,
  familyId: 1, familyName: 'Low', kind: 'unit', pieces: 1, available: 0, maxQuantity: null, advertisable: 0, published: null, ...patch,
})
const rows = [row(1, {}), row(2, { kind: 'mixed', pieces: 5 }), row(3, { kind: 'single_color', pieces: 5, familyId: 2 }), row(4, { familyId: null })]
const ids = (f: Parameters<typeof filterListings>[1]) => filterListings(rows, f).map((r) => r.id)

describe('filtros de anúncios', () => {
  it('família (inclusive sem família), produto, modalidade e peças se combinam', () => {
    expect(ids({})).toEqual([1, 2, 3, 4])
    expect(ids({ familyId: 1 })).toEqual([1, 2])
    expect(ids({ familyId: 'none' })).toEqual([4])
    expect(ids({ productId: 3 })).toEqual([3])
    expect(ids({ pieces: 5 })).toEqual([2, 3])
    expect(ids({ pieces: 5, kind: 'mixed' })).toEqual([2])
    expect(ids({ familyId: 2, kind: 'mixed' })).toEqual([])
  })
})
