import { describe, it, expect, vi } from 'vitest'
import { runInboundCycle } from './inboundCycle.service'

describe('aviso de evento dead', () => {
  const event = { id: 7, company_id: 1, integration_id: 5, topic: 'orders_v2', resource: '/orders/10', attempts: 6 }
  const run = async (fail: boolean, alertDead: (ids: number[]) => Promise<void>) => {
    const repo = { claim: async () => [event], finish: async () => true, enqueue: vi.fn() }
    const processOrder = async () => { if (fail) throw new Error('boom'); return { action: 'ignored' } }
    return runInboundCycle('t', { inbound: { repo, processOrder } as never, alertDead })
  }

  it('avisa só quando o evento morre e uma falha no aviso não derruba o ciclo', async () => {
    const alert = vi.fn(async () => { throw new Error('push fora') })
    expect((await run(true, alert)).inbound.dead).toBe(1)
    expect(alert).toHaveBeenCalledWith([7])
    const none = vi.fn(async () => {})
    await run(false, none)
    expect(none).not.toHaveBeenCalled()
  })
})
