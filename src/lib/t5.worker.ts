/// <reference lib="webworker" />
/**
 * V4·V4.5(T5) 프롬프트 토큰 카운터 워커 — 사전(public/t5_vocab.json, 약 1MB)을 읽어 3만 2천 개 조각 표를 만드는 일이
 * 앱을 연 직후 화면을 멈추지 않도록 따로 돈다 (V5 Qwen 워커와 같이). 텍스트마다 EOS(1)를 더한 수를 돌려준다.
 */
import { countTokens, loadTokenizer } from '../nai/tokenizer'

onmessage = async (e: MessageEvent<{ id: number; base: string; texts: string[] }>) => {
  const { id, base, texts } = e.data
  try {
    const v = await loadTokenizer(`${base}t5_vocab.json`)
    postMessage({ id, counts: texts.map((text) => countTokens(text, v)) })
  } catch (err) {
    postMessage({ id, error: String((err as Error)?.message ?? err) })
  }
}
