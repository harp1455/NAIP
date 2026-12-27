import { mcpPanel } from '../mcp'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { ArchiveRestore, Eye, EyeOff } from 'lucide-react'
import { cleanSaveFormat, cleanWebpQuality, saveFormatHint, SAVE_FORMATS, WEBP_QUALITIES } from '../lib/saveFormat'
import { backupReminder, lastBackupLines, snoozeBackupReminder, useLastBackup } from '../lib/lastBackup'
import { useProjects } from '../project/store'
import { useTagUsage } from '../stores/tagUsage'
import { limitPruneRisk, limitQuestion, useHistory } from '../stores/history'
import { anlasOf, DELAY_MAX, DELAY_MIN, useSettings } from '../stores/settings'
import { CURRENT_BUILD, releaseKind, useUpdate } from '../stores/update'
import { useGeneration } from '../stores/generation'
import { useWorkBusy } from '../lib/workAwake'
import { BUILTIN_RESOLUTIONS } from '../nai/resolutionList'
import { ResolutionListSheet } from './ResolutionListSheet'
import { V5Gauge } from './V5Gauge'
import { LicenseNotice } from './LicenseNotice'
import { StorageGroup } from './StorageSettings'
import { R2Settings } from './remote/R2Settings'
import { askNotifications, NotifyRow } from './NotifyRow'
import { confirmStopWork } from './remote/stopWork'
import { Button, IconButton, Row, Select, SliderRow, TextInput, Toggle } from './ui'
import { useDeleteImages } from './DeleteImagesDialog'

function mountMcp(el: HTMLDivElement | null) { if (el) el.replaceChildren(mcpPanel()) }

// 백업·복원 화면은 열 때만 불러온다 (src/backup 이 첫 화면 번들에 들어가지 않게)
const BackupSheet = lazy(() => import('./BackupSheet'))

const LIMITS = [0, 200, 500, 1000, 3000].map((value) => ({
  value,
  label: value ? `최근 ${value.toLocaleString()}장` : '제한 없음'
}))

/**
 * 보관 한도 바꾸기 — 낮춰서 다음 생성 때 지워질 그림이 있으면 몇 장(그중 저장하지 않은 것 몇 장)인지 말하며 먼저 묻는다.
 * 묻는 동안 칸은 그대로(지금 한도)다. 아니라고 하면 바꾸지 않는다
 */
export async function changeHistoryLimit(next: number): Promise<boolean> {
  const now = useSettings.getState().historyLimit
  if (next === now) return false
  const lowering = next > 0 && (now === 0 || next < now)
  if (lowering) {
    const risk = await limitPruneRisk(next).catch((e: unknown) => {
      console.warn('보관 한도 정리 대상을 셀 수 없습니다', e)
      return null
    })
    const ask = limitQuestion(next, risk)
    if (ask && !window.confirm(ask)) return false
  }
  useSettings.getState().patch({ historyLimit: next })
  return true
}

const TIER_LABEL = { paper: 'Paper (무료)', tablet: 'Tablet', scroll: 'Scroll', opus: 'Opus' } as const

function Group(props: { title: string; children: ReactNode }): ReactNode {
  return (
    <section className="rounded-xl border border-line bg-panel px-3 py-2">
      <h3 className="py-1 text-xs font-semibold text-dim">{props.title}</h3>
      {props.children}
    </section>
  )
}

/** 자동완성에서 고른 태그 기록 — 다음 추천에서 앞에 나온다 */
function TagUsageRow(): ReactNode {
  const { entries, clear } = useTagUsage()
  const n = Object.keys(entries).length
  return (
    <Row label="자주 쓴 태그 우선" hint={`자동완성에서 고른 태그 ${n}개를 기억해 추천 맨 앞(★)에 보여 줍니다`}>
      <Button
        variant="ghost"
        disabled={n === 0}
        onClick={() => window.confirm('기억한 태그 기록을 모두 지울까요?') && clear()}
      >
        기록 지우기
      </Button>
    </Row>
  )
}

/** 해상도 고르는 칸에 보일 크기 — 내 해상도 더하기, 기본 해상도 숨기기 */
function ResolutionListRow(): ReactNode {
  const resolutions = useSettings((x) => x.resolutions)
  const hidden = useSettings((x) => x.hiddenResolutions)
  const [open, setOpen] = useState(false)
  const shown = BUILTIN_RESOLUTIONS.length - hidden.length
  return (
    <>
      <Row
        label="해상도 목록"
        hint={`해상도 고르는 칸에 보일 크기를 더하고, 빼고, 순서를 바꿉니다 (기본 ${shown}개${resolutions.length ? ` · 내 해상도 ${resolutions.length}개` : ''})`}
      >
        <Button onClick={() => setOpen(true)}>편집</Button>
      </Row>
      {open && <ResolutionListSheet onClose={() => setOpen(false)} />}
    </>
  )
}

/** 지난 배치에서 장당 어디에 시간이 들었는지 — 느릴 때 원인을 가려내기 위한 표시 */
function SpeedReport(): ReactNode {
  const t = useGeneration((g) => g.lastBatch)
  const delayMax = useSettings((x) => x.delayMax)
  if (!t) return null
  const sec = (ms: number): string => `${(ms / 1000).toFixed(1)}초`
  const mb = (bytes: number): string => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)}MB` : `${Math.round(bytes / 1024)}KB`)
  // 설정한 간격보다 1초 넘게 더 쉬었다면 앱이 뒤에서 느려졌다는 뜻
  const slowGap = t.gapMs > (delayMax + 1) * 1000
  const rows: [string, string, string][] = [
    ['보내기 + 서버가 그리는 시간', sec(t.waitMs), `요청 크기 ${mb(t.sentBytes)}`],
    ['결과 내려받기', sec(t.downloadMs), `받은 크기 ${mb(t.receivedBytes)}`],
    ['기기에 저장', sec(t.processMs), '간격과 겹쳐서 진행'],
    ['다음 장까지 쉰 시간', t.gapMs ? sec(t.gapMs) : '-', slowGap ? '설정보다 김 — 앱이 뒤에서 느려짐' : '']
  ]
  return (
    <div className="my-2 rounded-lg border border-line bg-field p-2.5 text-xs">
      <div className="flex items-baseline justify-between">
        <span className="text-dim">지난 배치 속도 ({t.count}장)</span>
        <span className="font-mono text-sm text-fg">장당 {sec(t.perImageMs)}</span>
      </div>
      <ul className="mt-1.5 flex flex-col gap-1">
        {rows.map(([label, value, note]) => (
          <li key={label} className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-dim">{label}</span>
            {note && <span className={note.startsWith('설정보다') ? 'text-danger' : 'text-dim'}>{note}</span>}
            <span className="w-12 shrink-0 text-right font-mono tabular-nums text-fg">{value}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function UpdateGroup(): ReactNode {
  const s = useSettings()
  const u = useUpdate()
  // 생성·R2 올리기·내보내기 중에는 설치하지 않는다 (설치하면 앱이 다시 시작돼 그 일이 끊긴다)
  const work = useWorkBusy()
  const [showToken, setShowToken] = useState(false)
  const newer = u.info !== null && releaseKind(u.info) === 'newer'
  const busy = u.status === 'checking' || u.status === 'downloading'
  return (
    <Group title="앱 업데이트">
      <Row
        label={`NAIP ${__APP_VERSION__}${CURRENT_BUILD ? ` (빌드 ${CURRENT_BUILD})` : ' (직접 설치한 빌드)'}`}
        hint={
          u.status === 'checking'
            ? '확인하는 중…'
            : newer
              ? `새 버전이 있습니다: ${u.info!.title}`
              : u.status === 'latest'
                ? '최신 버전입니다'
                : u.status === 'older'
                  ? '최신 릴리스가 이 앱보다 옛 버전입니다'
                : '앱을 열 때마다 자동으로 확인합니다'
        }
      >
        <Button disabled={busy} onClick={() => void u.check()}>
          업데이트 확인
        </Button>
      </Row>
      {u.error && (
        <p role="alert" className="mb-2 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
          {u.error}
        </p>
      )}
      {u.status === 'older' && u.info && (
        <p role="alert" className="mb-2 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
          {`최신 릴리스 ${u.info.title} — 이 앱(${__APP_VERSION__})보다 옛 버전이라 업데이트로 띄우지 않습니다. 깔면 저장소를 열지 못하거나 기능이 빠질 수 있습니다.`}
        </p>
      )}
      {newer && (
        <div className="mb-2 rounded-lg border border-accent bg-accent/10 p-2.5">
          {u.info!.notes && (
            <p className="mb-2 max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-xs text-fg">{u.info!.notes}</p>
          )}
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || !!work}
            onClick={() => void u.install()}
          >
            {u.status === 'downloading'
              ? `내려받는 중 ${u.progress === null ? '…' : `${Math.round(u.progress * 100)}%`}`
              : u.status === 'ready'
                ? '받은 업데이트 설치'
                : `내려받아 설치 (${(u.info!.size / 1048576).toFixed(1)}MB)`}
          </Button>
          <p className="mt-1.5 text-[11px] text-dim">
            {work
              ? `${work} 중에는 설치할 수 없습니다 — 끝난 뒤 설치해 주세요.`
              : '내려받은 뒤 뜨는 설치 화면에서 "업데이트"를 누르면 됩니다. 처음 한 번은 "이 출처 허용"을 켜야 합니다. 데이터는 그대로 유지됩니다.'}
          </p>
        </div>
      )}
      {s.secretErrors.githubToken && <p className="pt-1 text-xs text-danger">{s.secretErrors.githubToken}</p>}
      <details className="pb-2 text-xs text-dim">
        <summary className="cursor-pointer py-1.5">저장소 · 비공개 저장소용 토큰</summary>
        <label className="mt-1 flex flex-col gap-1">
          GitHub 저장소 (소유자/이름)
          <TextInput label="GitHub 저장소" value={s.updateRepo} onChange={(updateRepo) => s.patch({ updateRepo })} className="font-mono" />
        </label>
        <label className="mt-2 flex flex-col gap-1">
          GitHub 토큰 — 저장소가 비공개일 때만 필요합니다
          <span className="flex gap-1.5">
            <TextInput
              label="GitHub 토큰"
              type={showToken ? 'text' : 'password'}
              value={s.githubToken}
              onChange={(githubToken) => s.setGithubToken(githubToken)}
              placeholder="github_pat_..."
              className="font-mono"
            />
            <IconButton label={showToken ? '토큰 숨기기' : '토큰 보기'} onClick={() => setShowToken(!showToken)} className="h-11 w-11">
              {showToken ? <EyeOff size={18} /> : <Eye size={18} />}
            </IconButton>
          </span>
        </label>
        <p className="mt-1.5 leading-relaxed">
          GitHub → Settings → Developer settings → Fine-grained tokens 에서 이 저장소만 고르고 Contents 권한을
          "Read-only"로 준 토큰을 만들어 넣으세요. 토큰은 이 기기에만 저장되고 GitHub에만 보냅니다.
        </p>
      </details>
    </Group>
  )
}

/**
 * 백업한 지 오래됐을 때 설정 화면 맨 위에 한 번 알려 주는 카드 — 잃으면 아까운 것(히스토리 50장 넘게, 또는 프로젝트)을
 * 담은 백업이 14일 넘게 없을 때만 (가벼운 백업은 히스토리를 빼므로 히스토리는 따로 센다, lib/lastBackup.ts).
 * "나중에"를 누르면 14일 동안 숨긴다. 알림(토스트)은 띄우지 않는다.
 * onBackup(full): 히스토리가 빠져 알렸으면 백업 화면에서 전체 백업을 골라 둔다
 */
function BackupReminder(props: { historyCount: number; onBackup: (full: boolean) => void }): ReactNode {
  const last = useLastBackup()
  const projectCount = useProjects((p) => p.projects.length)
  const card = backupReminder(last, { historyCount: props.historyCount, projectCount })
  if (!card) return null
  return (
    <section className="rounded-xl border border-accent/30 bg-accent/5 px-3 py-2.5" aria-label="백업 알림" data-testid="backup-reminder">
      <div className="flex items-start gap-2">
        <ArchiveRestore size={18} className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="break-keep text-sm font-medium">{card.title}</p>
          <p className="mt-0.5 break-keep text-xs leading-relaxed text-dim">{card.body} "나중에"는 14일 뒤에 다시 알려 줍니다.</p>
        </div>
      </div>
      <div className="mt-1.5 flex justify-end gap-1.5">
        <Button variant="ghost" className="h-9 px-3" onClick={() => snoozeBackupReminder()}>
          나중에
        </Button>
        <Button className="h-9 px-3 text-accent" onClick={() => props.onBackup(card.history)}>
          {card.history ? '전체 백업하기' : '백업하기'}
        </Button>
      </div>
    </section>
  )
}

export function SettingsPane(): ReactNode {
  const s = useSettings()
  const history = useHistory()
  const del = useDeleteImages()
  const [draft, setDraft] = useState(s.token)
  // 토큰은 암호화 저장소에서 늦게 읽혀 올 수 있다 — 아직 아무것도 안 적었으면 채워 넣는다
  useEffect(() => {
    if (s.secretsLoaded && !draft && s.token) setDraft(s.token)
  }, [s.secretsLoaded, s.token]) // eslint-disable-line react-hooks/exhaustive-deps
  const [show, setShow] = useState(false)
  const [checking, setChecking] = useState(false)
  // 백업·복원 화면 — 'full': 백업 알림 카드에서 열어 전체 백업을 골라 둔다
  const [backupOpen, setBackupOpen] = useState<false | 'light' | 'full'>(false)
  const lastBackup = useLastBackup()
  const anlas = anlasOf(s.subscription)

  const verify = (): void => {
    s.setToken(draft)
    setChecking(true)
    void useSettings
      .getState()
      .refreshSubscription()
      .finally(() => setChecking(false))
  }

  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-xl flex-col gap-3 p-3">
        <BackupReminder historyCount={history.total} onBackup={(full) => setBackupOpen(full ? 'full' : 'light')} />
        <Group title="NovelAI 계정">
          <p className="pb-2 text-xs text-dim">
            NovelAI 웹 → 설정 → Account → Get Persistent API Token 에서 발급한 토큰(pst-…)을
            붙여 넣으세요. {import.meta.env.VITE_MCP_PREVIEW === '1'
              ? 'PC 시험판에서는 새로고침하거나 탭을 닫으면 토큰이 지워집니다.'
              : '토큰은 이 기기에만 저장됩니다.'}
          </p>
          <div className="flex gap-1.5">
            <TextInput
              label="API 토큰"
              type={show ? 'text' : 'password'}
              value={draft}
              onChange={setDraft}
              placeholder="pst-..."
              className="font-mono"
            />
            <IconButton label={show ? '토큰 숨기기' : '토큰 보기'} onClick={() => setShow(!show)} className="h-11 w-11">
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </IconButton>
            <Button variant="primary" disabled={checking || !draft.trim()} onClick={verify}>
              {checking ? '확인 중' : '확인'}
            </Button>
          </div>
          {s.secretErrors.token && <p className="pt-2 text-xs text-danger">{s.secretErrors.token}</p>}
          <p className="py-2 text-xs" role="status">
            {s.subscriptionError ? (
              <span className="text-danger">{s.subscriptionError}</span>
            ) : s.subscription ? (
              <span className="text-dim">
                {TIER_LABEL[s.subscription.tier]}
                {s.subscription.expired ? ' (만료됨)' : ''} · Anlas {anlas?.toLocaleString()}
              </span>
            ) : (
              <span className="text-dim">{s.token ? '토큰 미확인' : '토큰이 설정되지 않았습니다'}</span>
            )}
          </p>
          <V5Gauge />
        </Group>

        <Group title="대량 생성">
          <p className="pb-1 text-xs text-dim">
            여러 장을 뽑아도 서버에는 항상 1장씩 순서대로 요청합니다. 한 장이 끝날 때마다 아래 범위에서
            무작위로 고른 시간만큼 쉬었다가 다음 장을 요청합니다.
          </p>
          <SliderRow
            label="장 사이 간격 — 최소"
            value={s.delayMin}
            min={DELAY_MIN}
            max={DELAY_MAX}
            step={0.1}
            format={(v) => `${v.toFixed(1)}초`}
            onChange={(v) => s.setDelay(v, Math.max(v, s.delayMax))}
          />
          <SliderRow
            label="장 사이 간격 — 최대"
            value={s.delayMax}
            min={DELAY_MIN}
            max={DELAY_MAX}
            step={0.1}
            format={(v) => `${v.toFixed(1)}초`}
            onChange={(v) => s.setDelay(Math.min(v, s.delayMin), v)}
          />
          <Row
            label="생성 중 미리보기 (스트리밍)"
            hint="그리는 과정을 단계별로 보여 줍니다. 중간 그림은 저장되지 않습니다. 생성 도중 멈춰도 이미 시작된 장은 비용·할당량이 청구될 수 있습니다"
          >
            <Toggle label="생성 중 미리보기" checked={s.streaming} onChange={(streaming) => s.patch({ streaming })} />
          </Row>
          <SpeedReport />
          <Row
            label="생성 중 화면 켜 두기"
            hint={
              s.background
                ? '생성·R2 올리기·내보내기·백업 동안 이 앱 화면이 저절로 꺼지지 않게 합니다'
                : '생성·R2 올리기·내보내기·백업 동안 이 앱 화면이 저절로 꺼지지 않게 합니다. 백그라운드 생성이 꺼져 있어 화면이 꺼지면 생성이 멈출 수 있습니다'
            }
          >
            <Toggle label="생성 중 화면 켜 두기" checked={s.keepAwake} onChange={(keepAwake) => s.patch({ keepAwake })} />
          </Row>
          {/*
            Android 가 끝까지 이어 가 주지는 않는다 — 15부터의 시간 한도와 시스템의 종료를 숨기지 않는다 (GenerationJob.java).
            "이어서 할 수 있다"까지만: 앱이 살아 있으면 열 때 그 자리에서 잇지만, 그사이 닫혔으면 다음에 열 때 이어서 할지 묻는다
          */}
          <Row
            label="백그라운드에서 계속 생성"
            hint="다른 앱을 쓰거나 화면을 꺼도 알림을 띄우고 이어서 생성합니다. 다만 Android가 멈출 수 있습니다(Android 15부터는 앱을 열지 않고 6시간쯤 지나면 멈춤). 멈췄으면 앱을 열 때 남은 장을 이어서 할 수 있습니다"
          >
            <Toggle
              label="백그라운드에서 계속 생성"
              checked={s.background}
              onChange={(background) => {
                s.patch({ background })
                // 켤 때 한 번 알림 권한을 묻는다 (진행 알림·"중지" 단추가 보이게). 꺼져 있으면 아래 줄에서 켠다
                if (background) askNotifications(false)
              }}
            />
          </Row>
          <NotifyRow />
          <Row label="완료 시 진동" hint="여러 장 생성이 끝나면 진동으로 알립니다">
            <Toggle label="완료 시 진동" checked={s.vibrate} onChange={(vibrate) => s.patch({ vibrate })} />
          </Row>
        </Group>

        <Group title="프롬프트 입력">
          <Row label="태그 자동완성" hint="입력 중인 태그를 정확도 순으로 제안합니다. 한국어로도 찾을 수 있습니다">
            <Select
              label="태그 자동완성"
              className="w-40"
              value={s.tagSource}
              options={[
                { value: 'both', label: '단부루 + e621' },
                { value: 'danbooru', label: '단부루만' },
                { value: 'e621', label: 'e621만' },
                { value: 'off', label: '끄기' }
              ]}
              onChange={(tagSource) => s.patch({ tagSource })}
            />
          </Row>
          <TagUsageRow />
          <ResolutionListRow />
          <p className="pb-2 text-xs text-dim">
            가중치 색상: <span className="rounded px-1" style={{ background: 'color-mix(in srgb, var(--mark-up) 40%, transparent)' }}>강조 1.2::…::, {'{…}'}</span>{' '}
            <span className="rounded px-1" style={{ background: 'color-mix(in srgb, var(--mark-down) 40%, transparent)' }}>약화 0.7::…::, […]</span>{' '}
            <span className="rounded px-1" style={{ background: 'color-mix(in srgb, var(--mark-negative) 40%, transparent)' }}>음수 -1::…::</span>{' '}
            <span className="rounded px-1" style={{ background: 'color-mix(in srgb, var(--mark-fragment) 30%, transparent)' }}>{'<조각>'}</span>
          </p>
        </Group>

        <Group title="저장">
          <Row label="갤러리에 자동 저장" hint="생성될 때마다 Pictures/NAIP 폴더에 저장">
            <Toggle label="갤러리에 자동 저장" checked={s.autoSave} onChange={(autoSave) => s.patch({ autoSave })} />
          </Row>
          <Row label="갤러리에 저장하는 형식" hint={`${saveFormatHint(cleanSaveFormat(s.saveFormat), s.stripMeta)} 자동 저장·바로 저장이 이 형식으로 저장하고, 저장 시트에서 고른 값도 여기 남습니다`}>
            <Select
              label="갤러리에 저장하는 형식"
              className="w-36"
              value={cleanSaveFormat(s.saveFormat)}
              options={SAVE_FORMATS}
              onChange={(saveFormat) => s.patch({ saveFormat })}
            />
          </Row>
          {cleanSaveFormat(s.saveFormat) === 'webp' && (
            <Row label="WebP 품질" hint="낮출수록 작아지고 그림이 조금씩 뭉개집니다. 90이면 화면에서는 거의 구별되지 않고, 크게 확대하면 가장자리가 조금 흐려집니다">
              <Select
                label="WebP 품질"
                className="w-36"
                value={cleanWebpQuality(s.webpQuality)}
                options={WEBP_QUALITIES.map((q) => ({ value: q, label: `품질 ${Math.round(q * 100)}` }))}
                onChange={(webpQuality) => s.patch({ webpQuality })}
              />
            </Row>
          )}
          <Row
            label="갤러리에 저장할 때 메타데이터 지우기"
            hint="자동 저장·바로 저장에서 프롬프트·시드 등 생성 정보를 지우고 저장합니다. 저장 시트에서 고른 값도 여기 남습니다 (앱 안의 기록은 그대로)"
          >
            <Toggle
              label="갤러리에 저장할 때 메타데이터 지우기"
              checked={s.stripMeta}
              onChange={(stripMeta) => s.patch({ stripMeta })}
            />
          </Row>
          <Row label="씬별 폴더로 나눠 저장" hint="씬으로 만든 이미지는 Pictures/NAIP/씬 이름 에 저장">
            <Toggle label="씬별 폴더로 나눠 저장" checked={s.sceneFolders} onChange={(sceneFolders) => s.patch({ sceneFolders })} />
          </Row>
          <Row
            label="복사·공유할 때 메타데이터 지우기"
            hint="클립보드 복사와 공유로 내보내는 그림에서 프롬프트·시드 등 생성 정보를 지웁니다 (앱 안의 기록은 그대로)"
          >
            <Toggle
              label="복사·공유할 때 메타데이터 지우기"
              checked={s.shareStripMeta}
              onChange={(shareStripMeta) => s.patch({ shareStripMeta })}
            />
          </Row>
          <Row label="히스토리 보관 한도" hint="넘으면 즐겨찾기와 프로젝트 그림(탈락 제외)을 뺀 오래된 이미지부터 앱에서 지웁니다. 낮추면 몇 장이 지워지는지 먼저 묻습니다">
            <Select
              label="히스토리 보관 한도"
              className="w-36"
              value={s.historyLimit}
              options={LIMITS}
              onChange={(historyLimit) => void changeHistoryLimit(historyLimit)}
            />
          </Row>
        </Group>

        <Group title="저장 공간">
          <StorageGroup />
        </Group>

        <Group title="AI 연결(MCP)"><div ref={mountMcp} /></Group>
        <Group title="외부 저장소 (R2)">
          <R2Settings />
        </Group>

        <UpdateGroup />

        <Group title="데이터">
          {/* 예전 JSON 백업 줄 대신 백업·복원 화면 (예전 JSON 백업·NAIS3 .nais 도 거기서 연다) */}
          <Row
            label="백업·복원"
            hint={
              <>
                <span className="block text-fg/80" data-testid="last-backup-row">
                  {lastBackupLines(lastBackup, undefined, history.total).map((line) => (
                    <span key={line} className="block">
                      {line}
                    </span>
                  ))}
                </span>
                설정·라이브러리·프로젝트·히스토리를 백업 파일로 만들고 복원합니다. NAIS3(.nais)·예전 JSON 백업도 엽니다. 토큰은 넣지 않습니다
              </>
            }
          >
            <Button onClick={() => setBackupOpen('light')}>열기</Button>
          </Row>
          <Row
            label="히스토리 비우기"
            hint={`앱 안에 보관 중인 이미지 ${history.total}장 (갤러리에 저장한 파일은 남습니다. 프로젝트에 든 그림은 남길 수 있습니다)`}
          >
            <Button
              variant="danger"
              disabled={!history.total}
              // 프로젝트에 든 그림이 있으면 무엇이 함께 사라지는지 알리고, 남기고 지우기를 기본으로 묻는다.
              // 모두 지우기로 정하면 그 뒤에 진행 중인 R2 올리기·내보내기를 묻고 멈춘다
              onClick={() => void del.askClear(() => confirmStopWork(null))}
            >
              모두 삭제
            </Button>
          </Row>
        </Group>

        <p className="px-1 pb-4 text-[11px] leading-relaxed text-dim">
          NAIP {__APP_VERSION__}
          {CURRENT_BUILD ? ` (빌드 ${CURRENT_BUILD})` : ''} · NAIS3(sunanakgo) 기반 · GPL-3.0. NovelAI와 무관한 비공식 개인용
          클라이언트입니다.
        </p>
        <LicenseNotice />
      </div>
      {del.dialog}
      {backupOpen && (
        <Suspense fallback={null}>
          <BackupSheet initialMode={backupOpen} onClose={() => setBackupOpen(false)} />
        </Suspense>
      )}
    </div>
  )
}
