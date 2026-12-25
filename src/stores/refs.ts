import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { debouncedIdbStorage, done, idbStorage, openIdb, txDone, type KvCodec } from '../lib/db'
import { makeThumb, pngDataUrl, toPngBase64 } from '../lib/image'
import { uid } from '../lib/util'
import type { ReferenceType } from '../nai/reference'
import { toastLoadFailed } from './toast'

export interface Vibe {
  id: number
  name: string
  /** 원본 PNG base64. .naiv4vibe에서 가져온 바이브는 원본이 없을 수 있다 ('') */
  image: string
  thumb: string
  strength: number
  infoExtracted: number
  enabled: boolean
  /** `${model}|${infoExtracted}` → 인코딩된 바이브 base64 (encode-vibe 결과 캐시) */
  encodings: Record<string, string>
}

/** costume(의상)은 V5 전용 */
export type RefType = ReferenceType

export interface CharRef {
  id: number
  name: string
  image: string
  thumb: string
  type: RefType
  /** "같은 의상 선호" (V5, 캐릭터 계열만). 없으면 종류별 기본값 */
  sameOutfit?: boolean
  strength: number
  fidelity: number
  enabled: boolean
}

export function vibeKey(model: string, infoExtracted: number): string {
  return `${model}|${infoExtracted}`
}

/** 이 바이브에 이 모델로 인코딩해 둔 정보 추출값들 (작은 것부터) */
export function encodedInfoValues(v: Pick<Vibe, 'encodings'>, model: string): number[] {
  const prefix = `${model}|`
  return Object.keys(v.encodings)
    .filter((k) => k.startsWith(prefix))
    .map((k) => Number(k.slice(prefix.length)))
    .filter((x) => Number.isFinite(x))
    .sort((a, b) => a - b)
}

/** 원본 그림이 있는 바이브는 모델마다 최근 인코딩을 이만큼만 남긴다 — 정보 추출값을 바꿀 때마다 쌓이지 않게 (원본으로 다시 만들 수 있다) */
const KEEP_ENCODINGS_PER_MODEL = 3

/** 인코딩을 더한 encodings — 새 것을 맨 뒤에 두고, 원본이 있으면 같은 모델의 오래된 것을 지운다 (원본이 없으면 지우지 않는다) */
export function withVibeEncoding(v: Pick<Vibe, 'image' | 'encodings'>, key: string, data: string): Record<string, string> {
  const next = { ...v.encodings }
  delete next[key]
  next[key] = data
  if (!v.image) return next
  const model = key.slice(0, key.lastIndexOf('|') + 1)
  const same = Object.keys(next).filter((k) => k.slice(0, k.lastIndexOf('|') + 1) === model)
  for (const k of same.slice(0, Math.max(0, same.length - KEEP_ENCODINGS_PER_MODEL))) delete next[k]
  return next
}

/**
 * 고른 파일이 .naiv4vibe(이미 인코딩된 바이브)인지 — 휴대폰 파일 선택기는 이 확장자를 모르는 형식(octet-stream)으로 주거나
 * 이름에 .json을 붙이기도 해서, 그림이 아니면 바이브 파일로 읽는다
 */
export function isVibeFile(f: Pick<File, 'name' | 'type'>): boolean {
  if (/\.naiv4vibe$/i.test(f.name) || f.type === 'application/json' || /\.json$/i.test(f.name)) return true
  return !f.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(f.name)
}

interface RefsState {
  vibes: Vibe[]
  charRefs: CharRef[]
  hydrated: boolean
  addVibes: (files: File[]) => Promise<void>
  patchVibe: (id: number, p: Partial<Omit<Vibe, 'id'>>) => void
  setVibeEncoding: (id: number, key: string, data: string) => void
  removeVibe: (id: number) => void
  addCharRefs: (files: File[]) => Promise<void>
  /** 이미 가진 이미지(히스토리 등)를 레퍼런스·바이브로 추가 */
  addCharRefFrom: (src: Blob, name: string, type: RefType) => Promise<void>
  addVibeFrom: (src: Blob, name: string) => Promise<void>
  /** 메타데이터의 인코딩된 바이브를 그대로 되살린다 — 지금 켜 둔 바이브는 끄고 이것들만 켠다 */
  restoreVibes: (vibes: { encoded: string; strength: number; infoExtracted: number }[], model: string) => void
  duplicateCharRef: (id: number) => void
  setAllCharRefs: (enabled: boolean) => void
  patchCharRef: (id: number, p: Partial<Omit<CharRef, 'id'>>) => void
  removeCharRef: (id: number) => void
}

type RefsData = Pick<RefsState, 'vibes' | 'charRefs'>
type VibeBody = Pick<Vibe, 'image' | 'encodings'>

/**
 * 바이브·레퍼런스 저장 형식 — 그림 본문(원본 base64·인코딩)은 kv에 항목마다 따로 두고(`이름:vibe:id`·`이름:ref:id`),
 * 이름 칸에는 그 밖의 것(이름·강도·켜짐·썸네일)만 JSON으로 둔다. 바꿀 때는 본문이 바뀐 항목만 다시 쓴다 —
 * 예전에는 켜고 끄기·강도 하나에도 모든 그림 base64를 한 JSON으로 다시 만들어 썼다 (수십 MB, 폰에서 0.3초 넘게 멈춤).
 * 본문과 이름 칸은 한 트랜잭션으로 써서 어긋나지 않는다. 예전 형식(그림이 이름 칸 JSON 안에 있음)도 그대로 읽고,
 * 처음 바꿀 때 새 형식으로 옮긴다
 */
export const REFS_FORMAT = 2

function bodyKey(name: string, kind: 'vibe' | 'ref', id: number): string {
  return `${name}:${kind}:${id}`
}

export function refsCodec(): KvCodec<RefsData> {
  /** 디스크에 있는 본문 (열쇠 → 쓴 값). 같은 값(같은 참조)이면 다시 쓰지 않는다 */
  const written = new Map<string, VibeBody | string>()
  return {
    async read(name) {
      const raw = await idbStorage.getItem(name)
      // 무엇이 디스크에 있는지 모르면 다음 쓰기가 본문을 모두 다시 쓴다
      written.clear()
      if (!raw) return null
      const stored = JSON.parse(raw) as { state: RefsData; version?: number; format?: number }
      if (stored.format !== REFS_FORMAT) return stored
      const vibes = Array.isArray(stored.state?.vibes) ? stored.state.vibes : []
      const charRefs = Array.isArray(stored.state?.charRefs) ? stored.state.charRefs : []
      const kv = (await openIdb()).transaction('kv').objectStore('kv')
      const keys = [...vibes.map((v) => bodyKey(name, 'vibe', v.id)), ...charRefs.map((r) => bodyKey(name, 'ref', r.id))]
      const bodies = await Promise.all(keys.map((k) => done(kv.get(k)) as Promise<VibeBody | string | undefined>))
      keys.forEach((k, i) => {
        const b = bodies[i]
        if (b !== undefined) written.set(k, b)
      })
      const state: RefsData = {
        vibes: vibes.map((v, i) => {
          const b = bodies[i] as VibeBody | undefined
          return { ...v, image: typeof b?.image === 'string' ? b.image : '', encodings: b?.encodings && typeof b.encodings === 'object' ? b.encodings : {} }
        }),
        charRefs: charRefs.map((r, i) => {
          const b = bodies[vibes.length + i]
          return { ...r, image: typeof b === 'string' ? b : '' }
        })
      }
      return { state, ...(stored.version !== undefined ? { version: stored.version } : {}) }
    },
    async write(name, value) {
      const vibes = Array.isArray(value.state.vibes) ? value.state.vibes : []
      const charRefs = Array.isArray(value.state.charRefs) ? value.state.charRefs : []
      if (new Set(vibes.map((v) => v.id)).size < vibes.length || new Set(charRefs.map((r) => r.id)).size < charRefs.length) {
        // id가 겹치면(손본 백업 등) 항목마다 따로 둘 수 없다 — 예전처럼 한 JSON에 모두 담는다
        const db = await openIdb()
        const tx = db.transaction('kv', 'readwrite')
        const kv = tx.objectStore('kv')
        for (const k of written.keys()) kv.delete(k)
        kv.put(JSON.stringify(value), name)
        await txDone(tx)
        written.clear()
        return
      }
      const next = new Map<string, VibeBody | string>()
      const changed: [string, VibeBody | string][] = []
      const meta: RefsData = {
        vibes: vibes.map(({ image, encodings, ...rest }) => {
          const k = bodyKey(name, 'vibe', rest.id)
          const old = written.get(k) as VibeBody | undefined
          // 본문이 그대로면(같은 참조) 지난번에 쓴 것을 그대로 둔다
          const body: VibeBody = old && typeof old === 'object' && old.image === image && old.encodings === encodings ? old : { image, encodings }
          next.set(k, body)
          if (body !== old) changed.push([k, body])
          return rest as Vibe
        }),
        charRefs: charRefs.map(({ image, ...rest }) => {
          const k = bodyKey(name, 'ref', rest.id)
          next.set(k, image)
          if (written.get(k) !== image) changed.push([k, image])
          return rest as CharRef
        })
      }
      const db = await openIdb()
      const tx = db.transaction('kv', 'readwrite')
      const kv = tx.objectStore('kv')
      for (const [k, body] of changed) kv.put(body, k)
      for (const k of written.keys()) if (!next.has(k)) kv.delete(k)
      kv.put(JSON.stringify({ state: meta, version: value.version, format: REFS_FORMAT }), name)
      await txDone(tx)
      // 다 쓴 뒤에만 기억한다 — 실패하면 다음에 같은 본문을 다시 쓴다
      written.clear()
      for (const [k, b] of next) written.set(k, b)
    },
    async remove(name) {
      const db = await openIdb()
      const tx = db.transaction('kv', 'readwrite')
      const kv = tx.objectStore('kv')
      kv.delete(name)
      kv.delete(IDBKeyRange.bound(`${name}:`, `${name}:\uffff`))
      await txDone(tx)
      written.clear()
    }
  }
}

/** 이번 실행에서 IndexedDB 의 바이브·레퍼런스를 불러오지 못했는지 (백업이 빈 목록을 지금 것으로 담지 않게) */
let loadFailed = false
export function refsLoadFailed(): boolean {
  return loadFailed
}
/**
 * 저장된 것을 불러온 뒤에만 저장한다. 불러오기 전이나 실패한 뒤에 저장하면 빈 목록(과 이번에 더한 것)이
 * 저장된 바이브·레퍼런스를 덮어써, 다시 시작해도 되살릴 수 없다
 */
let loaded = false

export const useRefs = create<RefsState>()(
  persist(
    (set) => ({
      vibes: [],
      charRefs: [],
      hydrated: false,
      addVibes: async (files) => {
        for (const f of files) {
          if (isVibeFile(f)) {
            const vibe = await parseVibeFile(f)
            set((s) => ({ vibes: [...s.vibes, vibe] }))
            continue
          }
          const { base64 } = await toPngBase64(f, 1536)
          const vibe: Vibe = {
            id: uid(),
            name: f.name.replace(/\.[^.]+$/, ''),
            image: base64,
            thumb: await makeThumb(pngDataUrl(base64), 256),
            strength: 0.6,
            infoExtracted: 1,
            enabled: true,
            encodings: {}
          }
          set((s) => ({ vibes: [...s.vibes, vibe] }))
        }
      },
      patchVibe: (id, p) =>
        set((s) => ({ vibes: s.vibes.map((v) => (v.id === id ? { ...v, ...p } : v)) })),
      setVibeEncoding: (id, key, data) =>
        set((s) => ({
          vibes: s.vibes.map((v) =>
            v.id === id ? { ...v, encodings: withVibeEncoding(v, key, data) } : v
          )
        })),
      removeVibe: (id) => set((s) => ({ vibes: s.vibes.filter((v) => v.id !== id) })),
      addCharRefs: async (files) => {
        for (const f of files) {
          const { base64 } = await toPngBase64(f, 2048)
          const ref: CharRef = {
            id: uid(),
            name: f.name.replace(/\.[^.]+$/, ''),
            image: base64,
            thumb: await makeThumb(pngDataUrl(base64), 256),
            type: 'character&style',
            strength: 1,
            fidelity: 1,
            enabled: true
          }
          set((s) => ({ charRefs: [...s.charRefs, ref] }))
        }
      },
      addCharRefFrom: async (src, name, type) => {
        const { base64 } = await toPngBase64(src, 2048)
        const ref: CharRef = {
          id: uid(),
          name,
          image: base64,
          thumb: await makeThumb(pngDataUrl(base64), 256),
          type,
          strength: 1,
          fidelity: 1,
          enabled: true
        }
        set((s) => ({ charRefs: [...s.charRefs, ref] }))
      },
      addVibeFrom: async (src, name) => {
        const { base64 } = await toPngBase64(src, 1536)
        const vibe: Vibe = {
          id: uid(),
          name,
          image: base64,
          thumb: await makeThumb(pngDataUrl(base64), 256),
          strength: 0.6,
          infoExtracted: 1,
          enabled: true,
          encodings: {}
        }
        set((s) => ({ vibes: [...s.vibes, vibe] }))
      },
      restoreVibes: (vibes, model) =>
        set((s) => ({
          vibes: [
            ...s.vibes.map((v) => ({ ...v, enabled: false })),
            ...vibes.map(
              (v, i): Vibe => ({
                id: uid(),
                name: `복원한 바이브 ${i + 1}`,
                // 원본 그림이 없다 — 이 모델·정보 추출값의 인코딩으로만 쓸 수 있다
                image: '',
                thumb: '',
                strength: v.strength,
                infoExtracted: v.infoExtracted,
                enabled: true,
                encodings: { [vibeKey(model, v.infoExtracted)]: v.encoded }
              })
            )
          ]
        })),
      duplicateCharRef: (id) =>
        set((s) => {
          const i = s.charRefs.findIndex((r) => r.id === id)
          if (i < 0) return s
          const copy = { ...s.charRefs[i], id: uid() }
          return { charRefs: [...s.charRefs.slice(0, i + 1), copy, ...s.charRefs.slice(i + 1)] }
        }),
      setAllCharRefs: (enabled) => set((s) => ({ charRefs: s.charRefs.map((r) => ({ ...r, enabled })) })),
      patchCharRef: (id, p) =>
        set((s) => ({ charRefs: s.charRefs.map((r) => (r.id === id ? { ...r, ...p } : r)) })),
      removeCharRef: (id) => set((s) => ({ charRefs: s.charRefs.filter((r) => r.id !== id) }))
    }),
    {
      name: 'naip-refs',
      // 강도 슬라이더를 끄는 동안 그림까지 매번 다시 쓰지 않도록 모아서 저장한다
      storage: debouncedIdbStorage<RefsData>(400, { canWrite: () => loaded, label: '바이브·레퍼런스', codec: refsCodec() }),
      partialize: (s) => ({ vibes: s.vibes, charRefs: s.charRefs }),
      // 불러오지 못해도 hydrated 는 true 가 된다(화면은 빈 목록으로 쓴다) — 실패는 refsLoadFailed 로 따로 알린다.
      // 그때는 이번 실행 동안 저장하지 않는다 (저장된 것은 그대로 두고, 다시 시작하면 다시 불러온다)
      onRehydrateStorage: () => {
        loadFailed = false
        loaded = false
        return (state, error) => {
          loadFailed = !state || error !== undefined
          loaded = !loadFailed
          if (loadFailed) {
            console.warn('바이브·레퍼런스를 불러오지 못했습니다', error)
            toastLoadFailed('바이브·레퍼런스')
          }
          useRefs.setState({ hydrated: true })
        }
      }
    }
  )
)

/** .naiv4vibe 파일명 속 모델 키 → API 모델 id */
const VIBE_MODEL_KEYS: Record<string, string> = {
  'v4-5full': 'nai-diffusion-4-5-full',
  'v4-5curated': 'nai-diffusion-4-5-curated',
  v4full: 'nai-diffusion-4-full',
  v4curated: 'nai-diffusion-4-curated-preview'
}

interface VibeFileJson {
  name?: string
  image?: string
  thumbnail?: string
  encodings?: Record<string, Record<string, { encoding?: string; params?: { information_extracted?: number } } | null> | null>
  importInfo?: { information_extracted?: number; strength?: number }
}

/**
 * NovelAI 웹에서 내보낸 .naiv4vibe (이미 인코딩된 바이브) 가져오기 — 재인코딩 비용이 들지 않는다.
 * 구조: { name, image?(base64), encodings: { [모델키]: { [해시]: { encoding, params: { information_extracted } } } } }
 */
async function parseVibeFile(file: File): Promise<Vibe> {
  // 그림이 아닌 파일은 모두 여기로 온다 — zip·txt 같은 것도 JSON 오류 문구(영어) 대신 이렇게 알린다
  const notVibe = new Error('바이브 파일(.naiv4vibe)이나 그림이 아닙니다')
  let data: VibeFileJson | null
  try {
    data = JSON.parse(await file.text()) as VibeFileJson | null
  } catch {
    throw notVibe
  }
  if (!data || typeof data !== 'object' || !data.encodings || typeof data.encodings !== 'object') throw notVibe
  const encodings: Record<string, string> = {}
  let firstIe: number | null = null
  for (const [modelKey, byHash] of Object.entries(data.encodings)) {
    const model = VIBE_MODEL_KEYS[modelKey]
    if (!model || !byHash || typeof byHash !== 'object') continue
    for (const entry of Object.values(byHash)) {
      if (!entry || typeof entry.encoding !== 'string' || !entry.encoding) continue
      const ie = entry.params?.information_extracted ?? 1
      firstIe ??= ie
      encodings[vibeKey(model, ie)] = entry.encoding
    }
  }
  if (!Object.keys(encodings).length) throw new Error('지원하는 모델의 인코딩이 없습니다')
  const image = typeof data.image === 'string' ? data.image.replace(/^data:[^,]+,/, '') : ''
  const thumbSrc = image ? pngDataUrl(image) : typeof data.thumbnail === 'string' ? data.thumbnail : undefined
  return {
    id: uid(),
    name: (typeof data.name === 'string' ? data.name : file.name).replace(/\.naiv4vibe$/i, ''),
    image,
    thumb: thumbSrc ? await makeThumb(thumbSrc, 256).catch(() => '') : '',
    strength: data.importInfo?.strength ?? 0.6,
    infoExtracted: data.importInfo?.information_extracted ?? firstIe ?? 1,
    enabled: true,
    encodings
  }
}
