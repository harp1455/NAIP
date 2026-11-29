import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Save } from 'lucide-react'
import { castSlotsSummary } from '../lib/castSummary'
import { cx } from '../lib/util'
import { missingInSet, useCharacters, type CastSet, type Character } from '../stores/characters'
import { toast } from '../stores/toast'
import { Button, Sheet, TextInput } from './ui'

/** 새 세트 이름 — 고정 슬롯 캐릭터 이름(셋까지), 없으면 "세트 n". 겹치면 뒤에 (2)… */
export function suggestSetName(
  slots: CastSet['slots'],
  characters: readonly Pick<Character, 'id' | 'name'>[],
  sets: readonly Pick<CastSet, 'name'>[]
): string {
  const names = slots
    .filter((x) => x.enabled && x.mode === 'fixed')
    .flatMap((x) => characters.find((c) => c.id === x.charId)?.name ?? [])
  const base = names.length ? names.slice(0, 3).join('·') + (names.length > 3 ? ' 외' : '') : `세트 ${sets.length + 1}`
  const taken = new Set(sets.map((x) => x.name.trim()))
  let name = base
  for (let n = 2; taken.has(name); n++) name = `${base} (${n})`
  return name
}

/** 세트 한 줄 요약 — 민지, 무작위 3명 · 위치 2자리 */
function setSummary(cs: CastSet, characters: readonly Character[]): string {
  const placed = cs.slots.filter((x) => x.enabled && x.center).length
  return `${castSlotsSummary(cs.slots, characters)}${placed ? ` · 위치 ${placed}자리` : ''}`
}

/**
 * 출연 세트 — 지금 출연 슬롯(모드·후보·비중·위치·확률·순서)과 뽑기 설정을 이름 붙여 저장하고 다시 불러온다.
 * 불러오기·덮어쓰기·지우기는 알림의 "되돌리기"로 되돌린다
 */
export function CastSetSheet(props: { onClose: () => void }): ReactNode {
  const s = useCharacters()
  const [naming, setNaming] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)

  const load = (cs: CastSet): void => {
    const r = s.loadCastSet(cs.id)
    if (!r) return
    props.onClose()
    toast(
      r.dropped
        ? `「${r.name}」을(를) 불러왔습니다 — 지워진 캐릭터·폴더 ${r.dropped}개${
            r.emptied ? `와 후보가 모두 지워진 슬롯 ${r.emptied}개` : ''
          }는 뺐습니다`
        : `「${r.name}」을(를) 불러왔습니다`,
      false,
      { label: '되돌리기', run: () => useCharacters.getState().restoreSlotSetup(r.before) }
    )
  }
  const overwrite = (cs: CastSet): void => {
    s.saveCastSet(cs.name, cs.id)
    toast(`「${cs.name}」을(를) 지금 슬롯으로 바꿨습니다`, false, {
      label: '되돌리기',
      run: () => useCharacters.getState().putCastSet(cs)
    })
  }
  const remove = (cs: CastSet): void => {
    const r = s.deleteCastSet(cs.id)
    if (!r) return
    setOpenId(null)
    toast(`「${cs.name}」 세트를 지웠습니다`, false, {
      label: '되돌리기',
      run: () => useCharacters.getState().putCastSet(r.set, r.index)
    })
  }
  const small = 'h-10 rounded-md px-2.5 text-xs active:bg-raised disabled:opacity-40'

  return (
    <Sheet title="출연 세트" onClose={props.onClose}>
      <p className="text-xs text-dim">
        지금 출연 슬롯(모드·후보·비중·위치)과 뽑기 설정을 이름 붙여 저장해 두고, 나중에 그대로 불러옵니다. 불러오면 지금
        슬롯을 바꿉니다 (알림의 "되돌리기"로 되돌림).
      </p>
      {naming === null ? (
        <Button
          variant="primary"
          className="mt-2 w-full"
          disabled={!s.slots.length}
          onClick={() => setNaming(suggestSetName(s.slots, s.characters, s.castSets))}
        >
          <Save size={16} />
          {s.slots.length ? '지금 슬롯을 세트로 저장' : '저장할 출연 슬롯이 없습니다'}
        </Button>
      ) : (
        <div className="mt-2 rounded-lg border border-line bg-field p-2.5">
          <div className="mb-1.5 text-xs text-dim">세트 이름</div>
          <TextInput label="세트 이름" value={naming} onChange={setNaming} placeholder="예: 교실 두 사람" />
          <div className="mt-2 flex gap-2">
            <Button onClick={() => setNaming(null)}>취소</Button>
            <Button
              variant="primary"
              className="flex-1"
              onClick={() => {
                const name = naming.trim() || suggestSetName(s.slots, s.characters, s.castSets)
                s.saveCastSet(name)
                setNaming(null)
                toast(`「${name}」 세트로 저장했습니다`)
              }}
            >
              저장
            </Button>
          </div>
        </div>
      )}

      <h3 className="mb-1 mt-4 text-xs text-dim">저장한 세트 {s.castSets.length}</h3>
      {s.castSets.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-dim">
          아직 저장한 세트가 없습니다
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {s.castSets.map((cs) => {
            const open = openId === cs.id
            const missing = missingInSet(cs, s.characters, s.folders)
            return (
              <li key={cs.id} className="rounded-lg border border-line bg-field">
                {renaming?.id === cs.id ? (
                  <div className="p-2.5">
                    <TextInput
                      label="세트 이름 바꾸기"
                      value={renaming.name}
                      onChange={(name) => setRenaming({ id: cs.id, name })}
                    />
                    <div className="mt-2 flex gap-2">
                      <Button onClick={() => setRenaming(null)}>취소</Button>
                      <Button
                        variant="primary"
                        className="flex-1"
                        onClick={() => {
                          s.renameCastSet(cs.id, renaming.name)
                          setRenaming(null)
                        }}
                      >
                        이름 저장
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-1 py-1 pl-3 pr-1.5">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={`${cs.name} 더 보기`}
                        className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
                        onClick={() => setOpenId(open ? null : cs.id)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{cs.name}</span>
                          <span className="block truncate text-[11px] text-dim">
                            슬롯 {cs.slots.length} · {setSummary(cs, s.characters)}
                          </span>
                          {missing.missing > 0 && (
                            <span className="block text-[11px] text-danger">
                              지워진 캐릭터·폴더 {missing.missing}개
                              {missing.emptied ? ` (후보가 모두 지워진 슬롯 ${missing.emptied}개)` : ''} — 불러올 때 뺍니다
                            </span>
                          )}
                        </span>
                        {open ? (
                          <ChevronUp size={15} className="shrink-0 text-dim" />
                        ) : (
                          <ChevronDown size={15} className="shrink-0 text-dim" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`${cs.name} 불러오기`}
                        className="h-10 shrink-0 rounded-lg bg-accent px-3 text-[13px] font-medium text-accent-fg active:brightness-90"
                        onClick={() => load(cs)}
                      >
                        불러오기
                      </button>
                    </div>
                    {open && (
                      <div className="flex flex-wrap justify-end gap-1 border-t border-line px-1.5 py-1">
                        <button
                          type="button"
                          className={cx(small, 'text-fg')}
                          disabled={!s.slots.length}
                          onClick={() => overwrite(cs)}
                        >
                          지금 슬롯으로 덮어쓰기
                        </button>
                        <button
                          type="button"
                          className={cx(small, 'text-fg')}
                          onClick={() => setRenaming({ id: cs.id, name: cs.name })}
                        >
                          이름 바꾸기
                        </button>
                        <button type="button" className={cx(small, 'text-danger')} onClick={() => remove(cs)}>
                          삭제
                        </button>
                      </div>
                    )}
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Sheet>
  )
}
