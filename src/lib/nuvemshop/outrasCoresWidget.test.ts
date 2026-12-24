// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { OUTRAS_CORES_WIDGET_SOURCE } from './outrasCoresWidget'

function load() { new Function(OUTRAS_CORES_WIDGET_SOURCE).call(window) }
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => { document.body.innerHTML = ''; document.head.innerHTML = '' })
afterEach(() => { vi.unstubAllGlobals() })

describe('script "Outras cores disponíveis"', () => {
  it('desenha uma miniatura com link por cor e usa só textContent (sem HTML injetado)', async () => {
    document.body.innerHTML = '<div data-outras-cores data-product-id="501" data-store-id="999" data-api="https://erp.exemplo"></div>'
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ items: [
      { color: 'Branco', name: 'P', url: 'https://loja.exemplo/p-502/', image: 'https://cdn.exemplo/502.jpg' },
      { color: '<img src=x onerror=alert(1)>', name: 'P', url: 'https://loja.exemplo/p-503/', image: null },
    ] }) }))
    vi.stubGlobal('fetch', fetchMock)
    load(); await flush()
    expect(fetchMock).toHaveBeenCalledWith('https://erp.exemplo/api/public/familia?np=501&store=999', { method: 'GET', credentials: 'omit' })
    const links = document.querySelectorAll('a.sc-oc-item')
    expect(links.length).toBe(2)
    expect(links[0].getAttribute('href')).toBe('https://loja.exemplo/p-502/')
    expect(links[0].querySelector('img')?.getAttribute('src')).toBe('https://cdn.exemplo/502.jpg')
    expect(document.querySelector('.sc-oc-title')?.textContent).toBe('Outras cores disponíveis')
    expect(document.querySelectorAll('img[onerror]').length).toBe(0)
    expect(links[1].textContent).toContain('<img src=x')
    // sem miniatura → quadrado com a inicial, NUNCA um <img> quebrado
    expect(links[1].querySelector('img')).toBeNull()
    expect(links[1].querySelector('.sc-oc-noimg')?.textContent).toBe('<')
  })

  it('imagem nula, relativa ou data: não gera <img>; link relativo é descartado', async () => {
    document.body.innerHTML = '<div data-outras-cores data-product-id="501" data-api="https://erp.exemplo"></div>'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ items: [
      { color: 'Lilás', name: 'L', url: 'https://loja.exemplo/l/', image: null },
      { color: 'Bege', name: 'B', url: 'https://loja.exemplo/b/', image: '/relativa.jpg' },
      { color: 'Rosa', name: 'R', url: 'https://loja.exemplo/r/', image: 'data:image/png;base64,AAAA' },
      { color: 'Azul', name: 'A', url: '/so-relativo/', image: 'https://cdn.exemplo/a.jpg' },
    ] }) })))
    load(); await flush()
    expect(document.querySelectorAll('img').length).toBe(0)
    expect(document.querySelectorAll('a.sc-oc-item').length).toBe(3) // o de URL relativa foi descartado
    expect([...document.querySelectorAll('.sc-oc-noimg')].map((e) => e.textContent)).toEqual(['L', 'B', 'R'])
  })

  it('ignora URLs que não sejam http(s) e não desenha nada se não sobrar item', async () => {
    document.body.innerHTML = '<div data-outras-cores data-product-id="501" data-api="https://erp.exemplo"></div>'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ items: [{ color: 'X', name: 'X', url: 'javascript:alert(1)', image: null }] }) })))
    load(); await flush()
    expect(document.querySelector('.sc-oc')).toBeNull()
  })

  it('sem irmãos, sem placeholder, erro de rede ou resposta de erro → nada na página e nenhuma exceção', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ items: [] }) })))
    document.body.innerHTML = '<div data-outras-cores data-product-id="1" data-api="https://erp.exemplo"></div>'
    load(); await flush()
    expect(document.querySelector('.sc-oc')).toBeNull()

    document.body.innerHTML = ''
    expect(() => load()).not.toThrow()

    document.body.innerHTML = '<div data-outras-cores data-product-id="1" data-api="https://erp.exemplo"></div>'
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rede') }))
    expect(() => load()).not.toThrow(); await flush()
    expect(document.querySelector('.sc-oc')).toBeNull()
  })

  it('usa window.LS quando o tema não preenche os atributos e não roda duas vezes', async () => {
    ;(window as any).LS = { product: { id: 321 }, store: { id: 999 } }
    document.body.innerHTML = '<div data-outras-cores data-api="https://erp.exemplo"></div>'
    const fetchMock = vi.fn(async (_url: string) => ({ ok: true, json: async () => ({ items: [] }) }))
    vi.stubGlobal('fetch', fetchMock)
    load(); load(); await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain('np=321&store=999')
    delete (window as any).LS
  })
})
