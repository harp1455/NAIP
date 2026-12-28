import { check, id, idOrNull, integer, name, page, requireIdle, short, unchanged, type Handler } from './mcpCore'
import { textChange } from './mcpText'
import { changeLines, paramsView } from './mcpParams'
import { MODELS } from './nai/constants'
import { normalizeFragmentPath } from './nai/fragments'
import { promptTokenLimit } from './nai/models'
import { isRestoring } from './lib/restoring'
import { countPromptTokens } from './lib/tokens'
import { useCharacters } from './stores/characters'
import { fragmentPath, fragmentSourceFrom, useFragments, type Fragment, type FragmentLibrary } from './stores/fragments'
import { estimateCurrent } from './stores/generation'
import {
  autoPresetName,
  undoChangesCast,
  UNSAVED_PART_LABEL,
  unsavedParts,
  usePrompt,
  usePromptUndo,
  withParamDefaults,
  type Params,
  type PresetSwitchChoice
} from './stores/prompt'
import { RECENT_LIMIT, recentKey, useRecentPrompts } from './stores/recentPrompts'
import { announcePresetSwitch, undoPromptWithToast } from './components/PresetSwitchDialog'

/** 프롬프트 프리셋·조각(와일드카드)·최근 가변 프롬프트·토큰 수 */

const PRESET_TEXTS = ['base', 'detail', 'negative'] as const
const TEXT_LABEL = { base: '고정', additional: '가변', detail: '디테일', negative: '네거티브' } as const
const NOT_IN_PRESET = '프리셋에는 가변·시드·장수·출연 슬롯·레퍼런스가 들어 있지 않아 그대로입니다.'
const NO_PRESET = '없는 프리셋입니다. naip_list_presets로 id를 확인하세요.'
const RESTORING = '백업 복원 중입니다. 끝난 뒤 다시 요청하세요.'
const MODEL_VALUES: readonly string[] = MODELS.map((m) => m.value)
/** 여러 글을 한 번에 돌려줄 때의 글자 수 합 — WebSocket 한도(3 MiB)를 넘지 않게 */
const TEXT_BUDGET = 500_000
/**
 * 조각 내용 상한 — 앱의 조각 편집 화면은 길이를 막지 않으니, 지우거나 고치기 전에 돌려준 내용을 그대로 다시 저장할 수 있게
 * 돌려줄 수 있는 만큼(TEXT_BUDGET)까지 받는다. mcp/tools/library.mjs와 같게
 */
const FRAGMENT_MAX = TEXT_BUDGET
/** 토큰 세기를 기다리는 시간 (앱의 요청 한도 44초 안) */
const COUNT_MS = 30_000

const blankOr = (v: string): string => (v ? v : '(빈 칸)')

/** 글자 수 합이 max를 넘은 뒤로는 앞부분만 (앞 항목부터 온전히) */
function textBudget(max: number): (v: string, preview: number) => string {
  let left = max
  return (v, preview) => {
    if (v.length <= left) {
      left -= v.length
      return v
    }
    left = 0
    return short(v, preview)
  }
}

/** 생성 설정 중 바뀌는 칸 (모델은 이름으로) */
function paramsLines(before: Params, after: Params): string[] {
  const view = (p: Params): Record<string, unknown> => {
    const v = paramsView(withParamDefaults(p))
    delete v.model
    return v
  }
  return changeLines(view(before), view(after))
}

function paramsBrief(p: Params): string {
  const v = paramsView(withParamDefaults(p))
  return `${String(v.modelLabel)} · ${String(v.width)}×${String(v.height)} · steps ${String(v.steps)} · CFG ${String(v.cfgScale)} · ${String(v.sampler)}`
}

type Texts = Partial<Record<keyof typeof TEXT_LABEL, string>>

function textLines(before: Texts, after: Texts, keys: readonly (keyof typeof TEXT_LABEL)[]): string[] {
  return keys
    .filter((k) => (before[k] ?? '') !== (after[k] ?? ''))
    .map((k) => `${TEXT_LABEL[k]}: ${textChange(before[k] ?? '', after[k] ?? '')}`)
}

// ── 프리셋 ──────────────────────────────────────────────────────────

const listPresets: Handler = async (a) => {
  const { offset, limit } = page(a, 100)
  check(a.includeText === undefined || typeof a.includeText === 'boolean', 'includeText는 true 또는 false입니다.')
  const p = usePrompt.getState()
  const active = p.presets.find((x) => x.id === p.activePresetId)
  const take = textBudget(a.includeText ? TEXT_BUDGET : 0)
  let cut = false
  const items = p.presets.slice(offset, offset + limit).map((x) => {
    const params = withParamDefaults(x.params)
    const texts = PRESET_TEXTS.map((k) => {
      const v = String(x[k] ?? '')
      const out = take(v, 120)
      if (a.includeText && out !== v) cut = true
      return [k, out] as const
    })
    return {
      id: x.id,
      name: x.name,
      active: x.id === active?.id,
      model: params.model,
      width: params.width,
      height: params.height,
      steps: params.steps,
      cfgScale: params.cfgScale,
      sampler: params.sampler,
      ...Object.fromEntries(texts)
    }
  })
  return {
    data: {
      activeId: active?.id ?? null,
      activeName: active?.name ?? null,
      unsaved: unsavedParts(p).map((k) => UNSAVED_PART_LABEL[k]),
      undoAvailable: !!usePromptUndo.getState().snap,
      total: p.presets.length,
      items,
      ...(cut ? { note: '응답이 너무 커서 뒤 항목의 프롬프트는 앞 120자만 넣었습니다. offset·limit을 줄여 다시 읽으세요.' } : {})
    }
  }
}

const UNSAVED_CHOICES = ['discard', 'save_active', 'save_new'] as const

const applyPreset: Handler = async (a, { ask }) => {
  check(id(a.id), 'id는 naip_list_presets의 프리셋 id(정수)입니다.')
  check(
    a.unsaved === undefined || (typeof a.unsaved === 'string' && (UNSAVED_CHOICES as readonly string[]).includes(a.unsaved)),
    "unsaved는 'discard', 'save_active', 'save_new' 중 하나입니다."
  )
  check(a.newName === undefined || name(a.newName), 'newName은 1~100자입니다.')
  check(a.newName === undefined || a.unsaved === 'save_new', "newName은 unsaved='save_new'일 때만 씁니다.")
  requireIdle()
  const p = usePrompt.getState()
  const target = p.presets.find((x) => x.id === a.id)
  check(target, NO_PRESET)
  const active = p.presets.find((x) => x.id === p.activePresetId)
  const parts = unsavedParts(p).map((k) => UNSAVED_PART_LABEL[k])
  const notes: string[] = []
  const head = [`프리셋 적용 · ${target.name}${active?.id === target.id ? ' (다시 불러오기)' : ''}`]
  let choice: PresetSwitchChoice = 'discard'
  if (parts.length) {
    const what = `저장하지 않은 ${parts.join('·')}`
    check(
      a.unsaved !== undefined,
      `${what}이 있습니다${active ? ` (「${active.name}」에서 고침)` : ''}. unsaved에 discard(버림)${
        active ? `, save_active(「${active.name}」에 덮어씀)` : ''
      }, save_new(새 프리셋으로 저장) 중 하나를 정해 다시 요청하세요.`
    )
    if (a.unsaved === 'save_active') {
      check(active, '고른 프리셋이 없어 save_active를 쓸 수 없습니다. save_new 또는 discard로 요청하세요.')
      choice = 'saveActive'
      head.push(`${what}: 「${active.name}」에 덮어씁니다 (덮어쓴 프리셋은 되돌릴 수 없음)`)
    } else if (a.unsaved === 'save_new') {
      const newName = typeof a.newName === 'string' ? a.newName.trim() : autoPresetName(new Date(), p.presets.map((x) => x.name))
      choice = { saveNew: newName }
      head.push(`${what}: 새 프리셋 「${newName}」에 저장합니다`)
    } else head.push(`${what}: 저장하지 않고 버립니다 (앱 알림의 되돌리기나 naip_undo_prompt로 한 번 되돌릴 수 있음)`)
  } else if (a.unsaved !== undefined) notes.push('저장하지 않은 내용이 없어 unsaved는 쓰지 않았습니다.')

  // 지금 프리셋에 저장하고 그 프리셋을 다시 부르면 화면은 그대로다
  const changes =
    choice === 'saveActive' && active?.id === target.id
      ? []
      : [...textLines(p, target, PRESET_TEXTS), ...paramsLines(p.params, target.params)]
  if (!parts.length && !changes.length && active?.id === target.id)
    return { data: { applied: false, preset: { id: target.id, name: target.name }, notes: ['이미 이 프리셋을 고른 그대로라 바꾸지 않았습니다.'] } }
  const verify = unchanged(() => usePrompt.getState())
  await ask(
    head.join('\n') +
      '\n\n' +
      (changes.length ? changes.join('\n') : '(프롬프트·생성 설정이 지금과 같습니다)') +
      '\n\n' +
      NOT_IN_PRESET
  )
  requireIdle()
  verify()
  const r = usePrompt.getState().switchPreset(target.id, choice)
  check(r, NO_PRESET)
  announcePresetSwitch(r)
  const now = usePrompt.getState()
  const made = r.savedAsNew ? now.presets.find((x) => !p.presets.some((y) => y.id === x.id)) : undefined
  return {
    data: {
      applied: true,
      preset: { id: target.id, name: target.name },
      savedTo: r.savedTo,
      savedAsNew: r.savedAsNew,
      ...(made ? { savedId: made.id } : {}),
      undoable: r.undoable,
      params: paramsView(now.params),
      estimatedAnlas: estimateCurrent().total,
      notes: [...notes, NOT_IN_PRESET]
    }
  }
}

const savePreset: Handler = async (a, { ask }) => {
  check((a.name === undefined) !== (a.overwriteId === undefined), 'name(새 프리셋) 또는 overwriteId(덮어쓰기) 중 하나만 주세요.')
  check(a.name === undefined || name(a.name), 'name은 1~100자입니다.')
  check(a.overwriteId === undefined || id(a.overwriteId), 'overwriteId는 naip_list_presets의 프리셋 id(정수)입니다.')
  requireIdle()
  const p = usePrompt.getState()
  const verify = unchanged(() => usePrompt.getState())

  if (typeof a.name === 'string') {
    const presetName = a.name.trim()
    const notes = p.presets.some((x) => x.name.trim() === presetName) ? ['같은 이름의 프리셋이 이미 있습니다 (이름이 겹쳐도 따로 저장됩니다).'] : []
    await ask(
      [
        `새 프리셋 저장 · ${presetName}`,
        ...PRESET_TEXTS.map((k) => `${TEXT_LABEL[k]}: ${short(blankOr(p[k]), 100)}`),
        '생성 설정: ' + paramsBrief(p.params),
        '',
        '저장한 뒤 이 프리셋을 고른 상태가 됩니다. 가변·시드·장수·출연 슬롯·레퍼런스는 저장하지 않습니다.',
        ...notes
      ].join('\n'),
      '저장'
    )
    requireIdle()
    verify()
    usePrompt.getState().savePreset(presetName)
    const now = usePrompt.getState()
    const made = now.presets.find((x) => !p.presets.some((y) => y.id === x.id))
    check(made, '프리셋을 저장하지 못했습니다. 앱을 확인하세요.')
    return { data: { id: made.id, name: made.name, active: now.activePresetId === made.id, notes } }
  }

  const target = p.presets.find((x) => x.id === a.overwriteId)
  check(target, NO_PRESET)
  const active = p.presets.find((x) => x.id === p.activePresetId)
  const changes = [...textLines(target, p, PRESET_TEXTS), ...paramsLines(target.params, p.params)]
  if (!changes.length)
    return {
      data: {
        id: target.id,
        name: target.name,
        active: p.activePresetId === target.id,
        overwritten: false,
        notes: ['프리셋이 이미 지금 내용과 같아 덮어쓰지 않았습니다.']
      }
    }
  const notes =
    target.id === p.activePresetId
      ? []
      : [`지금 고른 프리셋은 ${active ? `「${active.name}」` : '없음'} 그대로이고, 수정됨 표시도 그 프리셋과 비교합니다.`]
  await ask(
    [`프리셋 덮어쓰기 · ${target.name}`, ...changes, '', '덮어쓴 프리셋 내용은 되돌릴 수 없습니다.', ...notes].join('\n'),
    '덮어쓰기'
  )
  requireIdle()
  verify()
  usePrompt.getState().overwritePreset(target.id)
  return {
    data: {
      id: target.id,
      name: target.name,
      active: usePrompt.getState().activePresetId === target.id,
      overwritten: true,
      // 앱에서 되돌릴 수 없으니 덮어쓰기 전 내용을 돌려준다
      replaced: { base: target.base, detail: target.detail, negative: target.negative, params: paramsView(withParamDefaults(target.params)) },
      notes
    }
  }
}

const undoPrompt: Handler = async (_a, { ask }) => {
  requireIdle()
  const snap = usePromptUndo.getState().snap
  check(snap, '되돌릴 이전 프롬프트가 없습니다. 프리셋 이동·설정 불러오기·AI 변경 뒤에 한 단계만 되돌릴 수 있습니다.')
  const p = usePrompt.getState()
  const cast = undoChangesCast(snap)
  const keys = snap.additional === undefined ? PRESET_TEXTS : (['base', 'additional', 'detail', 'negative'] as const)
  const lines = [...textLines(p, snap, keys), ...paramsLines(p.params, snap.params)]
  if (snap.seed !== undefined && snap.seed !== p.seed) lines.push(`시드: ${p.seed || '무작위'} → ${snap.seed || '무작위'}`)
  const nameOf = (pid: number | null): string => {
    const hit = p.presets.find((x) => x.id === pid)
    return hit ? `「${hit.name}」` : '없음'
  }
  const backTo = p.presets.some((x) => x.id === snap.activePresetId) ? snap.activePresetId : null
  if (backTo !== p.activePresetId) lines.push(`고른 프리셋: ${nameOf(p.activePresetId)} → ${nameOf(backTo)}`)
  if (cast) lines.push('출연 슬롯도 그때로 되돌립니다.')
  const verify = unchanged(
    () => usePrompt.getState(),
    () => usePromptUndo.getState(),
    () => useCharacters.getState()
  )
  await ask(
    '프롬프트 되돌리기 (앱 알림의 되돌리기와 같음)\n' +
      (lines.length ? lines.join('\n') : '(지금과 같습니다)') +
      '\n\n프리셋 내용은 바뀌지 않습니다. 지금 내용이 저장되지 않은 것이면 다시 되돌릴 수 있게 잡아 둡니다.',
    '되돌리기'
  )
  requireIdle()
  verify()
  undoPromptWithToast()
  const now = usePrompt.getState()
  const preset = now.presets.find((x) => x.id === now.activePresetId)
  return {
    data: {
      undone: true,
      castRestored: cast,
      redoAvailable: !!usePromptUndo.getState().snap,
      preset: preset ? { id: preset.id, name: preset.name } : null,
      params: paramsView(now.params),
      estimatedAnlas: estimateCurrent().total
    }
  }
}

// ── 조각 ────────────────────────────────────────────────────────────

/** 앱이 치환할 때 쓰는 줄 — 주석·꺼 둔 부분·줄 앞뒤 쉼표를 뺀 것 (fragmentSourceFrom 규칙 그대로) */
function linesOf(content: string): string[] {
  return fragmentSourceFrom({ folders: [], fragments: [{ id: 0, name: 'x', folderId: null, content }] }).getLines('x') ?? []
}

/**
 * 참조 경로 → 그 경로로 불리는 조각 id (없으면 null). 내용 대신 id를 넣어 fragmentSourceFrom의 이름 규칙
 * (같은 경로는 뒤 것, 이름만 쓴 것은 앞 것이되 폴더 없는 조각이 우선)을 그대로 쓴다
 */
function resolverOf(lib: FragmentLibrary): (path: string) => number | null {
  const source = fragmentSourceFrom({ folders: lib.folders, fragments: lib.fragments.map((f) => ({ ...f, content: String(f.id) })) })
  return (path) => {
    const hit = source.getLines(normalizeFragmentPath(path))
    return hit ? Number(hit[0]) : null
  }
}

/** 폴더가 없어진 조각은 폴더 없음으로 (fragmentPath와 같이) */
function folderOfFragment(f: Fragment, lib: FragmentLibrary): { id: number; name: string } | null {
  return lib.folders.find((x) => x.id === f.folderId) ?? null
}

function fragmentFolder(v: unknown, lib: FragmentLibrary): number | null {
  check(idOrNull(v), 'folderId는 naip_list_fragments의 폴더 id(정수) 또는 null(폴더 없음)입니다.')
  check(v === null || lib.folders.some((x) => x.id === v), '없는 폴더입니다. folderId 없이 naip_list_fragments를 불러 folders의 id를 확인하세요.')
  return v
}

function fragmentOf(v: unknown, lib: FragmentLibrary, hint: string): Fragment {
  check(id(v), 'id는 naip_list_fragments의 조각 id(정수)입니다.')
  const f = lib.fragments.find((x) => x.id === v)
  check(f, `없는 조각 id입니다 (${v}). naip_list_fragments로 확인하세요${hint}.`)
  return f
}

const listFragments: Handler = async (a) => {
  const { offset, limit } = page(a, 100)
  check(a.includeContent === undefined || typeof a.includeContent === 'boolean', 'includeContent는 true 또는 false입니다.')
  const lib = useFragments.getState()
  const filter = a.folderId === undefined ? undefined : fragmentFolder(a.folderId, lib)
  const shown = filter === undefined ? lib.fragments : lib.fragments.filter((f) => (folderOfFragment(f, lib)?.id ?? null) === filter)
  const resolve = resolverOf(lib)
  const take = textBudget(TEXT_BUDGET)
  let cut = false
  const items = shown.slice(offset, offset + limit).map((f) => {
    const folder = folderOfFragment(f, lib)
    const path = fragmentPath(f, lib.folders)
    const lines = linesOf(f.content)
    const content = a.includeContent ? take(f.content, 200) : undefined
    if (content !== undefined && content !== f.content) cut = true
    return {
      id: f.id,
      name: f.name,
      folderId: folder?.id ?? null,
      folder: folder?.name ?? null,
      ref: `<${path}>`,
      bareRef: resolve(f.name) === f.id ? `<${f.name}>` : null,
      shadowed: resolve(path) !== f.id,
      lines: lines.length,
      sample: lines.slice(0, 5).map((l) => short(l, 200)),
      ...(content !== undefined ? { content, ...(content !== f.content ? { contentCut: true } : {}) } : {})
    }
  })
  return {
    data: {
      total: shown.length,
      folders: lib.folders.map((x) => ({ id: x.id, name: x.name, count: lib.fragments.filter((f) => f.folderId === x.id).length })),
      unfiled: lib.fragments.filter((f) => !folderOfFragment(f, lib)).length,
      items,
      ...(cut ? { note: '응답이 너무 커서 뒤 항목의 content는 앞부분만 넣었습니다. offset·limit을 줄여 다시 읽으세요.' } : {})
    }
  }
}

/** 지우거나 고치기 전 내용 — 돌려줄 수 있는 만큼만 (넘으면 앞부분과 contentCut, 그러면 AI가 다시 만들 수 없다) */
function oldContent(content: string): { content: string; contentCut?: true } {
  return content.length <= FRAGMENT_MAX ? { content } : { content: short(content, FRAGMENT_MAX), contentCut: true }
}

const cutText = (content: string): string | null =>
  content.length > FRAGMENT_MAX ? `내용이 ${content.length}자로 길어 AI에게는 앞부분만 돌려주므로` : null

/** 조각 이름 — 참조 문법(< > | /)과 순차 표시(*)와 겹치지 않게 */
const BAD_NAME = /[<>|/\r\n]/

const saveFragment: Handler = async (a, { ask }) => {
  check(a.id === undefined || id(a.id), 'id는 naip_list_fragments의 조각 id(정수)입니다. 새로 만들려면 빼세요.')
  check(
    name(a.name) && !BAD_NAME.test(a.name) && !a.name.trim().startsWith('*'),
    '조각 이름은 1~100자이고 < > | / 와 줄바꿈을 쓸 수 없으며 *로 시작할 수 없습니다.'
  )
  check(
    typeof a.content === 'string' && a.content.length <= FRAGMENT_MAX,
    `content는 ${FRAGMENT_MAX}자 이하 문자열입니다 (한 줄에 선택지 하나).`
  )
  // 배치는 조각 라이브러리 사본을 들고 가므로 생성 중에도 고칠 수 있다 — 복원(스토어를 통째로 바꿈)만 피한다
  check(!isRestoring(), RESTORING)
  const lib = useFragments.getState()
  const old = a.id === undefined ? undefined : fragmentOf(a.id, lib, ', 새로 만들려면 id를 빼세요')
  const folderId = a.folderId === undefined ? (old?.folderId ?? null) : fragmentFolder(a.folderId, lib)
  const content = a.content.replace(/\r\n?/g, '\n')
  const fragName = a.name.trim()
  // 새 조각은 아직 id가 없다 — 겹치지 않는 임시 id로 바뀐 뒤의 이름 규칙을 본다
  const selfId = old?.id ?? lib.fragments.reduce((m, f) => Math.min(m, f.id), 0) - 1
  const next: Fragment = { id: selfId, name: fragName, folderId, content }
  const after: FragmentLibrary = {
    folders: lib.folders,
    fragments: old ? lib.fragments.map((f) => (f.id === old.id ? next : f)) : [...lib.fragments, next]
  }
  const path = fragmentPath(next, lib.folders)
  const oldPath = old ? fragmentPath(old, lib.folders) : null
  const moved = oldPath === null || normalizeFragmentPath(oldPath) !== normalizeFragmentPath(path)
  const twin = lib.fragments.find(
    (f) => f.id !== selfId && normalizeFragmentPath(fragmentPath(f, lib.folders)) === normalizeFragmentPath(path)
  )
  check(
    !(moved && twin),
    `같은 경로 <${path}>의 조각(id ${twin?.id})이 이미 있습니다. 그 조각을 id로 고치거나 다른 이름·폴더를 쓰세요.`
  )
  const lines = linesOf(content)
  if (old && old.name === fragName && old.folderId === folderId && old.content === content)
    return { data: { id: old.id, ref: `<${path}>`, lines: lines.length, changed: false, notes: ['지금 조각과 같아 바꾸지 않았습니다.'] } }

  const before = resolverOf(lib)
  const resolve = resolverOf(after)
  const label = (fid: number | null, from: FragmentLibrary): string => {
    if (fid === null) return '없음(글자 그대로 보냄)'
    if (fid === selfId) return '이 조각'
    const f = from.fragments.find((x) => x.id === fid)
    return f ? `<${fragmentPath(f, from.folders)}>` : '다른 조각'
  }
  const notes: string[] = []
  // 이 조각 말고 다른 조각을 부르게 되는 참조 (이름만 쓴 <이름>이 넘어가는 것 등)
  for (const k of new Set([oldPath, old?.name, path, fragName].filter((x): x is string => !!x).map(normalizeFragmentPath))) {
    const x = before(k)
    const y = resolve(k)
    if (x === y || ((x === null || x === selfId) && (y === null || y === selfId))) continue
    notes.push(`<${k}>: ${label(x, lib)} → ${label(y, after)}`)
  }
  if (resolve(path) !== selfId) notes.push(`같은 경로의 다른 조각이 쓰여 <${path}>는 이 조각을 부르지 않습니다.`)
  else if (folderId !== null && resolve(fragName) !== selfId) notes.push(`<${fragName}>만으로는 다른 조각을 부르니 <${path}>로 쓰세요.`)
  if (old && moved) notes.push(`프롬프트·캐릭터·씬에 적힌 <${oldPath}>는 바뀌지 않습니다. 순차 조각(<*…>)의 위치도 새 이름으로 처음부터 셉니다.`)
  if (!lines.length) notes.push(`선택지가 없어 <${path}>는 글자 그대로 보내집니다.`)

  const folderName = (fid: number | null): string => lib.folders.find((x) => x.id === fid)?.name ?? '없음'
  const cut = old ? cutText(old.content) : null
  const summary = old
    ? [
        `조각 수정 · <${oldPath}>`,
        ...(old.name !== fragName ? [`이름: ${old.name} → ${fragName}`] : []),
        ...(old.folderId !== folderId ? [`폴더: ${folderName(old.folderId)} → ${folderName(folderId)}`] : []),
        ...(old.content !== content
          ? [`선택지 ${linesOf(old.content).length}줄 → ${lines.length}줄: ${short(lines.join(' · ') || '(비어 있음)', 200)}`]
          : []),
        '',
        cut ? `앱에서 되돌릴 수 없고, 고치기 전 ${cut} AI가 되돌릴 수 없습니다.` : '앱에서 되돌릴 수 없습니다 (고치기 전 내용은 AI에게 돌려줍니다).'
      ]
    : [`조각 추가 · <${path}>`, `폴더: ${folderName(folderId)}`, `선택지 ${lines.length}줄: ${short(lines.join(' · ') || '(비어 있음)', 200)}`]
  const verify = unchanged(() => useFragments.getState())
  await ask([...summary, ...(notes.length ? ['', ...notes] : [])].join('\n'), old ? '수정' : '추가')
  check(!isRestoring(), RESTORING)
  verify()
  const ids = new Set(lib.fragments.map((f) => f.id))
  useFragments.getState().saveFragment({ ...(old ? { id: old.id } : {}), name: fragName, folderId, content })
  const now = useFragments.getState()
  const saved = old ? now.fragments.find((f) => f.id === old.id) : now.fragments.find((f) => !ids.has(f.id))
  check(saved, '조각을 저장하지 못했습니다. 앱을 확인하세요.')
  const savedPath = fragmentPath(saved, now.folders)
  const resolveNow = resolverOf(now)
  return {
    data: {
      id: saved.id,
      ref: `<${savedPath}>`,
      bareRef: resolveNow(saved.name) === saved.id ? `<${saved.name}>` : null,
      lines: lines.length,
      ...(old ? { replaced: { name: old.name, folderId: old.folderId, folder: folderOfFragment(old, lib)?.name ?? null, ...oldContent(old.content) } } : {}),
      notes: cut ? [...notes, `고치기 전 ${cut} 되돌릴 수 없습니다.`] : notes
    }
  }
}

/** 프롬프트 글에 적힌 조각 참조 경로 (소문자, 순차 표시 * 뺌) — 인라인 선택 <a|b>는 뺀다 */
function refsIn(text: string): string[] {
  return [...text.matchAll(/<([^<>|]+)>/g)].map((m) => normalizeFragmentPath(m[1].trim().replace(/^\*\s*/, ''))).filter(Boolean)
}

const deleteFragment: Handler = async (a, { ask }) => {
  check(!isRestoring(), RESTORING)
  const lib = useFragments.getState()
  const f = fragmentOf(a.id, lib, '')
  const path = fragmentPath(f, lib.folders)
  const lines = linesOf(f.content)
  const before = resolverOf(lib)
  const after = resolverOf({ folders: lib.folders, fragments: lib.fragments.filter((x) => x.id !== f.id) })
  const notes: string[] = []
  const p = usePrompt.getState()
  const using = (['base', 'additional', 'detail', 'negative'] as const).filter((k) => refsIn(p[k]).some((r) => before(r) === f.id))
  if (using.length) notes.push(`지금 메인 프롬프트의 ${using.map((k) => TEXT_LABEL[k]).join('·')} 칸이 이 조각을 부릅니다.`)
  for (const k of new Set([path, f.name].map(normalizeFragmentPath))) {
    const y = after(k)
    if (before(k) !== f.id || y === null) continue
    const other = lib.fragments.find((x) => x.id === y)
    if (other) notes.push(`<${k}>는 이제 <${fragmentPath(other, lib.folders)}>를 부릅니다.`)
  }
  const cut = cutText(f.content)
  if (cut) notes.push(`${cut} 지우면 AI가 다시 만들 수 없습니다.`)
  const verify = unchanged(() => useFragments.getState())
  await ask(
    [
      `조각 삭제 · <${path}>`,
      `선택지 ${lines.length}줄: ${short(lines.join(' · ') || '(비어 있음)', 200)}`,
      ...notes,
      '',
      `이 조각을 부르는 프롬프트·캐릭터·씬은 <${path}>를 글자 그대로 보냅니다. 앱에서 되돌릴 수 없습니다.`
    ].join('\n'),
    '삭제'
  )
  check(!isRestoring(), RESTORING)
  verify()
  useFragments.getState().deleteFragment(f.id)
  const folder = folderOfFragment(f, lib)
  return {
    data: {
      deleted: { id: f.id, name: f.name, folderId: folder?.id ?? null, folder: folder?.name ?? null, ref: `<${path}>`, ...oldContent(f.content) },
      notes
    }
  }
}

// ── 최근 가변 프롬프트 · 토큰 수 ─────────────────────────────────────

const listRecentPrompts: Handler = async (a) => {
  const limit = a.limit ?? RECENT_LIMIT
  check(integer(limit, 1, RECENT_LIMIT), `limit은 1~${RECENT_LIMIT}입니다.`)
  const current = recentKey(usePrompt.getState().additional ?? '')
  return {
    data: useRecentPrompts
      .getState()
      .additional.slice(0, limit)
      .map((r) => ({ text: r.text, ts: r.ts, current: !!current && recentKey(r.text) === current }))
  }
}

/** 시간 안에 끝나지 않거나 실패하면 null */
function withTimeout<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(null)
      }
    )
  })
}

const countTokens: Handler = async (a) => {
  const texts = a.texts
  check(
    Array.isArray(texts) && texts.length >= 1 && texts.length <= 8 && texts.every((t) => typeof t === 'string' && t.length <= 8000),
    'texts는 1~8개, 각각 8000자 이하 문자열입니다.'
  )
  const model = a.model ?? usePrompt.getState().params.model
  check(typeof model === 'string' && MODEL_VALUES.includes(model), 'model은 naip_get_options의 models 값 중 하나입니다.')
  const counted = await withTimeout(countPromptTokens(model, texts as string[]), COUNT_MS)
  check(
    counted,
    '토큰을 세지 못했습니다 (토크나이저를 읽지 못했거나 시간이 지났습니다). 잠시 뒤 한 번 더 요청하고, 계속 안 되면 naip_estimate를 쓰세요.'
  )
  const limit = promptTokenLimit(model)
  return { data: { model, limit, each: counted.each, total: counted.total, over: counted.total > limit } }
}

export const libraryHandlers: Record<string, Handler> = {
  list_presets: listPresets,
  apply_preset: applyPreset,
  save_preset: savePreset,
  undo_prompt: undoPrompt,
  list_fragments: listFragments,
  save_fragment: saveFragment,
  delete_fragment: deleteFragment,
  list_recent_prompts: listRecentPrompts,
  count_tokens: countTokens
}
