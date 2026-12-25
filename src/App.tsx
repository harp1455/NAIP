import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownToLine, Clapperboard, Coins, History, Image as ImageIcon, PenLine, Settings, X } from 'lucide-react'
import { App as CapApp } from '@capacitor/app'
import { handleBack } from './lib/back'
import { noteFirstUse } from './lib/lastBackup'
import { isNative, onStopRequested } from './lib/native'
import { watchTyping } from './lib/typing'
import { useWorkBusy, watchWorkAwake } from './lib/workAwake'
import { cx } from './lib/util'
import { estimateCurrent, useGeneration } from './stores/generation'
import { useHistory } from './stores/history'
import { usePrompt } from './stores/prompt'
import { useRefs } from './stores/refs'
import { anlasOf, useSettings } from './stores/settings'
import { useSource } from './stores/source'
import { useDirector } from './stores/director'
import { useImporter } from './stores/importer'
import { useSaver } from './stores/saver'
import { releaseKind, useUpdate } from './stores/update'
import { SaveSheet } from './components/SaveSheet'
import { ImportSheet } from './components/ImportSheet'
import { CastDrawer } from './components/CastDrawer'
import { ResultPull } from './components/ResultPull'
import { useMarkSeenWhile, useUnseenCount } from './stores/resultSeen'
import { CharacterSheet } from './components/CharacterSheet'
import { DirectorSheet } from './components/DirectorSheet'
import { FragmentSheet } from './components/FragmentSheet'
import { ScenePane } from './components/ScenePane'
import { GenerateBar } from './components/GenerateBar'
import { HistoryPane, PreviewPane, usePickHeld } from './components/Panes'
import { ParamsSheet } from './components/ParamsSheet'
import { PresetSheet } from './components/PresetSheet'
import { PromptPanel, type SheetName } from './components/PromptPanel'
import { CharRefSheet, VibeSheet } from './components/RefSheets'
import { SourceSheet } from './components/SourceSheet'
import { V5Gauge } from './components/V5Gauge'
import { Toast } from './components/Toast'
import { TokenLimitDialog } from './components/SendPreviewSheet'
import { PaidAskDialog } from './components/PaidAskDialog'
import { FolderKanban } from 'lucide-react' // ── Phase 5
import { StorageScreens } from './components/StorageScreens'
import { useStorageBoot } from './stores/storage'
import { resumeOpenUploads } from './remote/uploader'
import { lazyView, preloadWhenIdle } from './lib/lazyView'

// 첫 화면에 쓰지 않는 화면은 따로 읽는다 — 앱을 연 뒤 한가할 때 미리 읽어 둔다 (lib/lazyView)
const ImageViewer = lazyView(() => import('./components/ImageViewer').then((m) => m.ImageViewer))
const SettingsPane = lazyView(() => import('./components/SettingsPane').then((m) => m.SettingsPane))
const ProjectPane = lazyView(() => import('./components/project/ProjectPane').then((m) => m.ProjectPane)) // ── Phase 5

type Tab = 'prompt' | 'scenes' | 'result' | 'history' | 'project' | 'settings' // ── Phase 5: project

const TABS: { id: Tab; label: string; icon: typeof PenLine }[] = [
  { id: 'prompt', label: '프롬프트', icon: PenLine },
  { id: 'scenes', label: '씬', icon: Clapperboard },
  { id: 'result', label: '결과', icon: ImageIcon },
  { id: 'history', label: '히스토리', icon: History },
  { id: 'project', label: '프로젝트', icon: FolderKanban }, // ── Phase 5
  { id: 'settings', label: '설정', icon: Settings }
]

function useWide(): boolean {
  const query = '(min-width: 900px)'
  const [wide, setWide] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = (): void => setWide(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return wide
}

/** 보유 Anlas와 이번 배치의 예상 사용량 */
function AnlasChip(): ReactNode {
  const { subscription, token, secretsLoaded, refreshSubscription } = useSettings()
  // 예상치에 영향을 주는 상태를 구독해 다시 계산한다
  usePrompt()
  useRefs()
  useSource()
  const anlas = anlasOf(subscription)
  const est = estimateCurrent()
  // 토큰이 없으면 구독을 몰라 유료로 셈한다 — 빨간 예상치 대신 "토큰 없음"만, 누르면 설정 탭
  if (!token)
    return (
      <button
        type="button"
        title="토큰 넣기 — 설정 탭"
        onClick={() => window.dispatchEvent(new CustomEvent('naip:tab', { detail: 'settings' }))}
        className="flex h-9 items-center gap-2 rounded-full border border-line bg-field px-3 text-xs text-dim"
      >
        <Coins size={14} />
        {secretsLoaded ? '토큰 없음' : '…'}
      </button>
    )
  return (
    <button
      type="button"
      title="보유 Anlas / 예상 사용 Anlas — 눌러서 새로고침"
      onClick={() => void refreshSubscription()}
      className="flex h-9 items-center gap-2 rounded-full border border-line bg-field px-3 font-mono text-xs tabular-nums"
    >
      <Coins size={14} className="text-accent" />
      <span>{anlas === null ? '…' : anlas.toLocaleString()}</span>
      <span
        className={cx(
          'rounded px-1.5 py-0.5',
          est.total > 0 ? 'bg-danger/20 text-danger' : 'bg-raised text-dim'
        )}
      >
        {est.total > 0 ? `-${est.total}` : est.usesOpusUsage ? 'V5 게이지' : '무료'}
      </span>
    </button>
  )
}

/** 새 빌드가 있으면 화면 위에 띄우는 한 줄 — 버튼 하나로 내려받아 설치 화면까지 간다 */
function UpdateBanner(): ReactNode {
  const u = useUpdate()
  // 생성·R2 올리기·내보내기 중에는 설치하지 않는다 (설치하면 앱이 다시 시작돼 그 일이 끊긴다)
  const work = useWorkBusy()
  if (!u.info || releaseKind(u.info) !== 'newer' || u.dismissed) return null
  const downloading = u.status === 'downloading'
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line bg-accent/15 py-1.5 pl-3 pr-1 text-xs">
      <span className="min-w-0 flex-1 truncate">
        {u.status === 'error'
          ? (u.error ?? '업데이트 실패')
          : u.status === 'ready'
            ? `받아 두었습니다 · ${u.info.title}`
            : `새 버전이 있습니다 · ${u.info.title}`}
      </span>
      <button
        type="button"
        disabled={downloading || !!work}
        onClick={() => void u.install()}
        className="flex h-9 shrink-0 items-center gap-1 rounded-lg bg-accent px-3 font-semibold text-accent-fg"
      >
        <ArrowDownToLine size={14} />
        {downloading
          ? `${u.progress === null ? '…' : `${Math.round(u.progress * 100)}%`}`
          : work
            ? `${work} 후 가능`
            : u.status === 'error'
              ? '다시 시도'
              : u.status === 'ready'
                ? '설치'
                : '업데이트'}
      </button>
      <button type="button" aria-label="업데이트 알림 닫기" disabled={downloading} onClick={u.dismiss} className="flex h-9 w-9 shrink-0 items-center justify-center text-dim">
        <X size={16} />
      </button>
    </div>
  )
}

export default function App(): ReactNode {
  const wide = useWide()
  const [tab, setTab] = useState<Tab>('prompt')
  const tabRef = useRef(tab)
  tabRef.current = tab
  const [sheet, setSheet] = useState<SheetName | null>(null)
  const viewing = useHistory((s) => s.viewing)
  const running = useGeneration((s) => s.running)
  const directorOpen = useDirector((s) => s.open)
  const importing = useImporter((s) => s.data !== null)
  const saving = useSaver((s) => s.items !== null)
  const shown: Tab = wide && tab === 'prompt' ? 'result' : tab
  // 결과가 보이는 동안(결과 탭, 넓은 화면의 옆 결과) 나온 그림은 본 것으로 — 아래 결과 탭의 숫자는 그 뒤의 것만 센다.
  // 고른 지난 그림을 보고 있는 동안은 아니다 (새 그림은 화면에 없다)
  const held = usePickHeld()
  useMarkSeenWhile(shown === 'result' && !held)
  const unseen = useUnseenCount()

  useEffect(() => {
    // 저장소 열기 → (처음 한 번) 예전 히스토리 옮기기 → 히스토리 불러오기 → 끝나지 않은 생성 묻기
    void useStorageBoot
      .getState()
      .boot()
      // 앱이 꺼져 멈춘 R2 올리기 — 멈춘 상태로 불러온다 (이어 올리기는 내보내기 화면에서)
      .then(() => resumeOpenUploads())
      .catch(() => {})
    // 토큰을 암호화 저장소에서 읽은 뒤에 계정 정보와 새 빌드를 확인한다 (비공개 저장소면 GitHub 토큰이 필요)
    void useSettings
      .getState()
      .loadSecrets()
      .catch(() => useSettings.setState({ secretsLoaded: true }))
      .finally(() => {
        void useSettings.getState().refreshSubscription()
        void useUpdate.getState().check(true)
      })
    // 진행 알림의 "중지" — 대기열을 비우고 지금 배치를 멈춘다 (받는 중인 장은 받은 뒤)
    return onStopRequested(() => useGeneration.getState().requestStop())
  }, [])

  // 생성을 시작하면 씬 화면에서만 결과 탭으로 넘어간다. 프롬프트 화면에서는 그대로 머물고, 위의 결과 줄에서
  // 진행을 보고 끌어내려 결과를 본다 (ResultPull) — 프롬프트를 바로 고쳐 다시 생성할 수 있게
  useEffect(() => {
    if (running) setTab((t) => (t === 'scenes' ? 'result' : t))
  }, [running])

  // 다른 화면에서 탭 전환을 요청할 때 (예: 씬 카드의 "이미지 보기")
  useEffect(() => {
    const on = (e: Event): void => setTab((e as CustomEvent<Tab>).detail)
    window.addEventListener('naip:tab', on)
    return () => window.removeEventListener('naip:tab', on)
  }, [])

  useEffect(() => {
    if (!isNative) return
    // 열린 창 → 프롬프트 탭 → 앱을 뒤로 보냄 (닫지 않는다 — 올리기·내보내기와 메모리 상태가 이어지게)
    const sub = CapApp.addListener('backButton', () => {
      void handleBack(tabRef.current === 'prompt', () => setTab('prompt'), () => void CapApp.minimizeApp())
    })
    return () => void sub.then((h) => h.remove())
  }, [])

  // 글을 치는 동안(키보드가 열려 화면이 줄었을 때) 아래 탭·생성 줄을 숨긴다 (index.css body.typing)
  useEffect(() => watchTyping(), [])
  // R2 올리기·내보내기 동안 화면 켜 두기 (lib/workAwake.ts)
  useEffect(() => watchWorkAwake(), [])
  // 백업 알림 카드는 처음 연 날부터 14일 뒤에야 띄운다 (lib/lastBackup.ts)
  useEffect(() => noteFirstUse(), [])
  useEffect(() => preloadWhenIdle([ImageViewer, SettingsPane, ProjectPane]), [])

  // .typing-hide: 글을 치는 동안 숨긴다. contents 라 감싸도 배치는 그대로다
  const bar = (
    <div className="typing-hide contents">
      <GenerateBar openParams={() => setSheet('params')} />
    </div>
  )

  return (
    <div className="safe-top flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
        <h1 className="text-base font-bold tracking-tight">NAIP</h1>
        <AnlasChip />
        {wide && (
          <nav className="ml-auto flex gap-1" aria-label="화면">
            {TABS.filter((t) => t.id !== 'prompt').map((t) => (
              <button
                key={t.id}
                type="button"
                aria-current={shown === t.id ? 'page' : undefined}
                onClick={() => setTab(t.id)}
                className={cx(
                  'flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px]',
                  shown === t.id ? 'bg-raised text-fg' : 'text-dim hover:text-fg'
                )}
              >
                <t.icon size={15} />
                {t.label}
              </button>
            ))}
          </nav>
        )}
      </header>
      <V5Gauge compact />
      <UpdateBanner />

      <div className="flex min-h-0 flex-1">
        {(wide || shown === 'prompt') && (
          <aside
            className={cx(
              'flex min-h-0 min-w-0 flex-col bg-panel',
              wide ? 'w-[400px] shrink-0 border-r border-line' : 'flex-1'
            )}
          >
            {/* 좁은 화면: 위에서 끌어내리는 결과 — 생성해도 이 화면에 머물고, 결과는 끌어내려 본다 */}
            <ResultPull enabled={!wide}>
              <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
                <PromptPanel open={setSheet} />
              </div>
              {/* 끌어올리는 캐릭터 패널 — 프롬프트 칸과 화면을 위아래로 나눠 쓴다 */}
              <CastDrawer openAdvanced={() => setSheet('characters')} />
            </ResultPull>
            {bar}
          </aside>
        )}
        {shown !== 'prompt' && (
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {shown === 'scenes' && (
              <ScenePane
                bar={(ids, count, cost) => (
                  <div className="typing-hide contents">
                    <GenerateBar openParams={() => setSheet('params')} scene={{ ids, count, cost }} />
                  </div>
                )}
              />
            )}
            {shown === 'result' && <PreviewPane />}
            {shown === 'history' && <HistoryPane />}
            {shown === 'settings' && <SettingsPane />}
            {shown === 'project' && <ProjectPane />} {/* ── Phase 5 */}
            {!wide && shown === 'result' && bar}
          </main>
        )}
      </div>

      {!wide && (
        <nav className="typing-hide safe-bottom shrink-0 border-t border-line bg-panel" aria-label="화면">
          <div className="flex">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-current={shown === t.id ? 'page' : undefined}
                onClick={() => setTab(t.id)}
                className={cx(
                  'flex h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px]',
                  shown === t.id ? 'text-accent' : 'text-dim'
                )}
              >
                <span className="relative">
                  <t.icon size={20} />
                  {t.id === 'result' && unseen > 0 && shown !== 'result' && (
                    <span
                      aria-label={`안 본 그림 ${unseen}장`}
                      className="absolute -right-2.5 -top-1.5 flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white"
                    >
                      {unseen > 99 ? '99+' : unseen}
                    </span>
                  )}
                </span>
                {t.label}
              </button>
            ))}
          </div>
        </nav>
      )}

      {sheet === 'characters' && <CharacterSheet onClose={() => setSheet(null)} />}
      {sheet === 'castOptions' && <CharacterSheet initialTab="advanced" onClose={() => setSheet(null)} />}
      {sheet === 'source' && <SourceSheet onClose={() => setSheet(null)} />}
      {sheet === 'vibes' && <VibeSheet onClose={() => setSheet(null)} />}
      {sheet === 'refs' && <CharRefSheet onClose={() => setSheet(null)} />}
      {sheet === 'params' && <ParamsSheet onClose={() => setSheet(null)} />}
      {sheet === 'presets' && <PresetSheet onClose={() => setSheet(null)} />}
      {sheet === 'fragments' && <FragmentSheet onClose={() => setSheet(null)} />}
      {directorOpen && <DirectorSheet />}
      {importing && <ImportSheet />}
      {viewing !== null && (
        <ImageViewer
          onUseSource={() => {
            setTab('prompt')
            setSheet('source')
          }}
        />
      )}
      {saving && <SaveSheet />}
      <StorageScreens />
      <Toast />
      <TokenLimitDialog />
      <PaidAskDialog />
    </div>
  )
}
