export type PronunciationAccent = 'us' | 'uk'

type PlaybackStarted = () => void
type AudioData = { audioBase64: string; mimeType: string }
type OnlineSource = (signal: AbortSignal, onStarted: PlaybackStarted) => Promise<void>

const audioMemoryCache = new Map<string, AudioData>()
const MAX_MEMORY_AUDIO = 80
const ONLINE_START_TIMEOUT = 3500
let activePlayback: AbortController | null = null

function cancellation(): DOMException {
  return new DOMException('发音已停止', 'AbortError')
}

export function stopWordPronunciation(): void {
  activePlayback?.abort()
}

function accentLanguage(accent: PronunciationAccent): string {
  return accent === 'us' ? 'en-US' : 'en-GB'
}

export function wordPronunciationUrl(word: string, accent: PronunciationAccent): string {
  const type = accent === 'us' ? 2 : 1
  return `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(word)}&type=${type}&le=eng`
}

export function sentencePronunciationUrl(text: string, accent: PronunciationAccent): string {
  return `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${accentLanguage(accent)}&q=${encodeURIComponent(text)}`
}

function playAudio(url: string, rate: number, signal: AbortSignal, onStarted: PlaybackStarted): Promise<void> {
  if (signal.aborted) return Promise.reject(cancellation())
  const audio = new Audio(url)
  audio.playbackRate = rate
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error('在线音频加载超时')), ONLINE_START_TIMEOUT)
    function finish(error?: unknown) {
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      audio.onplaying = audio.onended = audio.onerror = audio.onpause = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(cancellation())
    signal.addEventListener('abort', abort, { once: true })
    audio.onplaying = () => {
      window.clearTimeout(timeout)
      onStarted()
    }
    audio.onended = () => finish()
    audio.onpause = () => finish()
    audio.onerror = () => finish(new Error('在线音频加载失败'))
    void audio.play().catch(error => {
      if (audio.onerror) finish(error)
    })
  })
}

async function playCachedAudio(data: AudioData, rate: number, signal: AbortSignal, onStarted: PlaybackStarted): Promise<void> {
  const bytes = Uint8Array.from(atob(data.audioBase64), character => character.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: data.mimeType }))
  try {
    await playAudio(url, rate, signal, onStarted)
  } finally {
    URL.revokeObjectURL(url)
  }
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal, timeout: number): Promise<T> {
  if (signal.aborted) return Promise.reject(cancellation())
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error('在线音频加载超时')), timeout)
    const abort = () => finish(cancellation())
    function finish(error?: unknown, result?: T) {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(result as T)
    }
    signal.addEventListener('abort', abort, { once: true })
    void promise.then(result => finish(undefined, result), finish)
  })
}

async function playOnline(
  text: string, accent: PronunciationAccent, rate: number, signal: AbortSignal, onStarted: PlaybackStarted
): Promise<void> {
  if (signal.aborted) return
  const key = `${accent}:${text}`
  const cached = audioMemoryCache.get(key)
  if (cached) return playCachedAudio(cached, rate, signal, onStarted)

  const word = /^\S{1,24}$/.test(text)
  const urls = word ? [wordPronunciationUrl(text, accent), sentencePronunciationUrl(text, accent)] : [sentencePronunciationUrl(text, accent)]
  const sources: OnlineSource[] = urls.map(url => (attempt, started) => playAudio(url, rate, attempt, started))
  const fetchTts = window.cet4Api?.fetchTtsAudio
  if (!__VOCFLOW_MOBILE__ && fetchTts) {
    sources.push(async (attempt, started) => {
      await waitFor(new Promise<void>(resolve => window.setTimeout(resolve, 300)), attempt, 1000)
      const result = await waitFor(fetchTts({ text, accent }), attempt, ONLINE_START_TIMEOUT)
      if (!result.success || !result.audioBase64) throw new Error(result.message || '在线音频加载失败')
      const data = { audioBase64: result.audioBase64, mimeType: result.mimeType || 'audio/mpeg' }
      if (audioMemoryCache.size >= MAX_MEMORY_AUDIO) {
        const oldestKey = audioMemoryCache.keys().next().value
        if (oldestKey !== undefined) audioMemoryCache.delete(oldestKey)
      }
      audioMemoryCache.set(key, data)
      await playCachedAudio(data, rate, attempt, started)
    })
  }

  const attempts = sources.map(() => new AbortController())
  const cancel = () => attempts.forEach(attempt => attempt.abort())
  signal.addEventListener('abort', cancel, { once: true })
  let winner = -1
  try {
    // Decide on the first audible source, rather than waiting for a clip to finish.
    await Promise.any(sources.map((source, index) => source(attempts[index].signal, () => {
      if (winner !== -1) return
      winner = index
      attempts.forEach((attempt, otherIndex) => {
        if (otherIndex !== index) attempt.abort()
      })
      onStarted()
    })))
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

function systemVoice(accent: PronunciationAccent): SpeechSynthesisVoice | undefined {
  const language = accentLanguage(accent).toLowerCase()
  const voices = window.speechSynthesis?.getVoices().filter(voice => voice.lang.toLowerCase().replace('_', '-') === language)
  return voices?.find(voice => voice.localService) ?? voices?.[0]
}

function playSystemSpeech(
  text: string, accent: PronunciationAccent, rate: number, signal: AbortSignal, onStarted: PlaybackStarted,
  voice = systemVoice(accent)
): Promise<void> {
  if (signal.aborted) return Promise.reject(cancellation())
  const synth = window.speechSynthesis
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
    return Promise.reject(new Error('系统语音不可用'))
  }
  return new Promise((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = accentLanguage(accent)
    utterance.rate = rate
    if (voice) utterance.voice = voice
    const timeout = window.setTimeout(() => stop(new Error('系统语音启动超时')), 900)
    function finish(error?: unknown) {
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      utterance.onstart = utterance.onend = utterance.onerror = null
      if (error) reject(error)
      else resolve()
    }
    function stop(error: unknown) {
      finish(error)
      synth.cancel()
    }
    const abort = () => stop(cancellation())
    signal.addEventListener('abort', abort, { once: true })
    utterance.onstart = () => {
      window.clearTimeout(timeout)
      onStarted()
    }
    utterance.onend = () => finish()
    utterance.onerror = () => finish(new Error('系统朗读失败'))
    synth.speak(utterance)
  })
}

async function playWithFallback(
  text: string, accent: PronunciationAccent, rate: number, signal: AbortSignal, preferLocal: boolean,
  onStarted: PlaybackStarted
): Promise<void> {
  const voice = systemVoice(accent)
  const localFirst = preferLocal && voice?.localService
  const providers = [
    (started: PlaybackStarted) => playOnline(text, accent, rate, signal, started),
    (started: PlaybackStarted) => playSystemSpeech(text, accent, rate, signal, started, voice)
  ]
  if (localFirst) providers.reverse()
  let started = false
  for (const play of providers) {
    if (signal.aborted) return
    try {
      await play(() => {
        started = true
        onStarted()
      })
      return
    } catch (error) {
      if (signal.aborted) return
      if (started) throw error
    }
  }
  throw new Error('发音播放失败，请检查网络或系统语音设置')
}

function splitPronunciationText(text: string, maxLength = 180): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return []
  const sentences = normalized.match(/[^.!?]+[.!?]+(?:["'”’)\]]*)|[^.!?]+$/g) || [normalized]
  const chunks: string[] = []
  for (const sentence of sentences) {
    let remaining = sentence.trim()
    while (remaining.length > maxLength) {
      const lastSpace = remaining.lastIndexOf(' ', maxLength)
      const cut = lastSpace >= maxLength * 0.55 ? lastSpace : maxLength
      chunks.push(remaining.slice(0, cut).trim())
      remaining = remaining.slice(cut).trim()
    }
    if (remaining) chunks.push(remaining)
  }
  return chunks
}

async function playChunks(
  chunks: string[], accent: PronunciationAccent, rate: number, preferLocal: boolean,
  onPlaybackStarted?: PlaybackStarted
): Promise<void> {
  stopWordPronunciation()
  const playback = new AbortController()
  activePlayback = playback
  let started = false
  try {
    for (const chunk of chunks) {
      if (playback.signal.aborted) break
      await playWithFallback(chunk, accent, Math.min(2, Math.max(0.5, rate)), playback.signal, preferLocal, () => {
        if (started) return
        started = true
        onPlaybackStarted?.()
      })
    }
  } finally {
    if (activePlayback === playback) activePlayback = null
  }
}

export async function playWordPronunciation(word: string, accent: PronunciationAccent, rate = 1): Promise<void> {
  const text = String(word || '').trim()
  if (!text) throw new Error('没有可播放的单词')
  const singleWord = /^\S+$/.test(text)
  await playChunks(singleWord ? [text] : splitPronunciationText(text), accent, rate, singleWord)
}

export async function playPronunciationSequence(
  text: string, accent: PronunciationAccent, rate = 0.92, onPlaybackStarted?: PlaybackStarted
): Promise<void> {
  const chunks = splitPronunciationText(text)
  if (!chunks.length) throw new Error('没有可播放的句子')
  await playChunks(chunks, accent, rate, false, onPlaybackStarted)
}
