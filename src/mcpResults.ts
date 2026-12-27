import { check, id, integer, name, RequestError, requireIdle, short, unchanged, type Handler } from './mcpCore'
import { toastPromptReplaced } from './components/PresetSwitchDialog'
import { applyImport, availableParts, castCreates, defaultCastFrom, defaultParts, fromSnapshot, importLoses, type CastFrom, type ImportPart } from './lib/apply'
import { paramsView, ucPresetName } from './mcpParams'
import { getBlob, getMeta, getMetas, listMeta, type HistoryMeta, type ImageKind, type SettingsSnapshot } from './lib/db'
import { isRestoring } from './lib/restoring'
import type { UcPresetIndex } from './nai/types'
import { getStorage } from './storage'
import type { HistoryQuery } from './storage/history-repo'
import { estimateCurrent, useGeneration } from './stores/generation'
import { shouldAskUnfav, unfavQuestion, useHistory, type PruneRisk } from './stores/history'
import { useCharacters } from './stores/characters'
import { usePrompt } from './stores/prompt'
import { useSettings } from './stores/settings'
import { toast } from './stores/toast'

/**
 * 결과 기록(히스토리) — 목록·한 장 읽기·이미지 한 장 보내기·즐겨찾기.
 * 썸네일·원본 경로(saved)·요청 id·프로젝트 표시는 돌려주지 않는다. 결과 화면의 "본 그림" 표시도 건드리지 않는다
 */

const KINDS: readonly ImageKind[] = ['t2i', 'i2i', 'inpaint', 'director', 'upscale']
const RESTORING = '백업 복원 중입니다. 끝난 뒤 다시 요청하세요.'

/** 목록은 글을 짧게 — 50장에 캐릭터 6명씩 한글로 꽉 차도 WebSocket 한도(3 MiB)의 절반쯤. 한 장 읽기는 8000자까지 */
const LIST_CAP = { prompt: 2000, negative: 1000, char: 800, charNegative: 400 }
const DETAIL_CAP = { prompt: 8000, negative: 8000, char: 8000, charNegative: 8000 }
type Caps = typeof LIST_CAP

/** 긴 글을 자르고, 하나라도 잘랐는지 기억한다 */
function cutter() {
  const c = {
    truncated: false,
    cut(v: unknown, max: number): string {
      const s = typeof v === 'string' ? v : ''
      if (s.length <= max) return s
      c.truncated = true
      return s.slice(0, max - 1) + '…'
    }
  }
  return c
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)

/** 생성 당시 앱 설정 (snap.params — 예전 기록에는 없는 칸이 있다). 모델이 고정하는 값(Medium 스텝 등)과 다를 수 있다 */
function paramsOf(snap: SettingsSnapshot | undefined): Record<string, unknown> | null {
  if (!snap?.params) return null
  const p = snap.params
  return {
    steps: num(p.steps),
    cfgScale: num(p.cfgScale),
    cfgRescale: num(p.cfgRescale),
    sampler: str(p.sampler),
    noiseSchedule: str(p.noiseSchedule),
    variety: bool(p.variety),
    qualityToggle: bool(p.qualityToggle),
    ucPreset: integer(p.ucPreset, 0, 4) ? ucPresetName(p.ucPreset as UcPresetIndex) : null,
    transparentBackground: p.transparentBackground === true
  }
}

function resultView(m: HistoryMeta, caps: Caps, c = cutter()): Record<string, unknown> {
  const sent = m.sent
  const view = {
    id: m.id,
    ts: m.ts,
    width: m.width,
    height: m.height,
    seed: m.seed,
    model: m.model,
    kind: m.kind,
    sceneId: m.sceneId ?? null,
    sceneName: m.sceneName ?? null,
    fav: !!m.fav,
    saved: !!m.saved,
    parentId: m.parentId ?? null,
    // 뷰어의 "다시 생성"·"재추첨 생성"이 뜨는 조건과 같다
    canRegenerate: m.kind === 't2i' && !!m.snap,
    canRedraw: m.kind === 't2i' && !!m.snap?.cast,
    prompt: c.cut(sent?.prompt ?? m.prompt, caps.prompt),
    negative: c.cut(sent?.negative ?? m.negative, caps.negative),
    characters: (sent?.chars ?? []).map((ch) => ({
      name: c.cut(ch.name, 200),
      prompt: c.cut(ch.prompt, caps.char),
      negative: c.cut(ch.negative, caps.charNegative),
      center: ch.center ?? null
    })),
    params: paramsOf(m.snap)
  }
  return { ...view, truncated: c.truncated }
}

const listResults: Handler = async (a) => {
  const limit = a.limit ?? 20
  check(integer(limit, 1, 50), 'limit은 1~50입니다.')
  check(a.beforeId === undefined || id(a.beforeId), 'beforeId는 앞 응답의 nextBeforeId(정수)입니다.')
  check(a.fav === undefined || typeof a.fav === 'boolean', 'fav는 true 또는 false입니다.')
  check(a.sceneId === undefined || id(a.sceneId), 'sceneId는 정수 씬 id입니다.')
  check(a.kind === undefined || KINDS.includes(a.kind as ImageKind), 'kind는 ' + KINDS.join(', ') + ' 중 하나입니다.')
  check(
    a.search === undefined || (typeof a.search === 'string' && a.search.trim().length > 0 && a.search.length <= 100),
    'search는 1~100자 문자열입니다 (쉼표로 낱말을 나눕니다).'
  )
  const q: HistoryQuery = {
    ...(a.fav === true ? { fav: true } : {}),
    ...(a.sceneId !== undefined ? { sceneId: a.sceneId as number } : {}),
    ...(a.kind !== undefined ? { kind: a.kind as ImageKind } : {}),
    ...(a.search !== undefined ? { search: (a.search as string).trim() } : {})
  }
  const { history } = await getStorage()
  // 한 장 더 읽어 다음 쪽이 있는지 안다
  const [rows, total] = await Promise.all([history.list(q, limit + 1, a.beforeId as number | undefined), history.count(q)])
  const items = rows.slice(0, limit)
  return {
    data: {
      total,
      nextBeforeId: rows.length > limit ? items[items.length - 1].id : null,
      items: items.map((m) => resultView(m, LIST_CAP))
    }
  }
}

const getResult: Handler = async (a) => {
  check(id(a.id), 'id는 naip_list_results의 정수 id입니다.')
  const m = await getMeta(a.id)
  check(m, '그 id의 결과 기록이 없습니다. naip_list_results로 id를 확인하세요.')
  const c = cutter()
  const snap = m.snap
  const cast = m.sent?.cast
  const detail = {
    ...resultView(m, DETAIL_CAP, c),
    // 퀄리티 태그·UC 프리셋까지 합쳐 실제로 요청한 문장
    final: { prompt: c.cut(m.prompt, DETAIL_CAP.prompt), negative: c.cut(m.negative, DETAIL_CAP.negative) },
    snapshot: snap
      ? {
          base: c.cut(snap.base, DETAIL_CAP.prompt),
          additional: c.cut(snap.additional, DETAIL_CAP.prompt),
          detail: c.cut(snap.detail, DETAIL_CAP.prompt),
          negative: c.cut(snap.negative, DETAIL_CAP.negative),
          characters: (snap.chars ?? []).map((ch) => ({
            name: c.cut(ch.name, 200),
            prompt: c.cut(ch.prompt, DETAIL_CAP.char),
            negative: c.cut(ch.negative, DETAIL_CAP.char),
            center: ch.center ?? null
          })),
          scene: snap.scene
            ? {
                name: c.cut(snap.scene.name, 200),
                prompt: c.cut(snap.scene.prompt, DETAIL_CAP.prompt),
                negative: c.cut(snap.scene.negative, DETAIL_CAP.negative),
                size: snap.scene.size ?? null
              }
            : null
        }
      : null,
    cast: cast
      ? {
          characters: cast.chars.map((ch) => ({
            slotId: ch.slotId,
            charId: ch.charId,
            variations: ch.variations.map((v) => ({ group: c.cut(v.group, 200), label: c.cut(v.label, 200) }))
          })),
          dropped: (cast.dropped ?? []).map((n) => c.cut(n, 200)),
          countFix: cast.countFix ?? null
        }
      : null
  }
  return { data: { ...detail, truncated: c.truncated } }
}

/** id를 주지 않으면 결과 화면의 현재 그림 (latestId), 없거나 지워졌으면 가장 최근 기록 */
async function previewTarget(given: unknown): Promise<HistoryMeta> {
  if (given !== undefined) {
    check(id(given), 'id는 naip_list_results의 정수 id입니다.')
    const m = await getMeta(given)
    check(m, '그 id의 결과 기록이 없습니다. naip_list_results로 id를 확인하세요.')
    return m
  }
  const latest = useGeneration.getState().latestId
  const m = (latest !== null ? await getMeta(latest) : null) ?? (await listMeta(1))[0]
  check(m, '아직 결과 이미지가 없습니다.')
  return m
}

const preview: Handler = async (a, { ask }) => {
  const maxSide = a.maxSide ?? 1024
  check(integer(maxSide, 256, 1024), 'maxSide는 256~1024 정수입니다.')
  const m = await previewTarget(a.id)
  await ask(
    '결과 이미지 한 장을 AI에 전송합니다.\n' +
      `id ${m.id} · 시드 ${m.seed} · ${m.width}×${m.height} (긴 변 최대 ${maxSide}px JPEG)` +
      (m.sceneName ? '\n씬: ' + short(m.sceneName, 60) : '') +
      ((m.sent?.prompt ?? m.prompt) ? '\n프롬프트: ' + short(m.sent?.prompt ?? m.prompt, 120) : ''),
    '이미지 전송'
  )
  const now = await getMeta(m.id)
  check(now, '승인하는 동안 이 결과가 지워졌습니다.')
  const blob = await getBlob(now.id, now.mime)
  check(blob, '이 결과의 원본 이미지 파일이 없습니다 (기록만 남아 있습니다).')
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(blob)
  } catch {
    throw new RequestError('결과 이미지를 열 수 없습니다.')
  }
  try {
    const cv = document.createElement('canvas')
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
    cv.width = Math.max(1, Math.round(bmp.width * k))
    cv.height = Math.max(1, Math.round(bmp.height * k))
    const ctx = cv.getContext('2d')
    check(ctx, '이미지를 그릴 수 없습니다.')
    // JPEG에는 알파가 없어 투명한 곳이 검게 나온다 — 흰 바탕을 먼저 깐다
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, cv.width, cv.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height)
    return { image: cv.toDataURL('image/jpeg', 0.88) }
  } finally {
    bmp.close()
  }
}

/** 승인 창에 한 줄씩 보일 장수 (나머지는 "외 n장") */
const SUMMARY_LINES = 20

const setFavorite: Handler = async (a, { ask }) => {
  check(
    Array.isArray(a.ids) && a.ids.length >= 1 && a.ids.length <= 50 && a.ids.every((x) => id(x)),
    'ids는 정수 id 1~50개입니다 (naip_list_results의 id).'
  )
  check(typeof a.on === 'boolean', 'on은 true(넣기) 또는 false(빼기)입니다.')
  // 생성 중에도 된다 (즐겨찾기는 보관 한도 정리와 같은 차례로 쓴다). 복원은 히스토리를 통째로 바꾸므로 피한다
  check(!isRestoring(), RESTORING)
  const on = a.on
  const ids = [...new Set(a.ids as number[])]
  const metas = await getMetas(ids)
  const found = new Set(metas.map((m) => m.id))
  const todo = metas.filter((m) => !!m.fav !== on)
  const todoIds = todo.map((m) => m.id)
  if (!todo.length) {
    return {
      data: {
        changed: [],
        unchanged: ids.filter((x) => found.has(x)),
        missing: ids.filter((x) => !found.has(x)),
        fav: on,
        notes: []
      }
    }
  }

  const limit = useSettings.getState().historyLimit
  const none: PruneRisk = { next: 0, max: 0 }
  // 셀 수 없으면 null — 앱의 여러 장 빼기처럼 지워질 수 있다고만 알린다
  const risk =
    !on && limit > 0
      ? await useHistory
          .getState()
          .pruneRisk(todoIds)
          .catch(() => null)
      : none
  const warn = !on && limit > 0 && shouldAskUnfav(risk)
  const lines = todo
    .slice(0, SUMMARY_LINES)
    .map(
      (m) =>
        `${m.id} · 시드 ${m.seed}${m.sceneName ? ' · ' + short(m.sceneName, 30) : ''} · ${short(m.sent?.prompt ?? m.prompt, 60)}`
    )
  if (todo.length > SUMMARY_LINES) lines.push(`… 외 ${todo.length - SUMMARY_LINES}장`)
  const skipped = ids.length - todo.length
  const verify = unchanged(() => useSettings.getState().historyLimit)
  await ask(
    `즐겨찾기 ${on ? '넣기' : '빼기'} · ${todo.length}장\n` +
      `즐겨찾기: ${on ? '아님 → 즐겨찾기' : '즐겨찾기 → 아님'}\n` +
      lines.join('\n') +
      (skipped ? `\n(이미 그 상태이거나 없는 ${skipped}장은 건너뜁니다)` : '') +
      (warn ? '\n\n' + unfavQuestion(todo.length, risk, limit).split('\n').slice(1).join('\n') : ''),
    on ? '즐겨찾기에 넣기' : '즐겨찾기에서 빼기'
  )
  check(!isRestoring(), RESTORING)
  verify()
  // 승인 창에 보인 장만 고친다 (그 사이 앱에서 바꾼 장은 setFav가 건너뛴다)
  const changed = await useHistory.getState().setFav(todoIds, on)
  const left = new Set((await getMetas(ids)).map((m) => m.id))
  const done = new Set(changed)
  if (changed.length) {
    toast(`AI가 ${changed.length}장을 즐겨찾기${on ? '에 넣었습니다' : '에서 뺐습니다'}`, false, {
      label: '되돌리기',
      run: () =>
        void useHistory
          .getState()
          .setFav(changed, !on)
          .catch((e: unknown) => toast(`즐겨찾기를 되돌리지 못했습니다: ${(e as Error).message}`, true))
    })
  }
  const notes: string[] = []
  if (!on && changed.length && warn)
    notes.push(
      risk
        ? `보관 한도가 ${limit}장이라 뺀 그림 중 최대 ${risk.max}장이 생성을 이어 가면 오래된 것부터 지워질 수 있습니다 (다음 생성 때 ${risk.next}장).`
        : `보관 한도가 ${limit}장이라 뺀 그림은 한도를 넘으면 오래된 것부터 지워질 수 있습니다.`
    )
  return {
    data: {
      changed,
      unchanged: ids.filter((x) => left.has(x) && !done.has(x)),
      missing: ids.filter((x) => !left.has(x)),
      fav: on,
      notes
    }
  }
}

// ── 설정 적용 (결과 화면의 "설정 적용"과 같다) ─────────────────────────

/** 히스토리 기록(스냅샷)에는 바이브가 남지 않는다 (fromSnapshot) — 바이브는 고를 수 없다 */
type Part = Exclude<ImportPart, 'vibes'>
const PARTS: readonly Part[] = ['prompt', 'scene', 'negative', 'chars', 'model', 'size', 'sampling', 'quality', 'seed']
const isPart = (x: unknown): x is Part => (PARTS as readonly unknown[]).includes(x)
const PART_LABEL: Record<Part, string> = {
  prompt: '프롬프트(고정·가변·디테일)',
  scene: '씬 프롬프트(디테일·네거티브 끝에 덧붙임)',
  negative: '네거티브',
  chars: '캐릭터(출연 슬롯)',
  model: '모델',
  size: '해상도',
  sampling: '샘플링 설정(steps·CFG·rescale·샘플러·노이즈·variety)',
  quality: '퀄리티 태그·UC 프리셋·배경 투명',
  seed: '시드'
}

const ucText = (v: unknown): string => (integer(v, 0, 4) ? ucPresetName(v as UcPresetIndex) : String(v))

const applyResult: Handler = async (a, { ask }) => {
  requireIdle()
  check(id(a.id), 'id는 naip_list_results의 정수 id입니다.')
  check(a.castFrom === undefined || a.castFrom === 'plan' || a.castFrom === 'image', 'castFrom은 plan(그때 출연 설정) 또는 image(이 그림의 캐릭터)입니다.')
  check(a.presetName === undefined || name(a.presetName, 60), 'presetName은 1~60자입니다.')
  const m = await getMeta(a.id)
  check(m, '그 id의 결과 기록이 없습니다. naip_list_results로 id를 확인하세요.')
  check(m.snap, '이 앱이 생성 설정을 남긴 기록만 적용할 수 있습니다.')
  const data = fromSnapshot(m.snap, m.seed, m)
  const available = availableParts(data).filter(isPart)
  let parts: Set<Part>
  if (a.parts === undefined) parts = new Set([...defaultParts(data, useCharacters.getState().slots)].filter(isPart))
  else {
    check(Array.isArray(a.parts) && a.parts.length >= 1 && a.parts.every(isPart), 'parts는 ' + PARTS.join(', ') + ' 중에서 고릅니다.')
    const missing = (a.parts as Part[]).filter((x) => !available.includes(x))
    check(!missing.length, `이 기록에 없는 항목: ${missing.join(', ')}. 있는 항목: ${available.join(', ')}`)
    parts = new Set(a.parts as Part[])
  }
  check(parts.size, '적용할 항목이 없습니다. parts로 고르세요.')
  // 슬롯 설정이 남은 기록만 plan을 쓸 수 있다 (없으면 castSlotsFor가 image로 넘어간다 — 앱의 설정 적용 화면도 고르게 하지 않는다)
  const hasPlan = (data.cast?.slots.length ?? 0) > 0
  check(
    !(a.castFrom === 'plan' && parts.has('chars') && !hasPlan),
    '이 기록에는 그때 출연 설정(슬롯)이 남아 있지 않아 castFrom은 image(이 그림의 캐릭터)만 쓸 수 있습니다. castFrom을 빼거나 image로 주세요.'
  )
  const castFrom: CastFrom = hasPlan ? ((a.castFrom as CastFrom | undefined) ?? defaultCastFrom(data)) : 'image'
  const p = usePrompt.getState()
  const loses = importLoses(data, parts, p)
  const creates = parts.has('chars') ? castCreates(data, castFrom) : []
  // 네거티브는 그 그림의 UC 프리셋 뒤에 붙어 갔다 — quality를 고르지 않아도 UC 프리셋을 함께 바꾼다 (lib/apply.ts importPatch)
  const ucThen = data.params.ucPreset
  const ucChange = parts.has('negative') && !parts.has('quality') && ucThen !== undefined && ucThen !== p.params.ucPreset
  const verify = unchanged(() => usePrompt.getState(), () => useCharacters.getState())
  await ask(
    [
      `결과 #${m.id} (seed ${m.seed})의 설정을 메인 화면에 적용합니다.`,
      ...[...parts].map((x) => '· ' + PART_LABEL[x]),
      ...(ucChange ? [`UC 프리셋: ${ucText(p.params.ucPreset)} → ${ucText(ucThen)} (네거티브와 함께)`] : []),
      ...(parts.has('chars') ? [`출연: ${castFrom === 'plan' ? '그때 출연 설정 그대로' : '이 그림의 캐릭터를 고정 슬롯으로'}`] : []),
      ...(creates.length ? [`라이브러리에 새로 만들 캐릭터: ${creates.join(', ')}`] : []),
      ...(loses.length ? [`저장하지 않은 ${loses.join('·')} 칸이 바뀝니다 (되돌리기 알림)`] : []),
      ...(typeof a.presetName === 'string' ? [`결과를 새 프리셋 「${a.presetName.trim()}」로 저장`] : [])
    ].join('\n')
  )
  requireIdle()
  verify()
  const r = applyImport(data, parts, typeof a.presetName === 'string' ? a.presetName.trim() : null, { castFrom })
  toastPromptReplaced(
    `AI가 결과 #${m.id}의 설정을 불러왔습니다${r.created.length ? ` · 캐릭터 ${r.created.length}명 새로 만듦` : ''}`,
    r.undoable
  )
  return {
    data: {
      applied: [...parts],
      available,
      castFrom,
      created: r.created,
      undoable: r.undoable,
      params: paramsView(usePrompt.getState().params),
      estimatedAnlas: estimateCurrent().total
    }
  }
}

export const resultHandlers: Record<string, Handler> = {
  list_results: listResults,
  get_result: getResult,
  preview,
  set_favorite: setFavorite,
  apply_result: applyResult
}
