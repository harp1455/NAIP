import { describe, expect, it } from 'vitest'
import {
  BUILTIN_PROTOCOL_PRESETS,
  buildProtocol,
  DEFAULT_PROTOCOL,
  normalizeProtocol,
  normalizeProtocolPresets,
  protocolItems,
  selectItems,
  urlPattern,
  utf16Length,
  type ProtocolItem,
  type ProtocolSettings
} from '../src/project/protocol'
import type { UploadEntry } from '../src/project/remote-plan'

const BASE = 'https://img.example.com'

function entry(key: string, character: string, folder: string, code: string, situation: string): UploadEntry {
  return {
    key,
    imageId: 1,
    mime: 'image/webp',
    ext: 'webp',
    convert: null,
    strip: false,
    label: situation,
    projectId: 'p',
    ref: `pick:${code}`,
    info: { character, folder, code, situation }
  } as unknown as UploadEntry
}

const ENTRIES = [
  entry('cast/GM/01.webp', '도윤', 'GM', '01', '평상시'),
  entry('cast/GM/02.webp', '도윤', 'GM', '02', '미소'),
  entry('cast/SJ/01.webp', '서진', 'SJ', '01', '화남')
]

const items = (): ProtocolItem[] => protocolItems(ENTRIES, BASE)
const settings = (x: Partial<ProtocolSettings> = {}): ProtocolSettings => ({ ...DEFAULT_PROTOCOL, ...x })

describe('protocolItems', () => {
  it('정보가 있는 것만 공개 주소와 함께', () => {
    const list = protocolItems([...ENTRIES, { ...ENTRIES[0], key: 'x.webp', info: undefined }], BASE)
    expect(list).toHaveLength(3)
    expect(list[0]).toMatchObject({ character: '도윤', folder: 'GM', code: '01', url: 'https://img.example.com/cast/GM/01.webp' })
  })

  it('공개 주소가 없으면 url은 빈 글', () => {
    expect(protocolItems(ENTRIES, '')[0].url).toBe('')
  })
})

describe('urlPattern', () => {
  it('여러 캐릭터 → 폴더와 코드 자리', () => {
    expect(urlPattern(items(), BASE)).toEqual({ text: 'https://img.example.com/cast/{폴더}/{code}.webp', usesFolder: true })
  })

  it('캐릭터 하나 → 폴더는 글 그대로', () => {
    expect(urlPattern(items().slice(0, 2), BASE)).toEqual({ text: 'https://img.example.com/cast/GM/{code}.webp', usesFolder: false })
  })

  it('주소 모양이 제각각이면 null', () => {
    const odd = [...items(), { ...items()[0], key: 'other/GM/03_smile.webp', code: '03' }]
    expect(urlPattern(odd, BASE)).toBeNull()
  })

  it('폴더 없이 묶으면 코드가 겹칠 때 null', () => {
    const flat = protocolItems([entry('cast/01.webp', '도윤', '도윤', '01', 'a'), entry('cast/01.webp', '서진', '서진', '01', 'b')], BASE)
    expect(urlPattern(flat, BASE)).toBeNull()
  })

  it('공개 주소의 끝 / 는 하나로, 고정 글은 주소처럼 인코딩', () => {
    const ko = protocolItems([entry('캐스트/GM/01.webp', '도윤', 'GM', '01', 'a'), entry('캐스트/SJ/01.webp', '서진', 'SJ', '01', 'b')], `${BASE}/`)
    expect(urlPattern(ko, `${BASE}/`)?.text).toBe('https://img.example.com/%EC%BA%90%EC%8A%A4%ED%8A%B8/{폴더}/{code}.webp')
  })

  it('공개 주소가 없으면 null', () => {
    expect(urlPattern(items(), '')).toBeNull()
  })
})

describe('buildProtocol', () => {
  it('마크다운 기본 — 형식 줄, 지침, 캐릭터별 코드', () => {
    const r = buildProtocol(items(), settings(), BASE)
    expect(r.text).toBe(
      [
        '# 이미지',
        '-형식: ![](https://img.example.com/cast/{폴더}/{code}.webp)',
        '-상황에 맞는 코드를 골라 대사 끝에 한 장만 붙인다.',
        '',
        '# 이미지 코드',
        '## 도윤 (폴더 GM)',
        '01=평상시',
        '02=미소',
        '',
        '## 서진 (폴더 SJ)',
        '01=화남'
      ].join('\n')
    )
    expect(r.count).toBe(r.text.length)
    expect(r.items).toBe(3)
    expect(r.warnings).toEqual([])
  })

  it('짧게 — 빈 줄 없이 한 줄씩', () => {
    const r = buildProtocol(items(), settings({ compact: true }), BASE)
    expect(r.text).toBe(
      [
        '# 이미지',
        '-형식: ![](https://img.example.com/cast/{폴더}/{code}.webp)',
        '-상황에 맞는 코드를 골라 대사 끝에 한 장만 붙인다.',
        '# 이미지 코드',
        '도윤(GM):01=평상시,02=미소',
        '서진(SJ):01=화남'
      ].join('\n')
    )
  })

  it('나누지 않으면 폴더를 줄 앞에', () => {
    const r = buildProtocol(items(), settings({ grouped: false, instruction: '' }), BASE)
    expect(r.text.split('\n').slice(-3)).toEqual(['GM 01=평상시', 'GM 02=미소', 'SJ 01=화남'])
    expect(r.text).not.toContain('-상황에')
  })

  it('형식으로 묶이지 않으면 줄마다 주소 + 경고', () => {
    const odd = [...items(), { ...items()[0], key: 'other/03.webp', code: '03', url: `${BASE}/other/03.webp` }]
    const r = buildProtocol(odd, settings(), BASE)
    expect(r.pattern).toBeNull()
    expect(r.text).not.toContain('-형식')
    expect(r.text).toContain('01=평상시 ![](https://img.example.com/cast/GM/01.webp)')
    expect(r.warnings.join()).toContain('묶이지 않아')
  })

  it('URL 목록', () => {
    const r = buildProtocol(items(), settings({ format: 'url', grouped: false }), BASE)
    expect(r.text.split('\n')[0]).toBe('도윤 01 평상시: https://img.example.com/cast/GM/01.webp')
  })

  it('HTML은 alt의 따옴표를 바꾼다', () => {
    const r = buildProtocol([{ ...items()[0], situation: '"웃음"' }], settings({ format: 'html' }), BASE)
    expect(r.text).toBe('<img src="https://img.example.com/cast/GM/01.webp" alt="도윤 &quot;웃음&quot;">')
  })

  it('JSON — 형식 + 폴더별 코드', () => {
    const r = buildProtocol(items(), settings({ format: 'json', compact: true }), BASE)
    expect(JSON.parse(r.text)).toEqual({
      format: 'https://img.example.com/cast/{폴더}/{code}.webp',
      images: { GM: { '01': '평상시', '02': '미소' }, SJ: { '01': '화남' } }
    })
    expect(r.text).not.toContain('\n')
  })

  it('JSON — 묶이지 않으면 캐릭터별 주소 목록', () => {
    const odd = [items()[0], { ...items()[2], key: 'x/1.webp', url: `${BASE}/x/1.webp` }]
    const r = buildProtocol(odd, settings({ format: 'json' }), BASE)
    expect(JSON.parse(r.text)).toEqual({
      도윤: [{ code: '01', situation: '평상시', url: 'https://img.example.com/cast/GM/01.webp' }],
      서진: [{ code: '01', situation: '화남', url: 'https://img.example.com/x/1.webp' }]
    })
  })

  it('CSV는 쉼표·따옴표를 감싼다', () => {
    const r = buildProtocol([{ ...items()[0], situation: '웃음, "크게"' }], settings({ format: 'csv' }), BASE)
    expect(r.text).toBe('character,folder,code,situation,url\n도윤,GM,01,"웃음, ""크게""",https://img.example.com/cast/GM/01.webp')
  })

  it('사용자 정의 — 앞 글의 {pattern}, 캐릭터 머리, 줄 템플릿', () => {
    const r = buildProtocol(items(), settings({ format: 'custom', before: '형식 {pattern}', header: '[{character}/{folder}]', line: '{code}:{situation}' }), BASE)
    expect(r.text).toBe(
      ['형식 https://img.example.com/cast/{폴더}/{code}.webp', '', '[도윤/GM]', '01:평상시', '02:미소', '', '[서진/SJ]', '01:화남'].join('\n')
    )
  })

  it('글자 수는 UTF-16 — 이모지는 2', () => {
    expect(utf16Length('🄲')).toBe(2)
    expect(utf16Length('도윤')).toBe(2)
    const r = buildProtocol([{ ...items()[0], situation: '🅄와 웃음' }], settings({ format: 'custom', line: '{situation}', header: '' }), BASE)
    expect(r.text).toBe('🅄와 웃음')
    expect(r.count).toBe(6)
  })

  it('한도를 넘으면 넘은 글자 수', () => {
    const r = buildProtocol(items(), settings({ limit: 50 }), BASE)
    expect(r.over).toBe(r.count - 50)
    expect(buildProtocol(items(), settings({ limit: 0 }), BASE).over).toBe(0)
    expect(buildProtocol(items(), settings({ limit: 100000 }), BASE).over).toBe(0)
  })

  it('공개 주소가 없거나 그림이 없으면 경고', () => {
    expect(buildProtocol(protocolItems(ENTRIES, ''), settings(), '').warnings.join()).toContain('공개 주소')
    expect(buildProtocol([], settings(), BASE).warnings).toEqual(['넣을 그림이 없습니다'])
  })
})

describe('selectItems', () => {
  it('고른 캐릭터·뺀 그림·올린 것만', () => {
    const all = items()
    expect(selectItems(all, { characters: ['서진'], excluded: [], onlyUploaded: false }, null).map((x) => x.key)).toEqual(['cast/SJ/01.webp'])
    expect(selectItems(all, { characters: null, excluded: ['cast/GM/02.webp'], onlyUploaded: false }, null)).toHaveLength(2)
    expect(selectItems(all, { characters: null, excluded: [], onlyUploaded: true }, new Set(['cast/GM/01.webp']))).toHaveLength(1)
    // 원격과 비교하기 전(null)이면 거르지 않는다
    expect(selectItems(all, { characters: null, excluded: [], onlyUploaded: true }, null)).toHaveLength(3)
  })
})

describe('normalize', () => {
  it('모양이 틀린 칸은 기본값', () => {
    expect(normalizeProtocol(null)).toBeUndefined()
    const n = normalizeProtocol({ format: 'pdf', grouped: 'yes', limit: -3, characters: ['a', 3], line: '', title: '# 그림' })!
    expect(n.format).toBe('md')
    expect(n.grouped).toBe(true)
    expect(n.limit).toBe(0)
    expect(n.characters).toEqual(['a'])
    expect(n.line).toBe(DEFAULT_PROTOCOL.line)
    expect(n.title).toBe('# 그림')
    expect(normalizeProtocol({})!.characters).toBeNull()
  })

  it('프리셋 목록은 고른 캐릭터·뺀 그림을 담지 않는다', () => {
    const list = normalizeProtocolPresets([{ id: 'a', name: '내 것', settings: { format: 'url', characters: ['x'], excluded: ['k'] } }, { id: 3 }, 'x'])
    expect(list).toHaveLength(1)
    expect(list[0].settings.format).toBe('url')
    expect('characters' in list[0].settings).toBe(false)
    expect('excluded' in list[0].settings).toBe(false)
  })

  it('기본 프리셋 이름', () => {
    expect(BUILTIN_PROTOCOL_PRESETS.map((x) => x.name)).toEqual(['마크다운 (기본)', '짧게 (글자 수 줄이기)', 'URL 목록', 'JSON (한 줄)'])
  })
})
