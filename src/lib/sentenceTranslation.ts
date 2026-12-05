export interface SentenceTranslation {
  translations: string[]
  fullTranslation: string
}

const cache = new Map<string, SentenceTranslation>()
const chineseText = /[\u3400-\u9fff]/
const utf8 = new TextEncoder()
type TranslationFetch = (url: string, options: { signal: AbortSignal }) => Promise<Response>

async function fetchTranslation(request: TranslationFetch, url: URL): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4000)
  try {
    const response = await request(url.href, { signal: controller.signal })
    return response.ok ? await response.json() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function splitForMyMemory(sentence: string): string[] {
  const parts: string[] = []
  let part = ''
  let bytes = 0
  for (const token of sentence.match(/\S+\s*/g) || []) {
    for (const piece of utf8.encode(token).length > 500 ? Array.from(token) : [token]) {
      const size = utf8.encode(piece).length
      if (bytes + size > 500) {
        parts.push(part.trim())
        part = ''
        bytes = 0
      }
      part += piece
      bytes += size
    }
  }
  if (part.trim()) parts.push(part.trim())
  return parts
}

async function translateSentence(sentence: string, request: TranslationFetch): Promise<string> {
  const google = new URL('https://translate.googleapis.com/translate_a/single')
  google.search = new URLSearchParams({ client: 'gtx', sl: 'en', tl: 'zh-CN', dt: 't', q: sentence }).toString()
  const result = await fetchTranslation(request, google)
  const text = Array.isArray(result?.[0])
    ? result[0].map((row: unknown) => Array.isArray(row) && typeof row[0] === 'string' ? row[0] : '').join('').trim()
    : ''
  if (chineseText.test(text)) return text

  const parts = await Promise.all(splitForMyMemory(sentence).map(async part => {
    const memory = new URL('https://api.mymemory.translated.net/get')
    memory.search = new URLSearchParams({ langpair: 'en|zh-CN', q: part }).toString()
    const result = await fetchTranslation(request, memory)
    const text = result?.responseData?.translatedText
    return Number(result?.responseStatus) === 200 && !result?.quotaFinished
      && typeof text === 'string' && chineseText.test(text) ? text.trim() : ''
  }))
  return parts.every(Boolean) ? parts.join('') : ''
}

export async function translateSentences(input: string[], request: TranslationFetch = fetch): Promise<SentenceTranslation | null> {
  if (!Array.isArray(input)) return null
  const sentences = input.slice(0, 8).map(value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')
  const key = sentences.join('\n')
  if (key.length > 3000 || !/[a-z]{2}/i.test(key)) return null
  const stored = cache.get(key)
  if (stored) return stored

  const translations = await Promise.all(sentences.map(sentence => /[a-z]{2}/i.test(sentence) ? translateSentence(sentence, request) : ''))
  const fullTranslation = translations.filter(Boolean).join('\n')
  if (!fullTranslation) return null
  const result = { translations, fullTranslation }
  if (translations.every(Boolean)) {
    const oldest = cache.keys().next().value
    if (cache.size >= 120 && oldest !== undefined) cache.delete(oldest)
    cache.set(key, result)
  }
  return result
}
