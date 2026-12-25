/**
 * 바이브 — 휴대폰 파일 선택기에서 .naiv4vibe 고르기, 정보 추출을 바꿨을 때(다시 인코딩 2 Anlas) 알림·되돌리기,
 * 쌓이는 인코딩 정리
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { encodedInfoValues, isVibeFile, useRefs, vibeKey, withVibeEncoding, type Vibe } from '../src/stores/refs'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { infoChangeNote, VIBE_ACCEPT, VibeSheet } from '../src/components/RefSheets'

const V45 = 'nai-diffusion-4-5-full'
const V4C = 'nai-diffusion-4-curated-preview'

function vibe(patch: Partial<Vibe> = {}): Vibe {
  return { id: 1, name: '노을', image: 'IMG', thumb: '', strength: 0.6, infoExtracted: 1, enabled: true, encodings: {}, ...patch }
}

beforeEach(() => {
  useRefs.setState({ vibes: [], charRefs: [] })
  usePrompt.setState({ params: withParamDefaults({ model: V45 }) })
})

describe('.naiv4vibe from the phone file picker', () => {
  it('the picker also offers files the phone types as octet-stream', () => {
    // 고치기 전: 'image/*,.naiv4vibe,application/json' — Capacitor가 .naiv4vibe를 형식으로 못 바꿔 빼서 image/*·json만 골랐다
    expect(VIBE_ACCEPT.split(',')).toContain('application/octet-stream')
    expect(VIBE_ACCEPT.split(',')).toContain('image/*')
  })

  it('reads anything that is not a picture as a vibe file', () => {
    expect(isVibeFile({ name: 'a.naiv4vibe', type: '' })).toBe(true)
    expect(isVibeFile({ name: 'a.naiv4vibe', type: 'application/octet-stream' })).toBe(true)
    expect(isVibeFile({ name: 'a.naiv4vibe.json', type: 'application/json' })).toBe(true)
    // 이름이 바뀌어 확장자가 없어도 그림이 아니면
    expect(isVibeFile({ name: 'download', type: 'application/octet-stream' })).toBe(true)
    expect(isVibeFile({ name: 'a.png', type: 'image/png' })).toBe(false)
    expect(isVibeFile({ name: 'IMG_0001.jpg', type: '' })).toBe(false)
    expect(isVibeFile({ name: 'photo', type: 'image/webp' })).toBe(false)
  })

  const file = (text: string, name: string, type = 'application/octet-stream'): File => new File([text], name, { type })
  const addError = async (f: File): Promise<string> => {
    const e = await useRefs.getState().addVibes([f]).then(() => null, (err: Error) => err)
    return e?.message ?? ''
  }

  it('says in Korean that a file is neither a vibe file nor a picture', async () => {
    // 고치기 전: JSON 오류 문구가 그대로 — "Unexpected token 'P', "PKabc" is not valid JSON"
    expect(await addError(file('PKabc', 'archive.zip', 'application/zip'))).toBe('바이브 파일(.naiv4vibe)이나 그림이 아닙니다')
    expect(await addError(file('hello', 'notes.txt', 'text/plain'))).toBe('바이브 파일(.naiv4vibe)이나 그림이 아닙니다')
    // JSON이어도 인코딩이 없으면 같다
    expect(await addError(file('{"a":1}', 'data.json', 'application/json'))).toBe('바이브 파일(.naiv4vibe)이나 그림이 아닙니다')
    expect(await addError(file('null', 'download'))).toBe('바이브 파일(.naiv4vibe)이나 그림이 아닙니다')
    expect(await addError(file('{"encodings":{"v4-5full":null}}', 'a.naiv4vibe'))).toBe('지원하는 모델의 인코딩이 없습니다')
    expect(useRefs.getState().vibes).toEqual([])
  })

  it('adds a vibe file picked without its extension', async () => {
    const json = JSON.stringify({ name: '노을', encodings: { 'v4-5full': { h: { encoding: 'ENC', params: { information_extracted: 0.7 } } } } })
    await useRefs.getState().addVibes([file(json, 'download')])
    expect(useRefs.getState().vibes).toMatchObject([{ name: '노을', infoExtracted: 0.7, encodings: { [vibeKey(V45, 0.7)]: 'ENC' } }])
  })
})

describe('changing information extracted', () => {
  it('warns when it leaves a value that was encoded', () => {
    const v = vibe({ encodings: { [vibeKey(V45, 1)]: 'E1', [vibeKey(V45, 0.7)]: 'E7' } })
    expect(infoChangeNote(v, V45, 0.95)).toContain('2 Anlas')
    // 다른 인코딩된 값으로 가거나, 처음부터 인코딩이 없던 값에서 움직이면 알리지 않는다
    expect(infoChangeNote(v, V45, 0.7)).toBeNull()
    expect(infoChangeNote({ ...v, infoExtracted: 0.5 }, V45, 0.45)).toBeNull()
    // 원본이 없는 바이브(.naiv4vibe)는 다시 만들 수 없어 생성이 멈춘다고
    expect(infoChangeNote({ ...v, image: '' }, V45, 0.95)).toContain('멈춥니다')
  })

  it('lists the encoded values of this model to go back to', () => {
    const v = vibe({ encodings: { [vibeKey(V45, 1)]: 'E1', [vibeKey(V45, 0.7)]: 'E7', [vibeKey(V4C, 0.5)]: 'X' } })
    expect(encodedInfoValues(v, V45)).toEqual([0.7, 1])
    expect(encodedInfoValues(v, V4C)).toEqual([0.5])
  })

  it('the vibe card offers the encoded values when the current one is not encoded', () => {
    const refs = useRefs.getInitialState()
    const kept = refs.vibes
    refs.vibes = [vibe({ infoExtracted: 0.95, encodings: { [vibeKey(V45, 1)]: 'E1', [vibeKey(V45, 0.7)]: 'E7' } })]
    try {
      const html = renderToString(createElement(VibeSheet, { onClose: () => {} })).replace(/<!-- -->/g, '')
      expect(html).toContain('인코딩된 값')
      expect(html).toContain('>0.70</button>')
      expect(html).toContain('>1.00</button>')
      // 0.05 단위 (고치기 전: 0.01 — 스쳐서 0.01만 바뀌어도 새로 인코딩했다)
      expect(html).toMatch(/step="0.05"/)
      refs.vibes = [vibe({ infoExtracted: 1, encodings: { [vibeKey(V45, 1)]: 'E1' } })]
      expect(renderToString(createElement(VibeSheet, { onClose: () => {} }))).not.toContain('인코딩된 값')
    } finally {
      refs.vibes = kept
    }
  })
})

describe('old encodings do not pile up', () => {
  it('keeps the newest three per model for a vibe with its picture', () => {
    let v = vibe({ encodings: { [vibeKey(V4C, 1)]: 'other model' } })
    for (const ie of [1, 0.9, 0.8, 0.7]) v = { ...v, encodings: withVibeEncoding(v, vibeKey(V45, ie), `E${ie}`) }
    expect(encodedInfoValues(v, V45)).toEqual([0.7, 0.8, 0.9])
    // 다른 모델은 건드리지 않는다
    expect(v.encodings[vibeKey(V4C, 1)]).toBe('other model')
    // 다시 인코딩한 값은 새것이 된다
    v = { ...v, encodings: withVibeEncoding(v, vibeKey(V45, 0.9), 'again') }
    v = { ...v, encodings: withVibeEncoding(v, vibeKey(V45, 0.6), 'E0.6') }
    expect(encodedInfoValues(v, V45)).toEqual([0.6, 0.7, 0.9])
  })

  it('never drops encodings of a vibe without its picture (cannot be made again)', () => {
    let v = vibe({ image: '' })
    for (const ie of [1, 0.9, 0.8, 0.7, 0.6]) v = { ...v, encodings: withVibeEncoding(v, vibeKey(V45, ie), `E${ie}`) }
    expect(encodedInfoValues(v, V45)).toHaveLength(5)
  })

  it('setVibeEncoding uses the same rule', () => {
    useRefs.setState({ vibes: [vibe()] })
    for (const ie of [1, 0.9, 0.8, 0.7]) useRefs.getState().setVibeEncoding(1, vibeKey(V45, ie), `E${ie}`)
    expect(encodedInfoValues(useRefs.getState().vibes[0], V45)).toEqual([0.7, 0.8, 0.9])
  })
})
