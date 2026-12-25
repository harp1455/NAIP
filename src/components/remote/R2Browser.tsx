/**
 * R2 둘러보기 (따로 여는 창) — 폴더(접두어)를 따라 들어가며 파일을 보고, 이름 바꾸기·옮기기·복사·지우기,
 * 여러 개 골라 옮기기·지우기·주소 복사, 기기에서 그림 올리기, 공개 주소 확인.
 * 썸네일은 이 앱이 올린 그림이면 기기의 히스토리 썸네일을, 아니면 공개 주소에서 받는다.
 * 지우기·덮어쓰기는 항상 확인을 받는다.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CheckSquare, ChevronRight, Copy, File, Folder, FolderPlus, ImageOff, MoreHorizontal, RefreshCw, Upload } from 'lucide-react'
import { formatBytes } from '../../project/convert'
import { useProjects } from '../../project/store'
import { checkPublicUrl, type UrlCheck } from '../../remote/check'
import { baseName, dotSegmentKey, isImageKey, joinKey, mimeOfKey, normalizeKey, parentPrefix, publicUrl } from '../../remote/keys'
import { copyObject, deleteObjects, folderKeys, makeFolder, moveFolder, moveObject, moveObjects, OpError, type BatchResult, type OpsDeps } from '../../remote/ops'
import { profileLabel, s3For, useR2, type R2Profile } from '../../remote/profiles'
import { describeS3Error, S3Error, type RemoteObject } from '../../remote/s3'
import { sha256Hex } from '../../remote/sigv4'
import { defaultTransport } from '../../remote/transport'
import { countingTransport } from '../../remote/usage'
import { getStorage } from '../../storage'
import type { RemoteRecord } from '../../storage/remote-repo'
import { copyTextWithToast } from '../../lib/share'
import { cx } from '../../lib/util'
import { toast } from '../../stores/toast'
import { Button, Empty, IconButton, Select, Sheet, TextInput } from '../ui'
import { formatDate, Thumb, useMetas } from '../project/common'

type SortKey = 'name' | 'date' | 'size'

interface Listing {
  prefix: string
  folders: string[]
  objects: RemoteObject[]
  next: string | null
}

const SORTS: { value: SortKey; label: string }[] = [
  { value: 'name', label: '이름순' },
  { value: 'date', label: '최근 순' },
  { value: 'size', label: '큰 순' }
]

export function sortObjects(list: readonly RemoteObject[], by: SortKey): RemoteObject[] {
  const cmp = new Intl.Collator('ko', { numeric: true })
  const out = [...list]
  if (by === 'name') out.sort((a, b) => cmp.compare(a.key, b.key))
  else if (by === 'date') out.sort((a, b) => b.lastModified - a.lastModified)
  else out.sort((a, b) => b.size - a.size)
  return out
}

/** 이름에 검색어가 들어간 것 (대소문자 무시) */
export function matchName(key: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || baseName(key).toLowerCase().includes(q)
}

function describeBatch(what: string, r: BatchResult): string {
  return r.failed.length ? `${what} ${r.ok.length}개 · 실패 ${r.failed.length}개 (${r.failed[0].key}: ${r.failed[0].error})` : `${what} ${r.ok.length}개`
}

function errorText(e: unknown): string {
  return e instanceof OpError ? e.message : describeS3Error(e)
}

function RemoteThumb(props: { obj: RemoteObject; record?: RemoteRecord; meta?: Parameters<typeof Thumb>[0]['meta']; publicBase: string; className?: string }): ReactNode {
  const [broken, setBroken] = useState(false)
  if (props.record?.imageId != null && props.meta) return <Thumb meta={props.meta} className={props.className} />
  if (isImageKey(props.obj.key) && props.publicBase && !broken && !dotSegmentKey(props.obj.key)) {
    return (
      <img
        src={publicUrl(props.publicBase, props.obj.key)}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setBroken(true)}
        className={cx('bg-raised object-cover', props.className)}
      />
    )
  }
  return (
    <div className={cx('flex items-center justify-center bg-raised text-dim', props.className)}>
      {isImageKey(props.obj.key) ? <ImageOff size={18} /> : <File size={18} />}
    </div>
  )
}

function DetailSheet(props: {
  obj: RemoteObject
  record?: RemoteRecord
  meta?: Parameters<typeof Thumb>[0]['meta']
  profile: R2Profile
  ops: () => Promise<OpsDeps>
  onChanged: () => void
  onClose: () => void
}): ReactNode {
  const { obj, profile } = props
  // . 이나 .. 조각이 든 이름은 주소가 다른 파일로 풀린다 — 주소도 작업도 내주지 않는다
  const odd = dotSegmentKey(obj.key)
  const url = profile.publicBase && !odd ? publicUrl(profile.publicBase, obj.key) : ''
  const [check, setCheck] = useState<UrlCheck | null>(null)
  const [busy, setBusy] = useState(false)
  const project = useProjects((s) => (props.record?.projectId ? s.projects.find((x) => x.id === props.record!.projectId) : undefined))

  const act = async (fn: (d: OpsDeps) => Promise<string | void>, done: string): Promise<void> => {
    setBusy(true)
    try {
      await fn(await props.ops())
      toast(done)
      props.onChanged()
      props.onClose()
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(false)
    }
  }

  const rename = (): void => {
    const name = window.prompt('새 이름', baseName(obj.key))?.trim()
    if (!name || name === baseName(obj.key)) return
    void act((d) => moveObject(d, obj.key, joinKey(parentPrefix(obj.key), name)), '이름을 바꿨습니다')
  }
  const move = (): void => {
    const folder = window.prompt('옮길 폴더 (버킷 맨 위부터, 예: cast/GM/)', parentPrefix(obj.key))
    if (folder === null) return
    void act((d) => moveObject(d, obj.key, joinKey(normalizeKey(folder), baseName(obj.key))), '옮겼습니다')
  }
  const copy = (): void => {
    const to = window.prompt('복사본 경로', obj.key.replace(/(\.[^./]+)?$/, '_복사$1'))?.trim()
    if (!to) return
    void act((d) => copyObject(d, obj.key, to), '복사했습니다')
  }
  const remove = (): void => {
    if (!window.confirm(`${obj.key}\n이 파일을 버킷에서 지울까요? 되돌릴 수 없습니다. 채팅에 넣은 주소도 더는 열리지 않습니다.`)) return
    void act(async (d) => {
      const r = await deleteObjects(d, [obj.key])
      if (r.failed.length) throw new OpError(r.failed[0].error)
    }, '지웠습니다')
  }
  const runCheck = async (): Promise<void> => {
    if (!url) return
    setBusy(true)
    try {
      // 공개 주소 받기도 Class B로 센다 (올린 뒤 확인·연결 테스트와 같게)
      setCheck(await checkPublicUrl(url, { size: obj.size }, countingTransport(profile.id, defaultTransport(), () => 'B')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet title={baseName(obj.key)} onClose={props.onClose} top>
      <RemoteThumb obj={obj} record={props.record} meta={props.meta} publicBase={profile.publicBase} className="mx-auto max-h-[45vh] w-full rounded-lg object-contain" />
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-dim">경로</dt>
        <dd className="break-all font-mono">{obj.key}</dd>
        <dt className="text-dim">크기</dt>
        <dd>{formatBytes(obj.size)}</dd>
        <dt className="text-dim">올린 때</dt>
        <dd>{obj.lastModified ? formatDate(obj.lastModified) : '-'}</dd>
        <dt className="text-dim">ETag</dt>
        <dd className="break-all font-mono text-dim">{obj.etag}</dd>
        <dt className="text-dim">이 기기</dt>
        <dd>
          {props.record
            ? `이 앱이 올림${props.record.imageId != null ? ` · 히스토리 #${props.record.imageId}` : ''}${project ? ` · ${project.name}` : ''}`
            : '이 기기에 올린 기록 없음'}
        </dd>
      </dl>
      {url && (
        <div className="mt-3 rounded-lg border border-line bg-field p-2.5">
          <div className="break-all font-mono text-[11px] text-dim">{url}</div>
          <div className="mt-1.5 flex gap-2">
            <Button className="h-9 flex-1 px-3" onClick={() => void copyTextWithToast(url, '공개 주소를')}>
              <Copy size={14} /> 주소 복사
            </Button>
            <Button className="h-9 flex-1 px-3" disabled={busy} onClick={() => void runCheck()}>
              공개 주소 확인
            </Button>
          </div>
          {check && <p className={cx('mt-1.5 text-xs', check.ok ? 'text-ok' : 'text-danger')}>{check.message}</p>}
        </div>
      )}
      {odd && (
        <p role="alert" className="mt-3 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
          이름에 . 이나 .. 폴더가 있어 주소가 다른 파일을 가리킵니다. 이 앱에서는 옮기거나 지울 수 없으니 다른 도구로 정리해 주세요.
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button disabled={busy || odd} onClick={rename}>
          이름 바꾸기
        </Button>
        <Button disabled={busy || odd} onClick={move}>
          옮기기
        </Button>
        <Button disabled={busy || odd} onClick={copy}>
          복사
        </Button>
        <Button variant="danger" disabled={busy || odd} onClick={remove}>
          지우기
        </Button>
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-dim">
        R2에는 이름 바꾸기가 없어 새 이름으로 복사하고 복사본을 확인한 뒤 원래 파일을 지웁니다. 확인이 안 되면 원래 파일은 그대로 둡니다.
      </p>
    </Sheet>
  )
}

export default function R2Browser(props: { profileId: string; onClose: () => void; initialPrefix?: string }): ReactNode {
  const profiles = useR2((s) => s.profiles)
  const [profileId, setProfileId] = useState(props.profileId)
  const profile = profiles.find((x) => x.id === profileId) ?? profiles[0] ?? null
  const [prefix, setPrefix] = useState(() => props.initialPrefix ?? profile?.prefix ?? '')
  const [listing, setListing] = useState<Listing | null>(null)
  const [records, setRecords] = useState<Map<string, RemoteRecord>>(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState<SortKey>('name')
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [detail, setDetail] = useState<RemoteObject | null>(null)
  const [folderMenu, setFolderMenu] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ label: string; done: number; total: number } | null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)
  const seq = useRef(0)

  const ops = useCallback(async (): Promise<OpsDeps> => {
    if (!profile) throw new OpError('R2 연결이 없습니다')
    return { s3: await s3For(profile), repo: (await getStorage()).remote, profileId: profile.id }
  }, [profile])

  const load = useCallback(
    async (at: string, more = false): Promise<void> => {
      if (!profile) return
      const my = ++seq.current
      setLoading(true)
      setError(null)
      try {
        const s3 = await s3For(profile)
        const page = await s3.listObjects({ prefix: at, delimiter: '/', maxKeys: 500, token: more ? listing?.next : null })
        const recs = more ? null : await (await getStorage()).remote.prefixRecords(profile.id, at)
        if (my !== seq.current) return
        const objects = page.objects.filter((o) => o.key !== at)
        setListing((cur) =>
          more && cur && cur.prefix === at
            ? { prefix: at, folders: [...cur.folders, ...page.prefixes], objects: [...cur.objects, ...objects], next: page.next }
            : { prefix: at, folders: page.prefixes, objects, next: page.next }
        )
        if (recs) setRecords(new Map(recs.map((r) => [r.key, r])))
      } catch (e) {
        if (my === seq.current) setError(describeS3Error(e))
      } finally {
        if (my === seq.current) setLoading(false)
      }
    },
    [profile, listing?.next]
  )

  useEffect(() => {
    setSelected(new Set())
    void load(prefix)
  }, [prefix, profile?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const reload = (): void => void load(prefix)
  const objects = useMemo(() => sortObjects((listing?.objects ?? []).filter((o) => matchName(o.key, query)), sortBy), [listing, query, sortBy])
  const folders = (listing?.folders ?? []).filter((f) => matchName(f, query))
  const metas = useMetas(useMemo(() => [...records.values()].map((r) => r.imageId).filter((x): x is number => x != null), [records]))

  const crumbs = prefix ? prefix.slice(0, -1).split('/') : []

  const batch = async (label: string, keys: readonly string[], fn: (d: OpsDeps, onProgress: (n: number) => void) => Promise<BatchResult>): Promise<void> => {
    setBusy({ label, done: 0, total: keys.length })
    try {
      const r = await fn(await ops(), (done) => setBusy((b) => (b ? { ...b, done } : b)))
      toast(describeBatch(label, r), r.failed.length > 0)
    } catch (e) {
      toast(errorText(e), true)
    } finally {
      setBusy(null)
      setSelected(new Set())
      setSelecting(false)
      reload()
    }
  }

  const deleteSelected = (): void => {
    const keys = [...selected]
    if (!keys.length) return
    if (!window.confirm(`고른 파일 ${keys.length}개를 버킷에서 지울까요? 되돌릴 수 없습니다. 채팅에 넣은 주소도 더는 열리지 않습니다.`)) return
    void batch('지움', keys, (d, p) => deleteObjects(d, keys, p))
  }
  const moveSelected = (): void => {
    const keys = [...selected]
    const folder = keys.length ? window.prompt(`고른 ${keys.length}개를 옮길 폴더 (버킷 맨 위부터)`, prefix) : null
    if (folder === null) return
    const to = normalizeKey(folder.trim() ? (folder.endsWith('/') ? folder : `${folder}/`) : '')
    if (to === prefix) return
    void batch('옮김', keys, (d, onProgress) => moveObjects(d, keys, to, { onProgress }))
  }
  const copySelectedUrls = (): void => {
    if (!profile?.publicBase || !selected.size) return
    const urls = sortObjects(
      (listing?.objects ?? []).filter((o) => selected.has(o.key)),
      'name'
    ).map((o) => publicUrl(profile.publicBase, o.key))
    void copyTextWithToast(urls.join('\n'), `주소 ${urls.length}개를`)
  }

  const newFolder = (): void => {
    const name = window.prompt('새 폴더 이름', '')?.trim()
    if (!name) return
    void (async () => {
      try {
        const key = await makeFolder(await ops(), joinKey(prefix, name, ''))
        setPrefix(key)
      } catch (e) {
        toast(errorText(e), true)
      }
    })()
  }

  const renameFolder = (folder: string): void => {
    setFolderMenu(null)
    const name = window.prompt('폴더 새 이름', baseName(folder))?.trim()
    if (!name || name === baseName(folder)) return
    const to = joinKey(parentPrefix(folder), name, '')
    void (async () => {
      setBusy({ label: '폴더 이름 바꾸기', done: 0, total: 0 })
      try {
        const r = await moveFolder(await ops(), folder, to, (done, total) => setBusy({ label: '폴더 이름 바꾸기', done, total }))
        toast(describeBatch('옮김', r), r.failed.length > 0)
      } catch (e) {
        toast(errorText(e), true)
      } finally {
        setBusy(null)
        reload()
      }
    })()
  }

  const deleteFolder = (folder: string): void => {
    setFolderMenu(null)
    void (async () => {
      try {
        const d = await ops()
        const keys = await folderKeys(d, folder)
        if (!window.confirm(`${folder}\n폴더 안 파일 ${keys.length}개(하위 폴더 포함)를 모두 지울까요? 되돌릴 수 없습니다.`)) return
        await batch('지움', keys, (dd, p) => deleteObjects(dd, keys, p))
      } catch (e) {
        toast(errorText(e), true)
      }
    })()
  }

  /** 기기에서 고른 파일을 지금 폴더에 그대로 올린다 (변환은 프로젝트 내보내기에서) */
  const uploadFiles = async (files: readonly File[]): Promise<void> => {
    if (!profile || !files.length) return
    setBusy({ label: '올리기', done: 0, total: files.length })
    let d: OpsDeps
    try {
      d = await ops()
    } catch (e) {
      // 키를 못 읽는 등 연결 오류 — 진행 표시를 지워 아래 단추가 돌아오게
      setBusy(null)
      toast(`올리지 못했습니다: ${errorText(e)}`, true)
      return
    }
    const clashes: { key: string; bytes: Uint8Array; type: string; sha: string }[] = []
    let ok = 0
    const failed: string[] = []
    const put = async (key: string, bytes: Uint8Array, type: string, sha: string, ifNoneMatch: boolean): Promise<void> => {
      await d.s3.put(key, bytes, { contentType: type, cacheControl: profile.cacheControl, meta: { sha256: sha }, ifNoneMatch })
    }
    for (const [i, f] of files.entries()) {
      const key = joinKey(prefix, f.name)
      try {
        const bytes = new Uint8Array(await f.arrayBuffer())
        const sha = await sha256Hex(bytes)
        const type = f.type || mimeOfKey(key)
        try {
          await put(key, bytes, type, sha, true)
          ok++
        } catch (e) {
          if (e instanceof S3Error && e.status === 412) clashes.push({ key, bytes, type, sha })
          else throw e
        }
      } catch (e) {
        failed.push(`${f.name}: ${errorText(e)}`)
      }
      setBusy({ label: '올리기', done: i + 1, total: files.length })
    }
    if (clashes.length && window.confirm(`같은 이름의 파일 ${clashes.length}개가 이미 있습니다 (${clashes[0].key} …). 덮어쓸까요?`)) {
      for (const c of clashes) {
        try {
          await put(c.key, c.bytes, c.type, c.sha, false)
          ok++
        } catch (e) {
          failed.push(`${baseName(c.key)}: ${errorText(e)}`)
        }
      }
    }
    setBusy(null)
    toast(`${ok}개 올림${failed.length ? ` · 실패 ${failed.length}개 (${failed[0]})` : ''}`, failed.length > 0)
    reload()
  }

  if (!profile) {
    return (
      <Sheet title="R2 둘러보기" onClose={props.onClose}>
        <Empty>R2 연결이 없습니다. 설정에서 연결을 먼저 추가해 주세요</Empty>
      </Sheet>
    )
  }

  const detailRecord = detail ? records.get(detail.key) : undefined
  const toggle = (key: string): void =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  return (
    <Sheet
      title="R2 둘러보기"
      onClose={props.onClose}
      actions={
        <>
          <IconButton label="새로고침" onClick={reload}>
            <RefreshCw size={18} className={cx(loading && 'animate-spin')} />
          </IconButton>
          <IconButton label={selecting ? '고르기 끝' : '여러 개 고르기'} active={selecting} onClick={() => (setSelecting(!selecting), setSelected(new Set()))}>
            <CheckSquare size={18} />
          </IconButton>
        </>
      }
      footer={
        busy ? (
          <div className="flex-1 text-xs" aria-live="polite">
            {busy.label} {busy.total ? `${busy.done}/${busy.total}` : '…'}
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised">
              <div className="h-full bg-accent" style={{ width: `${busy.total ? (busy.done / busy.total) * 100 : 0}%` }} />
            </div>
          </div>
        ) : selecting ? (
          <>
            <span className="flex flex-1 items-center text-xs text-dim">{selected.size}개 고름</span>
            {profile.publicBase && (
              <Button disabled={!selected.size} onClick={copySelectedUrls}>
                주소 복사
              </Button>
            )}
            <Button disabled={!selected.size} onClick={moveSelected}>
              옮기기
            </Button>
            <Button variant="danger" disabled={!selected.size} onClick={deleteSelected}>
              지우기
            </Button>
          </>
        ) : (
          <>
            <Button className="flex-1" onClick={newFolder}>
              <FolderPlus size={16} /> 새 폴더
            </Button>
            <Button className="flex-1" onClick={() => fileInput.current?.click()}>
              <Upload size={16} /> 기기에서 올리기
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])]
                e.target.value = ''
                void uploadFiles(files)
              }}
            />
          </>
        )
      }
    >
      {profiles.length > 1 && (
        <Select
          label="R2 연결"
          className="mb-2"
          value={profile.id}
          options={profiles.map((x) => ({ value: x.id, label: `${profileLabel(x)} · ${x.bucket}` }))}
          onChange={(id) => {
            setProfileId(id)
            setPrefix(profiles.find((x) => x.id === id)?.prefix ?? '')
          }}
        />
      )}
      <nav aria-label="폴더 위치" className="scroll-thin flex items-center gap-0.5 overflow-x-auto whitespace-nowrap pb-1 text-sm">
        <button type="button" onClick={() => setPrefix('')} className={cx('h-9 rounded-md px-1.5 font-mono', prefix ? 'text-accent' : 'font-semibold')}>
          {profile.bucket}
        </button>
        {crumbs.map((c, i) => {
          const at = `${crumbs.slice(0, i + 1).join('/')}/`
          return (
            <span key={at} className="flex items-center">
              <ChevronRight size={14} className="text-dim" />
              <button type="button" onClick={() => setPrefix(at)} className={cx('h-9 rounded-md px-1.5', at === prefix ? 'font-semibold' : 'text-accent')}>
                {c}
              </button>
            </span>
          )
        })}
      </nav>
      <div className="flex gap-1.5 pb-2">
        <TextInput label="이 폴더에서 이름 찾기" value={query} onChange={setQuery} placeholder="이름 찾기" />
        <Select label="정렬" className="w-28 shrink-0" value={sortBy} options={SORTS} onChange={setSortBy} />
      </div>
      {error && (
        <p role="alert" className="mb-2 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
          {error}
        </p>
      )}
      {folders.length > 0 && (
        <ul className="mb-2 divide-y divide-line rounded-lg border border-line" aria-label="폴더">
          {folders.map((f) => (
            <li key={f} className="flex items-center">
              <button type="button" onClick={() => setPrefix(f)} className="flex min-h-12 min-w-0 flex-1 items-center gap-2 px-3 text-left text-sm">
                <Folder size={18} className="shrink-0 text-accent" />
                <span className="truncate">{baseName(f)}</span>
              </button>
              <IconButton label={`${baseName(f)} 폴더 메뉴`} onClick={() => setFolderMenu(f)}>
                <MoreHorizontal size={18} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {!loading && !error && listing && !folders.length && !objects.length && <Empty>{query ? '찾는 이름이 없습니다' : '빈 폴더입니다'}</Empty>}
      {objects.length > 0 && (
        <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4" aria-label="파일">
          {objects.map((o) => {
            const rec = records.get(o.key)
            const on = selected.has(o.key)
            const odd = dotSegmentKey(o.key)
            return (
              <li key={o.key}>
                <button
                  type="button"
                  aria-pressed={selecting ? on : undefined}
                  onClick={() => (selecting ? !odd && toggle(o.key) : setDetail(o))}
                  className={cx('relative block w-full overflow-hidden rounded-lg border-2 text-left', on ? 'border-accent' : 'border-transparent')}
                >
                  <RemoteThumb obj={o} record={rec} meta={rec?.imageId != null ? metas.get(rec.imageId) : undefined} publicBase={profile.publicBase} className="aspect-square w-full" />
                  <span className="block truncate px-0.5 pt-0.5 text-[11px]">{baseName(o.key)}</span>
                  {odd ? (
                    <span className="block truncate px-0.5 text-[10px] text-danger">다룰 수 없는 이름</span>
                  ) : (
                    <span className="block truncate px-0.5 text-[10px] text-dim">
                      {formatBytes(o.size)}
                      {rec ? ' · 이 앱' : ''}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {listing?.next && (
        <Button variant="ghost" className="mt-2 w-full" disabled={loading} onClick={() => void load(prefix, true)}>
          {loading ? '읽는 중…' : '더 보기'}
        </Button>
      )}
      {detail && (
        <DetailSheet
          obj={detail}
          record={detailRecord}
          meta={detailRecord?.imageId != null ? metas.get(detailRecord.imageId) : undefined}
          profile={profile}
          ops={ops}
          onChanged={reload}
          onClose={() => setDetail(null)}
        />
      )}
      {folderMenu && (
        <Sheet title={baseName(folderMenu)} onClose={() => setFolderMenu(null)} top>
          <div className="break-all pb-2 font-mono text-xs text-dim">{folderMenu}</div>
          <div className="flex flex-col gap-2">
            <Button onClick={() => (setPrefix(folderMenu), setFolderMenu(null))}>열기</Button>
            <Button onClick={() => renameFolder(folderMenu)}>이름 바꾸기</Button>
            <Button variant="danger" onClick={() => deleteFolder(folderMenu)}>
              폴더째 지우기
            </Button>
          </div>
        </Sheet>
      )}
    </Sheet>
  )
}
