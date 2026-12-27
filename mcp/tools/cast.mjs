// 캐릭터 라이브러리·출연 슬롯·출연 세트
import { z } from 'zod'
import { center, folderId, id, limit, offset, text } from './common.mjs'

const charName = z.string().trim().min(1).max(60)
/** 라이브러리 캐릭터: id 또는 정확한 이름 */
const charRef = z.union([id, charName])
const weight = z.number().min(0).max(1000).optional()

const variationItem = z.object({
  id: id.optional(),
  label: z.string().max(60).optional(),
  prompt: z.string().max(2000),
  weight
})
const variationGroup = z.object({
  id: id.optional(),
  kind: z.enum(['outfit', 'expression', 'pose', 'action', 'accessory', 'custom']),
  name: z.string().max(60).optional(),
  mode: z.enum(['fixed', 'random', 'sequential', 'combo', 'off']),
  fixedItemId: z.union([id, z.null()]).optional(),
  perBatch: z.boolean().optional(),
  items: z.array(variationItem).max(200)
})

const character = z.object({
  id: id.optional(),
  name: charName.optional(),
  folderId: folderId.optional(),
  base: text,
  additional: text,
  detail: text,
  negative: text,
  variations: z.array(variationGroup).max(30).optional()
})

const candidate = z.union([z.object({ character: charRef, weight }), z.object({ folderId, weight })])

const slot = z.object({
  id: id.optional(),
  mode: z.enum(['fixed', 'random', 'sequential', 'chance']).optional(),
  enabled: z.boolean().optional(),
  center: center.optional(),
  character: charRef.optional(),
  base: text,
  additional: text,
  detail: text,
  negative: text,
  candidates: z.array(candidate).min(1).max(100).optional(),
  chance: z.int().min(0).max(100).optional(),
  wrap: z.boolean().optional()
})

const CAPTION =
  '캐릭터 캡션 = 고정(base) + 고른 변형 + 가변(additional) + 디테일(detail), 네거티브는 그 캐릭터만의 UC. source#동작·target#동작·mutual#동작 같은 상호작용 태그는 각 캐릭터 칸에 그대로 넣습니다.'

export const tools = {
  list_characters: [
    '캐릭터 라이브러리 목록(폴더, 이름, 출연 상태 on/off/none, 칸 앞부분). query는 이름·고정 칸 검색, folderId null은 미분류. includeText=true면 칸 전체.',
    { query: z.string().max(100).optional(), folderId: folderId.optional(), includeText: z.boolean().default(false), offset, limit: limit(100, 30) }
  ],
  get_character: ['캐릭터 하나의 칸 전체와 변형 그룹(옷·표정·포즈 등, 항목 id 포함), 표본 캡션을 읽습니다. ' + CAPTION, { id }],
  save_characters: [
    '라이브러리 캐릭터를 한 번의 앱 승인으로 만들거나 고칩니다 (1~32명). id가 있으면 그 캐릭터의 준 칸만 바꾸고, 없으면 name으로 새로 만듭니다. 빈 문자열은 칸 지우기. variations를 주면 그 캐릭터의 변형 그룹 전체를 바꿉니다 (기존 그룹·항목 id를 주면 순서 자리를 이어 감). V5 Full (Medium)은 캐릭터 negative도 보내지 않습니다(저장은 됨). 앱에서 되돌리기 알림이 뜹니다. ' +
      CAPTION,
    { characters: z.array(character).min(1).max(32) },
    true
  ],
  get_cast: [
    '프롬프트 화면의 출연 슬롯(보내는 순서, 켜짐, 고정 캐릭터 또는 뽑기 후보, 위치, 문제), 뽑기 설정, 모델이 받는 캐릭터 수(V5 32, V4.x 6)와 위치 방식(V5 자유 0~1, V4.x 5×5 칸), 상호작용 태그 짝 확인(켜진 고정 슬롯 기준)을 읽습니다.',
    {}
  ],
  set_cast: [
    '출연 슬롯을 한 번의 앱 승인으로 바꿉니다. slots 순서 = 보내는 순서. 고정 슬롯 {character: id 또는 이름(없으면 folderId 폴더에 새로 만듦), base/additional/detail/negative(라이브러리 캐릭터에 저장), center, enabled}, 뽑기 슬롯 {mode random|sequential|chance, candidates [{character|folderId, weight}], chance(%), wrap}. 지금 슬롯의 id를 주면 그 슬롯을 고치고 순차 자리를 이어 갑니다. append=false(기본)는 슬롯 전체를 바꾸고 []는 모두 내리기, append=true는 준 것만 고치고(제자리) 새 슬롯은 뒤에 더합니다. options {allowDuplicates, scope image|batch, perScene, autoCountTags}. center {x,y} 0~1, V4.x는 가까운 칸으로 맞춤, null은 AI 선택. 앱에서 되돌리기 알림이 뜹니다 (슬롯과 함께 이 요청이 고친 칸·만든 캐릭터도). ' +
      CAPTION,
    {
      slots: z.array(slot).max(32).optional(),
      append: z.boolean().default(false),
      folderId: folderId.optional(),
      options: z
        .object({
          allowDuplicates: z.boolean().optional(),
          scope: z.enum(['image', 'batch']).optional(),
          perScene: z.boolean().optional(),
          autoCountTags: z.boolean().optional()
        })
        .optional()
    },
    true
  ],
  list_cast_sets: ['저장된 출연 세트(슬롯 묶음) 목록과 켜진 슬롯 요약.', {}],
  save_cast_set: [
    '지금 출연 슬롯·뽑기 설정을 출연 세트로 저장합니다 (앱 승인). name은 새 세트, overwriteId는 그 세트 덮어쓰기 (둘 중 하나).',
    { name: z.string().trim().min(1).max(60).optional(), overwriteId: id.optional() },
    true
  ],
  load_cast_set: [
    '출연 세트를 불러와 지금 슬롯·뽑기 설정을 바꿉니다 (앱 승인, 순차는 첫 차례부터, 되돌리기 알림). 지워진 캐릭터는 빠집니다.',
    { id },
    true
  ],
  reset_sequence: [
    '순차 슬롯(slotIds, 빼면 순차 슬롯·변형 그룹 전부)을 다음 배치에 첫 후보부터 뽑게 합니다 (앱 승인).',
    { slotIds: z.array(id).min(1).max(32).optional() },
    true
  ]
}
