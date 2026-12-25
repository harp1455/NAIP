/**
 * 조각 단위로 먹일 수 있는 CRC-32 와 SHA-256.
 * WebCrypto 의 digest 는 한 번에 전체 버퍼를 받아야 해서, 원본 그림을 한 장씩 흘려보내며
 * 체크섬을 내려면 이쪽이 필요하다 (외부 라이브러리 없이 수십 줄).
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export class Crc32 {
  private c = 0xffffffff
  update(data: Uint8Array): this {
    let c = this.c
    for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
    this.c = c
    return this
  }
  digest(): number {
    return (this.c ^ 0xffffffff) >>> 0
  }
}

export function crc32(data: Uint8Array): number {
  return new Crc32().update(data).digest()
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export class Sha256 {
  private h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ])
  private block = new Uint8Array(64)
  private used = 0
  private bytes = 0
  private w = new Uint32Array(64)

  update(data: Uint8Array): this {
    let i = 0
    this.bytes += data.length
    if (this.used > 0) {
      const take = Math.min(64 - this.used, data.length)
      this.block.set(data.subarray(0, take), this.used)
      this.used += take
      i = take
      if (this.used < 64) return this
      this.compress(this.block, 0)
      this.used = 0
    }
    for (; i + 64 <= data.length; i += 64) this.compress(data, i)
    if (i < data.length) {
      this.block.set(data.subarray(i), 0)
      this.used = data.length - i
    }
    return this
  }

  digestHex(): string {
    const bits = this.bytes * 8
    const pad = new Uint8Array(this.used < 56 ? 64 - this.used : 128 - this.used)
    pad[0] = 0x80
    const view = new DataView(pad.buffer)
    view.setUint32(pad.length - 8, Math.floor(bits / 0x100000000))
    view.setUint32(pad.length - 4, bits >>> 0)
    this.update(pad)
    let out = ''
    for (const v of this.h) out += v.toString(16).padStart(8, '0')
    return out
  }

  private compress(d: Uint8Array, at: number): void {
    const w = this.w
    for (let t = 0; t < 16; t++) {
      const j = at + t * 4
      w[t] = (d[j] << 24) | (d[j + 1] << 16) | (d[j + 2] << 8) | d[j + 3]
    }
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15]
      const b = w[t - 2]
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0
    }
    let [a, b, c, e, f, g, h, dd] = [this.h[0], this.h[1], this.h[2], this.h[4], this.h[5], this.h[6], this.h[7], this.h[3]]
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[t] + w[t]) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) | 0
      h = g
      g = f
      f = e
      e = (dd + t1) | 0
      dd = c
      c = b
      b = a
      a = (t1 + t2) | 0
    }
    this.h[0] += a
    this.h[1] += b
    this.h[2] += c
    this.h[3] += dd
    this.h[4] += e
    this.h[5] += f
    this.h[6] += g
    this.h[7] += h
  }
}

export function sha256Hex(data: Uint8Array): string {
  return new Sha256().update(data).digestHex()
}

/**
 * 한 덩어리의 SHA-256 (hex) — 웹뷰 내장(WebCrypto)이 있으면 그것으로 (JS 보다 대여섯 배 빠르다), 없거나 실패하면 JS.
 * 백업 쓰기·읽기에서 원본 그림 한 장처럼 이미 메모리에 통째로 있는 것에 쓴다
 */
export async function sha256HexFast(data: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle
  if (subtle) {
    try {
      const d = new Uint8Array(await subtle.digest('SHA-256', data as BufferSource))
      let out = ''
      for (const b of d) out += b.toString(16).padStart(2, '0')
      return out
    } catch {
      /* 아래 JS 로 */
    }
  }
  return sha256Hex(data)
}
