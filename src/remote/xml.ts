/**
 * S3 응답 XML에서 필요한 칸만 꺼낸다. 응답 모양이 정해져 있고(ListObjectsV2·ListBuckets·Error·CopyObjectResult),
 * 테스트(node)와 웹뷰에서 똑같이 돌도록 DOMParser 대신 작은 정규식 추출을 쓴다.
 */

function unescape(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const l = e.toLowerCase()
    if (l === 'amp') return '&'
    if (l === 'lt') return '<'
    if (l === 'gt') return '>'
    if (l === 'quot') return '"'
    if (l === 'apos') return "'"
    const code = l.startsWith('#x') ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : ''
  })
}

/** <tag>…</tag> 들의 안쪽 (가공하지 않은 XML) */
export function xmlBlocks(xml: string, tag: string): string[] {
  const out: string[] = []
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g')
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push(m[1])
  return out
}

/** 첫 <tag>의 글자 (엔터티를 푼 것). 없으면 null */
export function xmlText(xml: string, tag: string): string | null {
  const b = xmlBlocks(xml, tag)[0]
  return b === undefined ? null : unescape(b)
}

/** 다른 블록(예: CommonPrefixes)을 뺀 나머지 */
export function xmlWithout(xml: string, tag: string): string {
  return xml.replace(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'g'), '')
}
