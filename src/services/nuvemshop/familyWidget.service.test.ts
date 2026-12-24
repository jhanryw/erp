import { describe, it, expect, vi, beforeEach } from 'vitest'
import { clearFamilyWidgetCache, getFamilyWidgetPayload, isRemoteProductAvailable, type FamilyWidgetDeps } from './familyWidget.service'

const CREDS = { storeId: '999', accessToken: 'token-de-teste' }

function remote(id: number, url: string | undefined, stock: (number | null)[] = [5], extra: Record<string, unknown> = {}) {
  return { id, name: { pt: `Produto ${id}` }, variants: stock.map((s) => ({ id: id * 10, stock: s })), images: [{ id: 1, src: `https://cdn.exemplo/${id}.jpg`, position: 1 }], canonical_url: url, ...extra } as any
}

function makeDeps(over: Partial<FamilyWidgetDeps> = {}): FamilyWidgetDeps {
  const mapping = (productId: number, remote: string) => ({ productId, remoteProductId: remote, productRow: null, variantRows: [] })
  const rows = [
    { id: 1, produto_id: 1, product_variation_id: null, external_id: '501', external_variant_id: null, last_stock_synced_at: null },
    { id: 2, produto_id: 2, product_variation_id: null, external_id: '502', external_variant_id: null, last_stock_synced_at: null },
    { id: 3, produto_id: 3, product_variation_id: null, external_id: '503', external_variant_id: null, last_stock_synced_at: null },
    { id: 4, produto_id: 4, product_variation_id: null, external_id: '504', external_variant_id: null, last_stock_synced_at: null },
  ]
  return {
    resolveContext: vi.fn(async () => ({ ok: true, data: { companyId: 1, storeId: '999', integrationId: null, source: 'legacy_env', credentials: CREDS } })) as any,
    findMappings: vi.fn(async (_c: number, remoteId: string) => ({ ok: true, data: remoteId === '501' ? [mapping(1, '501')] : [] })) as any,
    listMappings: vi.fn(async () => ({ ok: true, data: rows })) as any,
    getFamily: vi.fn(async () => ({ groupId: 7, name: 'Nuance', members: [
      { productId: 1, name: 'Preto', color: 'Preto', active: true, wholesaleEnabled: false },
      { productId: 2, name: 'Branco', color: 'Branco', active: true, wholesaleEnabled: false },
      { productId: 3, name: 'Vermelho', color: 'Vermelho', active: true, wholesaleEnabled: false },
      { productId: 4, name: 'Azul', color: 'Azul', active: false, wholesaleEnabled: false },
    ] })) as any,
    getRemoteProduct: vi.fn(async (id: string) => remote(Number(id), `https://loja.exemplo/produtos/p-${id}/`)) as any,
    now: () => 1_000,
    ...over,
  }
}

beforeEach(() => clearFamilyWidgetCache())

describe('widget "Outras cores" — dados da Nuvemshop', () => {
  it('devolve só os OUTROS produtos da família, com cor, URL e miniatura; nada interno do ERP', async () => {
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, makeDeps())
    expect(out.items.map((i) => i.color)).toEqual(['Branco', 'Vermelho'])
    expect(out.items[0]).toEqual({ color: 'Branco', name: 'Produto 502', url: 'https://loja.exemplo/produtos/p-502/', image: 'https://cdn.exemplo/502.jpg' })
    expect(JSON.stringify(out)).not.toMatch(/productId|sku|price|cost|stock|token/i)
  })

  it('não inclui o próprio produto nem irmão inativo no ERP', async () => {
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, makeDeps())
    expect(out.items.map((i) => i.url).join()).not.toContain('p-501')
    expect(out.items.map((i) => i.url).join()).not.toContain('p-504')
  })

  it('oculta irmão sem estoque, despublicado ou sem URL válida', async () => {
    const deps = makeDeps({
      getRemoteProduct: vi.fn(async (id: string) => id === '502' ? remote(502, 'https://loja.exemplo/p-502/', [0, 0]) : remote(503, 'javascript:alert(1)')) as any,
    })
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, deps)).items).toEqual([])
    expect(isRemoteProductAvailable(remote(1, 'https://x/', [3], { published: false }))).toBe(false)
    expect(isRemoteProductAvailable(remote(1, 'https://x/', [null]))).toBe(true)
  })

  it('falha ao ler um irmão na Nuvemshop não derruba os demais', async () => {
    const deps = makeDeps({
      getRemoteProduct: vi.fn(async (id: string) => { if (id === '502') throw new Error('timeout'); return remote(503, 'https://loja.exemplo/p-503/') }) as any,
    })
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, deps)
    expect(out.items.map((i) => i.color)).toEqual(['Vermelho'])
  })

  it('loja desconhecida, produto não mapeado ou ids inválidos → lista vazia (sem sondagem)', async () => {
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, makeDeps({ resolveContext: vi.fn(async () => ({ ok: true, data: null })) as any }))).items).toEqual([])
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '777' }, makeDeps())).items).toEqual([])
    expect((await getFamilyWidgetPayload({ storeId: 'abc', remoteProductId: '501' }, makeDeps())).items).toEqual([])
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '5; drop' }, makeDeps())).items).toEqual([])
  })

  it('produto sem grupo (ou sem irmãos) → lista vazia, sem chamar a Nuvemshop', async () => {
    const deps = makeDeps({ getFamily: vi.fn(async () => null) as any })
    expect((await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, deps)).items).toEqual([])
    expect(deps.getRemoteProduct).not.toHaveBeenCalled()
  })

  it('usa cache por 5 minutos (uma só consulta à Nuvemshop por irmão)', async () => {
    let t = 1_000
    const deps = makeDeps({ now: () => t })
    await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, deps)
    await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, deps)
    expect(deps.getRemoteProduct).toHaveBeenCalledTimes(2) // 2 irmãos, 1 rodada
    t += 6 * 60 * 1000
    await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, deps)
    expect(deps.getRemoteProduct).toHaveBeenCalledTimes(4)
  })

  it('sem miniatura na loja → item continua com o link e o rótulo da cor', async () => {
    const deps = makeDeps({ getRemoteProduct: vi.fn(async (id: string) => ({ ...remote(Number(id), `https://loja.exemplo/p-${id}/`), images: [] })) as any })
    const out = await getFamilyWidgetPayload({ storeId: '999', remoteProductId: '501' }, deps)
    expect(out.items[0].image).toBeNull()
    expect(out.items[0].color).toBe('Branco')
  })
})
