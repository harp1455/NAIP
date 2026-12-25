/**
 * 백업의 토큰 제거 규칙 — 사용자가 정한 이름이 키인 맵(캐릭터 이름 → R2 폴더, 'folder:<경로>' → 내보내기 번호)은
 * 키 이름이 Secret·Cookie·Token 으로 끝나도 지우지 않는다. 값 모양(토큰)은 그래도 지운다
 */
import { describe, expect, it } from 'vitest'
import { stripCredentials } from '../src/backup/credentials'

describe('stripCredentials keeps user-named map keys', () => {
  it('keeps R2 folder names and export counters whose keys look like secret field names', () => {
    const project = {
      id: 'p1',
      sortRemote: { folders: { Secret: 'chars/secret_v2', 'Fortune Cookie': 'chars/cookie', 민호: 'chars/minho', Token: 'chars/token' } },
      exportCounters: { 'folder:chars/secret': 12, 'folder:chars/minho': 3, 'folder:a/token': 4 }
    }
    const { value, removed } = stripCredentials({ projects: [project] }, 'projects')
    const p = value.projects[0]
    expect(p.sortRemote.folders).toEqual(project.sortRemote.folders)
    expect(p.exportCounters).toEqual(project.exportCounters)
    expect(removed).toEqual([])
  })

  it('still removes token-looking values and real credential fields', () => {
    const { value, removed } = stripCredentials({ folders: { A: 'pst-abcdefghijklmnopqrstuvwxyz012345' }, token: 'x', nested: { apiKey: 'k' } })
    expect(value).toEqual({ folders: { A: '' }, nested: {} })
    expect(removed.sort()).toEqual(['folders.A', 'nested.apiKey', 'token'])
  })

  it('applies the key rule again one level below a user-named map', () => {
    const { value } = stripCredentials({ folders: { Alice: { password: 'p', path: 'x' } } })
    expect(value).toEqual({ folders: { Alice: { path: 'x' } } })
  })
})
