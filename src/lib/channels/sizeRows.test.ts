import { describe, it, expect } from 'vitest'
import {
  adaptToCategory, applySizeChart, dropForeignRows, fillMissing, preserveOtherSizes, rowBelongsToChart,
} from './sizeRows'

const row = (v: string) => ({ id: 'SIZE_GRID_ROW_ID', value_name: v })
const grid = (v: string) => ({ id: 'SIZE_GRID_ID', value_name: v })
const chart = { id: '200', rows: [{ id: '200:1', sizes: ['P/M'] }, { id: '200:2', sizes: ['G/GG'] }] }
const sizes = [{ sizeId: 1, size: 'P/M' }, { sizeId: 2, size: 'G/GG' }, { sizeId: 3, size: 'XG' }]

describe('trocar de tabela', () => {
  it('preenche só correspondência exata, avisa o resto e apaga linhas da tabela anterior', () => {
    const before = { '1': [row('100:1')], '2': [{ id: 'SIZE', value_name: 'G' }, row('100:2')], '3': [row('100:3')], '9': [row('100:9')] }
    const { next, unmatched } = applySizeChart(before, chart, sizes)
    expect(next['1']).toEqual([row('200:1')])
    expect(next['2']).toEqual([{ id: 'SIZE', value_name: 'G' }, row('200:2')])
    expect(next['3']).toEqual([])
    expect(next['9']).toEqual([]) // tamanho fora da edição também não guarda linha alheia
    expect(unmatched).toEqual(['XG'])
  })

  it('mantém a escolha manual que existe na tabela', () => {
    const { next, unmatched } = applySizeChart({ '3': [row('200:2')] }, chart, sizes)
    expect(next['3']).toEqual([row('200:2')])
    expect(unmatched).toEqual([])
  })

  it('confere a tabela pelo prefixo da linha', () => {
    expect(rowBelongsToChart('200:1', '200')).toBe(true)
    expect(rowBelongsToChart('100:1', '200')).toBe(false)
    expect(dropForeignRows({ '1': [row('100:1')], '2': [row('200:2')] }, '200')).toEqual({ next: { '1': [], '2': [row('200:2')] }, removed: ['1'] })
  })
})

describe('salvar como padrão', () => {
  const saved = { category_id: 'MLB1', common_attributes: [grid('200')], size_attributes: { '1': [row('200:1')], '2': [row('200:2')] } }

  it('preserva os tamanhos não enviados', () => {
    const r = preserveOtherSizes(saved, { category_id: 'MLB1', common_attributes: [grid('200')], size_attributes: { '1': [row('200:2')] } })
    expect(r.size_attributes).toEqual({ '1': [row('200:2')], '2': [row('200:2')] })
  })

  it('oferta sem tabela não apaga a tabela salva', () => {
    const r = preserveOtherSizes(saved, { category_id: 'MLB1', common_attributes: [], size_attributes: {} })
    expect(r.common_attributes).toEqual([grid('200')])
    expect(r.size_attributes).toEqual(saved.size_attributes)
  })

  it('tabela nova remove as linhas antigas dos outros tamanhos; categoria nova não herda nada', () => {
    const r = preserveOtherSizes(saved, { category_id: 'MLB1', common_attributes: [grid('300')], size_attributes: { '1': [row('300:1')] } })
    expect(r.size_attributes).toEqual({ '1': [row('300:1')], '2': [] })
    expect(r.removedRows).toEqual(['2'])
    expect(preserveOtherSizes(saved, { category_id: 'MLB2', size_attributes: {} }).size_attributes).toEqual({})
  })
})

describe('troca de categoria', () => {
  const form = {
    common_attributes: [{ id: 'BRAND' }, { id: 'MATERIAL', name: 'Material', value_type: 'list', values: [{ id: '1', name: 'Algodão' }] }],
    variation_attributes: [{ id: 'SIZE' }],
    size_grid: { grid_attribute_id: 'SIZE_GRID_ID', row_attribute_id: 'SIZE_GRID_ROW_ID' },
  }
  const current = {
    common_attributes: [{ id: 'BRAND', value_name: 'S' }, { id: 'MATERIAL', value_id: '9', value_name: 'Tule' }, { id: 'RISE', value_name: 'Alta' }, grid('200')],
    size_attributes: { '1': [row('200:1')] },
  }

  it('mantém o compatível e a tabela no mesmo domínio', () => {
    const r = adaptToCategory(current, form, true)
    expect(r.common_attributes.map((a) => a.id)).toEqual(['BRAND', 'SIZE_GRID_ID'])
    expect(r.size_attributes).toEqual({ '1': [row('200:1')] })
    expect(r.dropped).toEqual(['Material', 'RISE'])
  })

  it('domínio diferente descarta a tabela e avisa', () => {
    const r = adaptToCategory(current, form, false)
    expect(r.size_attributes).toEqual({})
    expect(r.dropped).toContain('tabela de medidas')
  })

  it('sugestão não sobrescreve o que foi preenchido', () => {
    expect(fillMissing([{ id: 'BRAND', value_name: 'Minha' }], [{ id: 'BRAND', value_name: 'Outra' }, { id: 'MODEL', value_name: 'X' }]))
      .toEqual([{ id: 'BRAND', value_name: 'Minha' }, { id: 'MODEL', value_name: 'X' }])
  })
})
