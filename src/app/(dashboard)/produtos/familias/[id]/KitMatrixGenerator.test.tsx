// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { KitMatrixGenerator } from './KitMatrixGenerator'
import { MixKitPanel } from '@/components/produtos/mix-kit-panel'

const colors = [{ id: 1, name: 'Preta' }, { id: 2, name: 'Nude' }]
const sizes = [{ id: 11, name: 'P' }]
const planned = {
  errors: [],
  kits: [
    { signature: 'a', name: 'Kit 2 Low Preta', status: 'new', price: 20, pieces: 2, variations: [{ size: 'P' }], skippedSizes: [], warnings: [] },
    { signature: 'b', name: 'Kit 3 Low Preta', status: 'exists', price: 30, pieces: 3, variations: [{ size: 'P' }], skippedSizes: [], warnings: [] },
  ],
}
const respond = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) })

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('telas de kits', () => {
  it('gerador: pré-visualiza, só cria o que é novo e invalida a prévia ao mudar', async () => {
    const calls: any[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string)
      calls.push(body)
      return respond(body.action === 'preview' ? planned : { results: [{ name: 'Kit 2 Low Preta', error: null }] })
    }))
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
    vi.stubGlobal('confirm', confirm)
    render(<KitMatrixGenerator familyId={7} colors={colors} sizes={sizes} mixDefaults={{}} />)
    fireEvent.change(screen.getByLabelText('Preço do kit 2'), { target: { value: '19,90' } })
    fireEvent.click(screen.getByText('Pré-visualizar'))
    await screen.findByText('Criar 1 kit')
    expect(calls[0].request.prices).toEqual({ '2': 19.9 })
    expect(calls[0].request.mixed.rules['5']).toEqual({ minColors: 2, maxPerColor: 3 })

    fireEvent.click(screen.getByText('Criar 1 kit'))
    expect(calls).toHaveLength(1) // recusou a confirmação: nada é criado
    fireEvent.click(screen.getByText('Criar 1 kit'))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1]).toMatchObject({ action: 'generate', selected: ['a'] })

    fireEvent.click(screen.getByText('Pré-visualizar'))
    await screen.findByText('Criar 1 kit')
    fireEvent.click(screen.getByLabelText('P'))
    expect(screen.queryByText('Criar 1 kit')).toBeNull()
  })

  it('sortido: mostra as regras e a composição simulada por nome de cor', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => respond(url.includes('simulacao')
      ? { capacity: 4, possible: true, colors: [{ color_value_id: 1, color: 'Preta', available: 9 }, { color_value_id: 2, color: 'Nude', available: 3 }],
          units: [[{ color_value_id: 1, quantity: 3 }, { color_value_id: 2, quantity: 2 }]] }
      : { familyId: 7, familyName: 'Low', pieces: 5, minColors: 2, maxPerColor: 3, safetyStock: 0, excludedColorIds: [2], colors })))
    render(<MixKitPanel productId={1} canEdit={false} variations={[{ id: 5, label: 'P' }]} />)
    await screen.findByText('Low')
    expect((screen.getByLabelText('Nude') as HTMLInputElement).checked).toBe(false)
    expect(screen.queryByText('Salvar regras')).toBeNull()
    fireEvent.click(screen.getByText('Simular com o estoque atual'))
    await screen.findByText('Kit 1: 3× Preta + 2× Nude')
  })
})
