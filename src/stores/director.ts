import { create } from 'zustand'
import { augmentImage, upscaleImage, type DirectorMethod } from '../nai/client'
import { blobToBase64, loadImage, makeThumb } from '../lib/image'
import { uid } from '../lib/util'
import { useGeneration } from './generation'
import { useHistory } from './history'
import { useSettings } from './settings'
import { toast } from './toast'

export type DirectorTool = DirectorMethod | 'upscale'

export interface DirectorRequest {
  tool: DirectorTool
  /** 알림에 쓰는 도구 이름 */
  label: string
  /** 채색·표정의 추가 프롬프트 */
  prompt?: string
  emotion?: string
  defry?: number
}

/** 디렉터 툴·업스케일에 올려 둔 작업 이미지 (세션 한정)와 처리 중인 요청 */
interface DirectorState {
  open: boolean
  image: Blob | null
  /**
   * 요청을 보내 결과를 기다리는 중. 요청은 시트 밖(여기)에서 돌아 시트를 닫아도 끊지 않고 끝까지 받아
   * 히스토리에 넣는다 — 서버가 이미 처리해 Anlas를 가져갔을 수 있는 유료 요청을 말없이 버리지 않게
   */
  busy: boolean
  /** 시트에 보일 결과·오류 (시트가 닫힌 뒤 끝나면 대신 알림으로) */
  note: { error: boolean; text: string } | null
  show: (image?: Blob | null) => void
  setImage: (image: Blob | null) => void
  setNote: (note: DirectorState['note']) => void
  close: () => void
  run: (req: DirectorRequest) => Promise<void>
  /** 사용자가 누른 취소만 요청을 끊는다 (닫기는 끊지 않는다) */
  cancel: () => void
}

let controller: AbortController | null = null

export const useDirector = create<DirectorState>()((set, get) => ({
  open: false,
  image: null,
  busy: false,
  note: null,
  show: (image) => set((s) => ({ open: true, image: image === undefined ? s.image : image })),
  setImage: (image) => set({ image }),
  setNote: (note) => set({ note }),
  close: () => set({ open: false, note: null }),
  cancel: () => controller?.abort(),
  run: async (req) => {
    const image = get().image
    if (!image || get().busy) return
    const token = useSettings.getState().token
    if (!token) return set({ note: { error: true, text: 'API 토큰을 먼저 설정해 주세요' } })
    const ac = new AbortController()
    controller = ac
    set({ busy: true, note: null })
    const tell = (error: boolean, text: string): void => {
      if (get().open) set({ note: { error, text } })
      else toast(text, error)
    }
    const prompt = req.tool === 'emotion' ? `${req.emotion ?? 'happy'};;${req.prompt ?? ''}` : (req.prompt ?? '')
    try {
      let result: Blob
      if (req.tool === 'upscale') {
        result = await upscaleImage(token, image, ac.signal)
      } else {
        // 요청 크기는 보낼 그림에서 직접 읽는다 (시트의 크기 표시는 그림을 바꾼 뒤 늦게 읽힌다)
        const src = await loadImage(image)
        const withPrompt = req.tool === 'colorize' || req.tool === 'emotion'
        result = await augmentImage(
          token,
          {
            method: req.tool,
            imageBase64: await blobToBase64(image),
            width: src.naturalWidth,
            height: src.naturalHeight,
            ...(withPrompt ? { prompt, defry: req.defry ?? 0 } : {})
          },
          ac.signal
        )
      }
      const out = await loadImage(result)
      const id = uid()
      await useHistory.getState().add(
        {
          id,
          ts: Date.now(),
          thumb: await makeThumb(result),
          width: out.naturalWidth,
          height: out.naturalHeight,
          seed: 0,
          model: req.tool === 'upscale' ? 'upscale' : `director:${req.tool}`,
          kind: req.tool === 'upscale' ? 'upscale' : 'director',
          prompt: req.tool === 'emotion' || req.tool === 'colorize' ? prompt : '',
          negative: '',
          mime: 'image/png'
        },
        result
      )
      useGeneration.getState().setLatest(id)
      // 같은 그림을 올려 둔 채면 결과를 작업 이미지로 올려 이어서 다른 도구를 쓰게 한다 (그사이 다른 그림을 올렸으면 그대로)
      if (get().image === image) set({ image: result })
      tell(false, `${req.label} 완료 — 히스토리에 저장했습니다`)
      void useSettings.getState().refreshSubscription()
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) tell(true, `${req.label}: ${(e as Error).message}`)
    } finally {
      if (controller === ac) controller = null
      set({ busy: false })
    }
  }
}))
