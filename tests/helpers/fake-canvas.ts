/**
 * 캔버스·<img>·createImageBitmap 흉내 — Node에서 lib/image를 돌려 보려고. 그림은 실제로 풀지 않고,
 * 등록해 둔 크기만 알려 주며 무엇을 그리고 어떻게 인코딩했는지 log에 적는다.
 */

type Size = { width: number; height: number }

export interface FakeDom {
  log: string[]
  /** Blob이나 data URL의 (화면에 보이는) 크기를 정해 둔다 */
  size(src: Blob | string, width: number, height: number): void
  /** getImageData가 돌려줄 픽셀 (없으면 불투명 흰색) */
  pixels: ((w: number, h: number) => Uint8ClampedArray) | null
  /** createImageBitmap이 없는 오래된 웹뷰 흉내 */
  noBitmap(): void
  uninstall(): void
}

export function installFakeDom(): FakeDom {
  const g = globalThis as Record<string, unknown>
  const saved = {
    document: g.document,
    Image: g.Image,
    createImageBitmap: g.createImageBitmap,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL
  }
  const blobSizes = new WeakMap<Blob, Size>()
  const urlSizes = new Map<string, Size>()
  const urls = new Map<string, Blob>()
  let n = 0
  const dom: FakeDom = {
    log: [],
    pixels: null,
    noBitmap() {
      g.createImageBitmap = undefined
    },
    size(src, width, height) {
      if (typeof src === 'string') urlSizes.set(src, { width, height })
      else blobSizes.set(src, { width, height })
    },
    uninstall() {
      g.document = saved.document
      g.Image = saved.Image
      g.createImageBitmap = saved.createImageBitmap
      URL.createObjectURL = saved.createObjectURL
      URL.revokeObjectURL = saved.revokeObjectURL
    }
  }
  const sizeOf = (url: string): Size | undefined => {
    const blob = urls.get(url)
    return blob ? blobSizes.get(blob) : urlSizes.get(url)
  }

  URL.createObjectURL = (blob: Blob): string => {
    const url = `blob:fake/${++n}`
    urls.set(url, blob)
    return url
  }
  URL.revokeObjectURL = () => {}

  class FakeImage {
    naturalWidth = 0
    naturalHeight = 0
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(url: string) {
      const s = sizeOf(url)
      setTimeout(() => {
        if (!s) return this.onerror?.()
        this.naturalWidth = s.width
        this.naturalHeight = s.height
        dom.log.push(`img ${s.width}x${s.height}`)
        this.onload?.()
      })
    }
  }
  g.Image = FakeImage

  g.createImageBitmap = async (blob: Blob, opts?: { resizeWidth?: number; resizeHeight?: number; resizeQuality?: string }) => {
    const s = blobSizes.get(blob)
    if (!s) throw new Error('unknown picture')
    const width = opts?.resizeWidth ?? s.width
    const height = opts?.resizeHeight ?? s.height
    dom.log.push(`bitmap ${width}x${height}${opts?.resizeQuality ? ` ${opts.resizeQuality}` : ''}`)
    return { width, height, close: () => dom.log.push('bitmap close') }
  }

  g.document = {
    createElement: (tag: string) => {
      if (tag !== 'canvas') throw new Error(`no ${tag}`)
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ctx,
        toDataURL: (type = 'image/png', quality?: number) => {
          dom.log.push(`encode ${type}${quality !== undefined ? ` ${quality}` : ''} ${canvas.width}x${canvas.height}`)
          return `data:${type};base64,RU5DT0RFRA==`
        }
      }
      const ctx = {
        fillStyle: '#000000',
        globalCompositeOperation: 'source-over',
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'low',
        fillRect: (x: number, y: number, w: number, h: number) =>
          dom.log.push(`fill ${ctx.fillStyle} ${ctx.globalCompositeOperation} ${x},${y},${w},${h}`),
        drawImage: (_img: unknown, ...a: number[]) => dom.log.push(`draw ${a.join(',')}`),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          width: w,
          height: h,
          data: dom.pixels ? dom.pixels(w, h) : new Uint8ClampedArray(w * h * 4).fill(255)
        }),
        putImageData: () => dom.log.push('put')
      }
      return canvas
    }
  }
  return dom
}
