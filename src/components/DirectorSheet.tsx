import { useEffect, useState, type ReactNode } from 'react'
import { ImagePlus } from 'lucide-react'
import { directorCost, UPSCALE_ANLAS_COST } from '../nai/anlas'
import { loadImage, pickImageFiles, toPngBase64 } from '../lib/image'
import { cx } from '../lib/util'
import { useDirector, type DirectorTool as Tool } from '../stores/director'
import { useGeneration } from '../stores/generation'
import { useSettings } from '../stores/settings'
import { Button, Select, Sheet, SliderRow, TextInput } from './ui'

const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: 'upscale', label: '업스케일', hint: '해상도를 2배로 키웁니다 (V5 Curated 업스케일러)' },
  { id: 'bg-removal', label: '배경 제거', hint: '인물만 남기고 배경을 투명하게 만듭니다' },
  { id: 'lineart', label: '선화', hint: '이미지를 선화로 바꿉니다' },
  { id: 'sketch', label: '스케치', hint: '이미지를 스케치로 바꿉니다' },
  { id: 'colorize', label: '채색', hint: '선화·스케치에 색을 입힙니다' },
  { id: 'emotion', label: '표정', hint: '캐릭터의 표정을 바꿉니다' },
  { id: 'declutter', label: '정리', hint: '글자·말풍선·효과선 등을 지웁니다' },
  { id: 'declutter-keep-bubbles', label: '정리(말풍선 유지)', hint: '말풍선은 남기고 정리합니다' }
]

const EMOTIONS = [
  ['neutral', '무표정'], ['happy', '행복'], ['sad', '슬픔'], ['angry', '화남'], ['scared', '겁먹음'],
  ['surprised', '놀람'], ['shy', '수줍음'], ['disgusted', '혐오'], ['smug', '우쭐'], ['bored', '지루함'],
  ['laughing', '웃음'], ['irritated', '짜증'], ['aroused', '흥분'], ['embarrassed', '당황'], ['worried', '걱정'],
  ['love', '사랑'], ['determined', '결의'], ['hurt', '아픔'], ['playful', '장난기']
].map(([value, label]) => ({ value, label: `${label} (${value})` }))

export function DirectorSheet(): ReactNode {
  // 요청은 스토어에서 돈다 — 시트를 닫아도(뒤로 가기·X·끌어내리기) 끊지 않고 받아 히스토리에 넣는다
  const { image, setImage, close, busy, note, setNote, run, cancel } = useDirector()
  const sub = useSettings((s) => s.subscription)
  const generating = useGeneration((s) => s.running)
  const [tool, setTool] = useState<Tool>('upscale')
  const [url, setUrl] = useState<string | null>(null)
  // 크기는 어느 그림의 것인지와 함께 — 그림을 바꾼 직후 옛 크기·'무료'로 보이지 않게
  const [dims, setDims] = useState<{ of: Blob | null; w: number; h: number }>({ of: null, w: 0, h: 0 })
  const [prompt, setPrompt] = useState('')
  const [defry, setDefry] = useState(0)
  const [emotion, setEmotion] = useState('happy')

  useEffect(() => {
    if (!image) {
      setUrl(null)
      return
    }
    const u = URL.createObjectURL(image)
    setUrl(u)
    void loadImage(u).then((img) => setDims({ of: image, w: img.naturalWidth, h: img.naturalHeight }))
    return () => URL.revokeObjectURL(u)
  }, [image])

  const info = TOOLS.find((t) => t.id === tool)!
  // 업스케일은 크기와 관계없이 같은 값. 나머지는 이 그림의 크기를 읽은 뒤에 비용을 보이고 실행한다
  const sized = tool === 'upscale' ? !!image : !!image && dims.of === image
  const cost =
    tool === 'upscale' ? UPSCALE_ANLAS_COST : directorCost(tool, dims.w, dims.h, sub?.tier === 'opus')

  const pick = (): void => {
    void pickImageFiles().then(async ([file]) => {
      if (!file) return
      const { base64 } = await toPngBase64(file)
      setImage(await (await fetch(`data:image/png;base64,${base64}`)).blob())
      setNote(null)
    })
  }

  return (
    <Sheet
      title="디렉터 툴 · 업스케일"
      onClose={close}
      footer={
        <>
          <Button onClick={pick} disabled={busy}>
            <ImagePlus size={16} />
            {image ? '변경' : '이미지 선택'}
          </Button>
          {busy ? (
            <Button className="flex-1" onClick={cancel}>
              취소 · 처리 중…
            </Button>
          ) : (
            <Button
              variant="primary"
              className="flex-1"
              disabled={!sized || generating}
              onClick={() => void run({ tool, label: info.label, prompt, emotion, defry })}
            >
              {info.label} 실행 · {!sized && tool !== 'upscale' ? '…' : cost > 0 ? `${cost} Anlas` : '무료'}
            </Button>
          )}
        </>
      }
    >
      {url ? (
        <div className="mx-auto mb-2 flex max-h-[38vh] justify-center overflow-hidden rounded-lg bg-[repeating-conic-gradient(#222_0_25%,#2c2c2c_0_50%)] bg-[length:16px_16px]">
          <img src={url} alt="작업 이미지" className="max-h-[38vh] w-auto max-w-full object-contain" />
        </div>
      ) : (
        <p className="px-2 py-8 text-center text-sm text-dim">
          이미지를 고르거나, 히스토리의 이미지 화면에서 "도구"를 누르세요.
        </p>
      )}
      {url && dims.of === image && (
        <p className="mb-2 text-center font-mono text-xs text-dim">
          {dims.w}×{dims.h}
          {tool === 'upscale' && dims.w ? ` → ${dims.w * 2}×${dims.h * 2}` : ''}
        </p>
      )}
      {busy && (
        <p className="mb-2 text-xs text-dim">처리 중 — 창을 닫아도 끝까지 받아 히스토리에 저장합니다. 취소해도 Anlas는 나갈 수 있습니다.</p>
      )}
      {note && (
        <p role="status" className={cx('mb-2 rounded-md px-2.5 py-1.5 text-xs', note.error ? 'bg-danger/15 text-danger' : 'bg-raised text-fg')}>
          {note.text}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="도구">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tool === t.id}
            onClick={() => setTool(t.id)}
            className={cx(
              'h-10 rounded-full border px-3.5 text-[13px]',
              tool === t.id ? 'border-accent bg-accent/15 text-accent' : 'border-line text-dim'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-dim">{info.hint}</p>
      {tool === 'emotion' && (
        <label className="mt-3 flex flex-col gap-1 text-xs text-dim">
          표정
          <Select label="표정" value={emotion} options={EMOTIONS} onChange={setEmotion} />
        </label>
      )}
      {(tool === 'colorize' || tool === 'emotion') && (
        <div className="mt-3">
          <label className="flex flex-col gap-1 text-xs text-dim">
            추가 프롬프트 (선택)
            <TextInput label="추가 프롬프트" value={prompt} onChange={setPrompt} placeholder="예: red hair, blue eyes" />
          </label>
          <SliderRow
            label="Defry — 높을수록 원본에서 덜 벗어납니다"
            value={defry}
            min={0}
            max={5}
            step={1}
            onChange={setDefry}
          />
        </div>
      )}
      {generating && <p className="mt-3 text-xs text-danger">대량 생성이 진행 중일 때는 실행할 수 없습니다.</p>}
    </Sheet>
  )
}
