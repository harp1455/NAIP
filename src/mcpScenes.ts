import {
  check,
  id,
  idOrNull,
  integer,
  name,
  number,
  optionalText,
  page,
  requireIdle,
  short,
  unchanged,
  type Handler
} from './mcpCore'
import { modelCapabilities } from './nai/models'
import { sizeProblem } from './nai/resolutionList'
import { freePositions, positionFor, type Center } from './lib/position'
import { uid } from './lib/util'
import { clearReserveWithUndo } from './components/ScenePane'
import { useCharacters } from './stores/characters'
import { useGeneration } from './stores/generation'
import { usePrompt } from './stores/prompt'
import { MAX_RESERVE, useScenes, type Scene } from './stores/scenes'
import { useSource } from './stores/source'

/** 씬 출연 캐릭터 최대 수 (V5가 받는 수) — mcp/tools/scenes.mjs와 같게 */
const MAX_CAST = 32
const MAX_BATCH = 100

type Size = { width: number; height: number }
type CastMode = 'screen' | 'none' | 'fixed'

const findScene = (sid: number): Scene | undefined => useScenes.getState().scenes.find((x) => x.id === sid)
const libraryIds = (): Set<number> => new Set(useCharacters.getState().characters.map((c) => c.id))
const mainModel = (): string => usePrompt.getState().params.model
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function sceneOf(v: unknown): Scene {
  check(id(v), 'id는 씬 id 정수입니다. naip_list_scenes로 확인하세요.')
  const sc = findScene(v)
  check(sc, `없는 씬입니다 (id ${v}). naip_list_scenes로 id를 확인하세요.`)
  return sc
}

function folderOf(v: unknown): number | null {
  check(idOrNull(v), 'folderId는 씬 폴더 id 정수 또는 null(폴더 없음)입니다.')
  check(
    v === null || useScenes.getState().folders.some((f) => f.id === v),
    '없는 씬 폴더입니다. naip_list_scenes의 folders에서 id를 확인하거나 naip_add_scene_folder로 만드세요.'
  )
  return v
}

function sizeOf(width: unknown, height: unknown): Size {
  check(integer(width, 64, 8192) && integer(height, 64, 8192), 'width·height는 64~8192 정수(64 배수)입니다.')
  const problem = sizeProblem(width, height)
  check(!problem, '크기: ' + problem + '. 64 배수, 3145728픽셀(3 Mi) 이하로 넣으세요.')
  return { width, height }
}

/** 출연 캐릭터 id 목록 — 라이브러리에 있는 것만, 중복 없이. update면 생략이 "지금 출연 그대로"다 (add는 생략 = null) */
function castOf(v: unknown, update = false): number[] {
  check(
    Array.isArray(v) && v.length <= MAX_CAST && v.every((x) => id(x)),
    `cast는 캐릭터 라이브러리 id 정수 배열(최대 ${MAX_CAST}개)입니다. ` +
      (update
        ? '프롬프트 화면의 출연을 따르려면 null로, 지금 출연을 그대로 두려면 생략하세요.'
        : '프롬프트 화면의 출연을 따르려면 생략하거나 null로 두세요.')
  )
  const ids = v as number[]
  check(new Set(ids).size === ids.length, 'cast에 같은 캐릭터 id가 두 번 있습니다.')
  const known = libraryIds()
  const missing = ids.filter((x) => !known.has(x))
  check(
    !missing.length,
    `캐릭터 라이브러리에 없는 id입니다: ${missing.join(', ')}. 라이브러리 목록에서 id를 확인하세요.` +
      (update ? ' 지금 출연을 그대로 두려면 cast를 생략하세요 (지워진 id는 받지 않습니다).' : '')
  )
  return [...ids]
}

/** 위치 목록 → 씬에 저장할 모양. 앱의 위치 화면처럼 메인 모델 규칙으로 맞춘다 (V5 0.001 단위, V4·V4.5 격자) */
function centersOf(v: unknown, cast: readonly number[], model: string): Record<number, Center> {
  const rule = 'castCenters는 [{characterId, x, y}] 배열입니다 (x·y는 0~1 비율).'
  check(Array.isArray(v) && v.length <= MAX_CAST, rule)
  const out: Record<number, Center> = {}
  for (const e of v as unknown[]) {
    check(isObject(e) && id(e.characterId) && number(e.x, 0, 1) && number(e.y, 0, 1), rule)
    const cid = e.characterId as number
    check(cast.includes(cid), `castCenters의 캐릭터 ${cid}는 씬의 cast에 없습니다. cast에 넣은 캐릭터만 위치를 정할 수 있습니다.`)
    check(!(cid in out), `castCenters에 캐릭터 ${cid}가 두 번 있습니다.`)
    out[cid] = positionFor({ x: e.x as number, y: e.y as number }, model)
  }
  return out
}

function castInfo(cast: readonly number[] | undefined, known: Set<number>): { castMode: CastMode; castCount: number } {
  if (!cast) return { castMode: 'screen', castCount: 0 }
  // 라이브러리에서 지워진 캐릭터는 생성 때 빠진다
  const n = cast.filter((x) => known.has(x)).length
  return { castMode: n ? 'fixed' : 'none', castCount: n }
}

function centersView(centers: Scene['castCenters']): { characterId: number; x: number; y: number }[] {
  // 저장(JSON)을 거치면 키가 문자열이 된다
  return Object.entries(centers ?? {})
    .map(([k, c]) => ({ characterId: Number(k), x: c.x, y: c.y }))
    .filter((c) => Number.isSafeInteger(c.characterId))
}

function sceneView(sc: Scene): Record<string, unknown> {
  const library = useCharacters.getState().characters
  const folder = useScenes.getState().folders.find((f) => f.id === sc.folderId)
  return {
    id: sc.id,
    name: sc.name,
    folderId: sc.folderId,
    folderName: folder?.name ?? null,
    prompt: sc.prompt,
    negative: sc.negative,
    size: sc.size ? { width: sc.size.width, height: sc.size.height } : null,
    ...castInfo(sc.cast, libraryIds()),
    cast: sc.cast
      ? sc.cast.map((cid) => {
          const c = library.find((x) => x.id === cid)
          return { id: cid, name: c?.name ?? null, exists: !!c }
        })
      : null,
    castCenters: centersView(sc.castCenters),
    reserve: sc.reserve,
    claimed: useGeneration.getState().sceneClaims[sc.id] ?? 0
  }
}

// ── 승인 창 요약 ──────────────────────────────────────────

const folderText = (fid: number | null): string =>
  fid === null ? '없음' : (useScenes.getState().folders.find((f) => f.id === fid)?.name ?? `#${fid}`)

const sizeText = (size: Size | null): string => (size ? `${size.width}×${size.height}` : '메인 해상도를 따름')

const charName = (cid: number): string => useCharacters.getState().characters.find((c) => c.id === cid)?.name ?? `#${cid}(지워짐)`

function castText(cast: readonly number[] | undefined): string {
  if (!cast) return '프롬프트 화면의 출연을 따름'
  if (!cast.length) return '캐릭터 없음'
  return short(cast.map(charName).join(', '), 200)
}

function centersText(centers: Scene['castCenters']): string {
  const list = centersView(centers)
  if (!list.length) return '모두 AI 선택'
  return short(list.map((c) => `${charName(c.characterId)} (${c.x}, ${c.y})`).join(', '), 240)
}

const textOrNone = (s: string): string => (s.trim() ? short(s, 120) : '(비어 있음)')

/** 출연·크기에 관해 AI가 알아야 할 것 */
function castNotes(cast: readonly number[] | undefined, centersGiven: boolean, size: Size | null): string[] {
  const notes: string[] = []
  const model = mainModel()
  const max = modelCapabilities(model).maxCharacters
  if (cast && cast.length > max) notes.push(`지금 메인 모델은 캐릭터를 ${max}명까지 보냅니다. 앞 ${max}명만 출연합니다.`)
  if (centersGiven && !freePositions(model)) notes.push('메인 모델(V4·V4.5)에 맞춰 위치를 5×5 격자(0.1·0.3·0.5·0.7·0.9)로 맞췄습니다.')
  if (size && useSource.getState().image) notes.push('i2i 원본 이미지가 있는 동안에는 씬 크기 대신 원본에 맞춘 메인 해상도로 생성합니다.')
  return notes
}

/** 승인 뒤 그대로인지 볼 것 — 이 요청이 기대는 폴더·캐릭터 목록과 (위치를 맞춘) 메인 모델 */
function reliedOn(a: Record<string, unknown>): (() => unknown)[] {
  return [
    ...(typeof a.folderId === 'number' ? [() => useScenes.getState().folders] : []),
    ...(Array.isArray(a.cast) ? [() => useCharacters.getState().characters] : []),
    ...(a.castCenters !== undefined ? [mainModel] : [])
  ]
}

// ── 처리기 ────────────────────────────────────────────────

const listScenes: Handler = async (a) => {
  const { offset, limit } = page(a)
  const filter = a.folderId === undefined ? undefined : folderOf(a.folderId)
  const st = useScenes.getState()
  const known = libraryIds()
  const claims = useGeneration.getState().sceneClaims
  const list = filter === undefined ? st.scenes : st.scenes.filter((x) => x.folderId === filter)
  return {
    data: {
      total: list.length,
      reserved: list.reduce((n, x) => n + x.reserve, 0),
      folders: st.folders.map((f) => ({ id: f.id, name: f.name, count: st.scenes.filter((x) => x.folderId === f.id).length })),
      items: list.slice(offset, offset + limit).map((sc) => ({
        id: sc.id,
        name: sc.name,
        folderId: sc.folderId,
        reserve: sc.reserve,
        ...(claims[sc.id] ? { claimed: claims[sc.id] } : {}),
        size: sc.size ? { width: sc.size.width, height: sc.size.height } : null,
        ...castInfo(sc.cast, known)
      }))
    }
  }
}

const getScene: Handler = async (a) => ({ data: sceneView(sceneOf(a.id)) })

const addScene: Handler = async (a, { ask }) => {
  requireIdle()
  check(name(a.name), 'name은 1~100자 씬 이름입니다.')
  check(
    typeof a.prompt === 'string' && a.prompt.trim() && a.prompt.length <= 8000,
    'prompt는 1~8000자입니다 (메인 프롬프트 뒤에 덧붙는 씬 프롬프트).'
  )
  check(optionalText(a.negative), 'negative는 8000자 이하 문자열입니다.')
  const nm = a.name.trim()
  const prompt = a.prompt
  const negative = a.negative ?? ''
  const folderId = a.folderId === undefined ? null : folderOf(a.folderId)
  check((a.width === undefined) === (a.height === undefined), 'width와 height는 함께 넣거나 둘 다 생략(메인 해상도를 따름)하세요.')
  const size = a.width === undefined ? null : sizeOf(a.width, a.height)
  const model = mainModel()
  // 생략·null = 프롬프트 화면의 출연을 따른다 (cast 키를 아예 쓰지 않는다)
  const cast = a.cast === undefined || a.cast === null ? undefined : castOf(a.cast)
  check(a.castCenters === undefined || cast, 'castCenters는 cast를 정할 때만 씁니다. 프롬프트 화면의 위치는 출연 슬롯에서 바꾸세요.')
  const centers = cast && a.castCenters !== undefined ? centersOf(a.castCenters, cast, model) : {}
  const reserve = a.reserve ?? 0
  check(integer(reserve, 0, MAX_RESERVE), `reserve는 0~${MAX_RESERVE} 정수입니다.`)

  const notes = castNotes(cast, a.castCenters !== undefined, size)
  const lines = [
    '씬 만들기 · ' + nm,
    '폴더: ' + folderText(folderId),
    '프롬프트: ' + short(prompt),
    ...(negative.trim() ? ['네거티브: ' + short(negative)] : []),
    '해상도: ' + sizeText(size),
    '출연: ' + castText(cast),
    ...(cast?.length ? ['위치: ' + centersText(centers)] : []),
    `예약: ${reserve}장`
  ]
  const verify = unchanged(...reliedOn(a))
  await ask(lines.join('\n') + (notes.length ? '\n\n' + notes.join('\n') : ''), '만들기')
  requireIdle()
  verify()
  const st = useScenes.getState()
  // 새 id를 정해 넘긴다 — 같은 id의 씬이 있으면 saveScene이 그 씬을 덮어쓰므로 겹치지 않는 것으로
  const taken = new Set(st.scenes.map((x) => x.id))
  let sid = uid()
  while (taken.has(sid)) sid = uid()
  st.saveScene({ id: sid, name: nm, folderId, prompt, negative, size, ...(cast ? { cast, castCenters: centers } : {}) })
  if (reserve) useScenes.getState().setReserve(sid, reserve)
  const made = findScene(sid)
  check(made, '씬을 만들지 못했습니다. 앱을 확인하세요.')
  return {
    data: {
      id: made.id,
      name: made.name,
      reserve: made.reserve,
      ...castInfo(made.cast, libraryIds()),
      castCenters: centersView(made.castCenters),
      notes
    }
  }
}

const updateScene: Handler = async (a, { ask }) => {
  requireIdle()
  const sc = sceneOf(a.id)
  if (a.name !== undefined) check(name(a.name), 'name은 1~100자 씬 이름입니다.')
  check(optionalText(a.prompt), 'prompt는 8000자 이하 문자열입니다 (빈 문자열은 지우기).')
  check(optionalText(a.negative), 'negative는 8000자 이하 문자열입니다 (빈 문자열은 지우기).')
  const nm = a.name === undefined ? sc.name : (a.name as string).trim()
  const prompt = a.prompt ?? sc.prompt
  const negative = a.negative ?? sc.negative
  const folderId = a.folderId === undefined ? sc.folderId : folderOf(a.folderId)
  let size = sc.size
  if (a.size !== undefined) {
    check(a.size === null || isObject(a.size), 'size는 {width, height} 또는 null(메인 해상도를 따름)입니다.')
    size = a.size === null ? null : sizeOf(a.size.width, a.size.height)
  }
  const model = mainModel()
  const castGiven = a.cast !== undefined
  // null = 프롬프트 화면의 출연을 따름 (cast·castCenters 키를 뺀다)
  const cast = !castGiven ? sc.cast : a.cast === null ? undefined : castOf(a.cast, true)
  let centers = sc.castCenters
  if (a.castCenters !== undefined) {
    check(cast, 'castCenters는 cast를 정한 씬에만 씁니다. 같은 요청에서 cast도 넣으세요.')
    centers = centersOf(a.castCenters, cast, model)
  } else if (castGiven && cast) {
    // 앱의 편집 화면처럼 cast에 남는 캐릭터의 위치만 둔다
    centers = Object.fromEntries(Object.entries(sc.castCenters ?? {}).filter(([k]) => cast.includes(Number(k))))
  }

  // 위치는 캐릭터 순서와 상관없이 비교한다
  const canon = (c: Scene['castCenters']) => JSON.stringify(centersView(c).sort((p, q) => p.characterId - q.characterId))
  const centersBefore = sc.cast ? canon(sc.castCenters) : '[]'
  const centersAfter = cast ? canon(centers) : '[]'
  const row = (key: string, label: string, same: boolean, before: string, after: string) => ({ key, label, same, before, after })
  const changed = [
    row('name', '이름', sc.name === nm, sc.name, nm),
    row('folderId', '폴더', sc.folderId === folderId, folderText(sc.folderId), folderText(folderId)),
    row('prompt', '프롬프트', sc.prompt === prompt, textOrNone(sc.prompt), textOrNone(prompt)),
    row('negative', '네거티브', sc.negative === negative, textOrNone(sc.negative), textOrNone(negative)),
    row('size', '해상도', sizeText(sc.size) === sizeText(size), sizeText(sc.size), sizeText(size)),
    row('cast', '출연', JSON.stringify(sc.cast ?? null) === JSON.stringify(cast ?? null), castText(sc.cast), castText(cast)),
    // 프롬프트 화면을 따르는 씬에는 위치가 없다
    ...(cast
      ? [
          row(
            'castCenters',
            '위치',
            centersBefore === centersAfter,
            centersText(sc.cast ? sc.castCenters : undefined),
            centersText(centers)
          )
        ]
      : [])
  ].filter((r) => !r.same)
  if (!changed.length) return { data: { id: sc.id, applied: false, changed: [], note: '지금 값과 같아 바꾸지 않았습니다.' } }

  const notes = castNotes(castGiven ? cast : undefined, a.castCenters !== undefined, a.size ? size : null)
  const verify = unchanged(() => findScene(sc.id), ...reliedOn(a))
  await ask(
    '씬 수정 · ' +
      sc.name +
      '\n' +
      changed.map((r) => `${r.label}: ${r.before} → ${r.after}`).join('\n') +
      (notes.length ? '\n\n' + notes.join('\n') : ''),
    '적용'
  )
  requireIdle()
  verify()
  const { reserve: _reserve, cast: _cast, castCenters: _centers, ...rest } = sc
  // saveScene은 씬 전체를 바꾸고 예약 장수는 그대로 둔다
  useScenes.getState().saveScene({
    ...rest,
    name: nm,
    folderId,
    prompt,
    negative,
    size,
    ...(cast ? { cast, ...(centers ? { castCenters: centers } : {}) } : {})
  })
  const now = findScene(sc.id)
  check(now, '씬을 고치지 못했습니다. 앱을 확인하세요.')
  return { data: { id: sc.id, applied: true, changed: changed.map((r) => r.key), scene: sceneView(now), notes } }
}

const deleteScene: Handler = async (a, { ask }) => {
  requireIdle()
  const sc = sceneOf(a.id)
  const verify = unchanged(() => findScene(sc.id))
  await ask(
    `씬 삭제 · ${sc.name}\n되돌릴 수 없습니다. 이미 만든 이미지는 히스토리에 남습니다.\n예약: ${sc.reserve}장` +
      (sc.reserve ? ' (함께 없어집니다)' : ''),
    '삭제'
  )
  requireIdle()
  verify()
  useScenes.getState().deleteScene(sc.id)
  return { data: { deleted: sc.id, name: sc.name, droppedReserve: sc.reserve } }
}

const duplicateScene: Handler = async (a, { ask }) => {
  requireIdle()
  const sc = sceneOf(a.id)
  const verify = unchanged(() => findScene(sc.id))
  await ask(`씬 복제 · ${sc.name}\n바로 뒤에 「${sc.name} 복사」를 예약 0장으로 만듭니다.`, '복제')
  requireIdle()
  verify()
  const before = new Set(useScenes.getState().scenes.map((x) => x.id))
  useScenes.getState().duplicateScene(sc.id)
  const copy = useScenes.getState().scenes.find((x) => !before.has(x.id))
  check(copy, '씬을 복제하지 못했습니다. 앱을 확인하세요.')
  return { data: { id: copy.id, name: copy.name, reserve: copy.reserve, sourceId: sc.id } }
}

const setSceneReserves: Handler = async (a, { ask }) => {
  requireIdle()
  const set = a.set ?? []
  const clear = a.clear ?? []
  check(
    Array.isArray(set) && set.length <= MAX_BATCH && Array.isArray(clear) && clear.length <= MAX_BATCH,
    `set·clear는 각각 최대 ${MAX_BATCH}개 배열입니다.`
  )
  check(set.length || clear.length, 'set 또는 clear에 바꿀 씬을 넣으세요.')
  const plan: { scene: Scene; reserve: number }[] = []
  for (const e of set as unknown[]) {
    check(isObject(e) && integer(e.reserve, 0, MAX_RESERVE), `set은 [{id, reserve}] 배열입니다 (reserve는 0~${MAX_RESERVE} 정수).`)
    plan.push({ scene: sceneOf(e.id), reserve: e.reserve as number })
  }
  const cleared = (clear as unknown[]).map(sceneOf)
  const all = [...plan.map((p) => p.scene), ...cleared]
  check(new Set(all.map((x) => x.id)).size === all.length, 'set·clear에 같은 씬 id가 두 번 있습니다.')

  const items = (): { id: number; name: string; reserve: number }[] =>
    all.map((x) => ({ id: x.id, name: x.name, reserve: findScene(x.id)?.reserve ?? 0 }))
  const lines = [
    ...plan.filter((p) => p.scene.reserve !== p.reserve).map((p) => `${p.scene.name}: ${p.scene.reserve} → ${p.reserve}장`),
    ...cleared.filter((x) => x.reserve).map((x) => `${x.name}: ${x.reserve} → 0장 (비우기)`)
  ]
  if (!lines.length) return { data: { applied: false, items: items(), note: '지금 예약과 같아 바꾸지 않았습니다.' } }
  const verify = unchanged(...all.map((x) => () => findScene(x.id)))
  await ask(
    `씬 예약 변경 · ${lines.length}개\n${lines.join('\n')}\n\n예약은 씬 탭에서 생성할 장수입니다. 지금 생성하지 않습니다.`,
    '적용'
  )
  requireIdle()
  verify()
  const st = useScenes.getState()
  for (const p of plan) st.setReserve(p.scene.id, p.reserve)
  // 앱의 "예약 비우기"처럼 되돌리기 알림을 띄운다
  if (cleared.length) clearReserveWithUndo(cleared.map((x) => x.id))
  return {
    data: {
      applied: true,
      items: items(),
      ...(cleared.some((x) => x.reserve) ? { note: '비운 예약은 앱 알림의 되돌리기로 돌릴 수 있습니다.' } : {})
    }
  }
}

const addSceneFolder: Handler = async (a, { ask }) => {
  requireIdle()
  check(name(a.name), 'name은 1~100자 폴더 이름입니다.')
  const nm = a.name.trim()
  const dup = useScenes.getState().folders.some((f) => f.name === nm)
  const verify = unchanged(() => useScenes.getState().folders)
  await ask('씬 폴더 만들기 · ' + nm + (dup ? '\n같은 이름의 폴더가 이미 있습니다.' : ''), '만들기')
  requireIdle()
  verify()
  const fid = useScenes.getState().addFolder(nm)
  return { data: { id: fid, name: nm, ...(dup ? { note: '같은 이름의 폴더가 이미 있습니다.' } : {}) } }
}

export const sceneHandlers: Record<string, Handler> = {
  list_scenes: listScenes,
  get_scene: getScene,
  add_scene: addScene,
  update_scene: updateScene,
  delete_scene: deleteScene,
  duplicate_scene: duplicateScene,
  set_scene_reserves: setSceneReserves,
  add_scene_folder: addSceneFolder
}
