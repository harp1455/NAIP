import { describe, it, expect, vi } from 'vitest'
import { McpBudget, BudgetStop } from '../src/mcpBudget'
import type { Decision, Quote } from '../src/mcpApproval'
import type { SubscriptionInfo } from '../src/nai/types'
import { estimateAnlas } from '../src/nai/anlas'

function fixture(cap = 100, decision: Decision = 'approved') {
  let live = true,
    account = true
  const ask = vi.fn(async (_quote: Quote) => decision)
  const ctrl = new AbortController()
  const b = new McpBudget({ ready: () => true, live: () => live, ask }, cap, () => account)
  let percent = 100,
    charRefCount = 0,
    expired = false
  const read = vi.fn(async (): Promise<SubscriptionInfo> => ({
    tier: 'opus',
    anlasFixed: 500,
    anlasPurchased: 0,
    expired,
    usage: { percent, isNegative: false, timeUntilNextPercent: 2 }
  }))
  const send = (key = 'image0', count = 1) =>
    b.check(key, ctrl.signal, read, (basis) => {
      const each = estimateAnlas({
        model: 'nai-diffusion-5-full',
        steps: 28,
        width: 1024,
        height: 1024,
        batchCount: 1,
        isOpus: basis.opus,
        opusUsageExhausted: basis.exhausted,
        charRefCount
      }).total
      return {
        model: 'nai-diffusion-5-full',
        width: 1024,
        height: 1024,
        steps: 28,
        count,
        cost: count * each,
        next: each
      }
    })
  return {
    send,
    read,
    ask,
    b,
    ctrl,
    expire: () => {
      expired = true
    },
    disconnect: () => {
      live = false
    },
    swap: () => {
      account = false
    },
    deplete: () => {
      percent = 0
    },
    ref: () => {
      charRefCount = 1
    }
  }
}
describe('MCP generation budget', () => {
  it('checks each V5 frame, quotes only the remainder and reuses one decision within a batch', async () => {
    const f = fixture()
    await f.send('image0', 3)
    expect(f.ask).not.toHaveBeenCalled()
    f.deplete()
    await f.send('image1', 2)
    await f.send('image2')
    expect(f.ask).toHaveBeenCalledTimes(1)
    expect(f.ask.mock.calls[0][0].count).toBe(2)
    expect(f.b.estimate).toBe(f.ask.mock.calls[0][0].cost)
    expect(f.read).toHaveBeenCalledTimes(4)
  })
  it('zero cap fails closed on quota exhaustion and never requests a charge', async () => {
    const f = fixture(0)
    await f.send()
    f.deplete()
    await expect(f.send()).rejects.toThrow(BudgetStop)
    expect(f.ask).not.toHaveBeenCalled()
  })
  it.each(['denied', 'expired', 'cancelled', 'unavailable'] as const)('never sends on %s', async (d) => {
    const f = fixture(100, d)
    f.ref()
    await expect(f.send()).rejects.toThrow(BudgetStop)
    expect(f.b.state).toBe(d)
  })
  it('denies approval after account changes and when disconnected', async () => {
    for (const op of ['swap', 'disconnect'] as const) {
      const f = fixture()
      f.expire()
      f.ask.mockImplementationOnce(async () => {
        f[op]()
        return 'approved'
      })
      await expect(f.send()).rejects.toThrow(BudgetStop)
    }
  })
  it('does not reuse old free status on network failure', async () => {
    const f = fixture()
    await f.send()
    f.read.mockRejectedValueOnce(new Error('offline'))
    await expect(f.send()).rejects.toThrow(BudgetStop)
    expect(f.b.state).toBe('unknown')
  })
  it('checks cost increases after approval, including references', async () => {
    const f = fixture()
    f.ref()
    f.ask.mockImplementationOnce(async () => {
      f.deplete()
      return 'approved'
    })
    await expect(f.send()).rejects.toThrow(BudgetStop)
    expect(f.b.state).toBe('limit')
  })
  it('stays approved after a paid approval even when the rest turns free', async () => {
    const f = fixture()
    f.deplete()
    await f.send('image0', 2)
    expect(f.b.state).toBe('approved')
    // 남은 장의 값이 0으로 매겨져도 이미 유료로 승인한 주문이다
    await f.b.check('image1', f.ctrl.signal, f.read, () => ({ model: 'nai-diffusion-5-full', width: 1024, height: 1024, steps: 28, count: 1, cost: 0, next: 0 }))
    expect(f.b.state).toBe('approved')
  })
  it('settles finished once with the first result', async () => {
    const f = fixture()
    f.b.finish({ done: 1, failed: 0, error: false })
    f.b.finish({ done: 9, failed: 9, error: true })
    await f.b.finished
    expect(f.b.result).toEqual({ done: 1, failed: 0, error: false })
  })
  it('rejects over-budget combinations of encoding and image costs', async () => {
    const f = fixture(6)
    await f.b.check('vibe0', f.ctrl.signal, f.read, () => ({
      cost: 2,
      next: 2,
      model: 'nai-diffusion-4-5-full',
      width: 832,
      height: 1216,
      steps: 28,
      count: 1
    }))
    f.ref()
    await expect(f.send()).rejects.toThrow(BudgetStop)
    expect(f.ask).toHaveBeenCalledTimes(1)
  })
})
