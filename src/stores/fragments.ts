import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { normalizeFragmentPath, type FragmentSource } from '../nai/fragments'
import { removeComments } from '../nai/presets'
import { uid } from '../lib/util'

export interface FragFolder {
  id: number
  name: string
}

/** 조각: 한 줄에 선택지 하나. 프롬프트의 <이름> / <폴더/이름> 이 그중 한 줄로 치환된다 */
export interface Fragment {
  id: number
  name: string
  folderId: number | null
  content: string
}

interface FragmentsState {
  folders: FragFolder[]
  fragments: Fragment[]
  addFolder: (name: string) => number
  renameFolder: (id: number, name: string) => void
  deleteFolder: (id: number) => void
  saveFragment: (f: Omit<Fragment, 'id'> & { id?: number }) => void
  deleteFragment: (id: number) => void
}

export const useFragments = create<FragmentsState>()(
  persist(
    (set) => ({
      folders: [],
      fragments: [],
      addFolder: (name) => {
        const id = uid()
        set((s) => ({ folders: [...s.folders, { id, name: name.trim() || '새 폴더' }] }))
        return id
      },
      renameFolder: (id, name) =>
        set((s) => ({
          folders: s.folders.map((f) => (f.id === id ? { ...f, name: name.trim() || f.name } : f))
        })),
      deleteFolder: (id) =>
        set((s) => ({
          folders: s.folders.filter((f) => f.id !== id),
          fragments: s.fragments.map((f) => (f.folderId === id ? { ...f, folderId: null } : f))
        })),
      saveFragment: (f) => {
        const id = f.id ?? uid()
        const next: Fragment = { ...f, id, name: f.name.trim() || '이름 없음' }
        set((s) => ({
          fragments: s.fragments.some((x) => x.id === id)
            ? s.fragments.map((x) => (x.id === id ? next : x))
            : [...s.fragments, next]
        }))
      },
      deleteFragment: (id) => set((s) => ({ fragments: s.fragments.filter((f) => f.id !== id) }))
    }),
    { name: 'naip-fragments' }
  )
)

export function fragmentPath(f: Fragment, folders: FragFolder[]): string {
  const folder = folders.find((x) => x.id === f.folderId)
  return folder ? `${folder.name}/${f.name}` : f.name
}

/** 조각 라이브러리 사본 — 대기열에 저장해 두었다가 앱을 다시 열어도 같은 조각으로 치환한다 */
export interface FragmentLibrary {
  folders: FragFolder[]
  fragments: Fragment[]
}

export function fragmentLibrary(): FragmentLibrary {
  const { fragments, folders } = useFragments.getState()
  return { folders, fragments }
}

/** 라이브러리 사본으로 치환 소스를 만든다 (폴더/이름, 이름 둘 다로 찾을 수 있다) */
export function fragmentSourceFrom(lib: FragmentLibrary): FragmentSource {
  const map = new Map<string, string[]>()
  for (const f of lib.fragments) {
    // 주석 줄과 꺼 둔 구간(/* … */)은 빼고 줄마다 하나 — 줄 앞뒤 쉼표도 뺀다 ("red hair,"가 "…, , blue eyes"가 되지 않게)
    const lines = removeComments(f.content)
      .split('\n')
      .map((l) => l.replace(/^[\s,]+|[\s,]+$/g, ''))
      .filter(Boolean)
    const full = normalizeFragmentPath(fragmentPath(f, lib.folders))
    map.set(full, lines)
    const bare = normalizeFragmentPath(f.name)
    if (!map.has(bare)) map.set(bare, lines)
  }
  return { getLines: (path) => map.get(path) ?? null }
}

/** 현재 조각 라이브러리의 스냅샷으로 치환 소스를 만든다 */
export function fragmentSource(): FragmentSource {
  return fragmentSourceFrom(fragmentLibrary())
}
