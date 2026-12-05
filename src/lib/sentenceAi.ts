import type { SentenceAnalysis } from '../data/sentenceAnalysis'
import {
  SENTENCE_TREE_JSON_SCHEMA, SENTENCE_TREE_PHRASE_FIELDS, SENTENCE_TREE_SYSTEM_PROMPT,
  chineseTranslation, validateSentenceTreePayload, type SentenceTreeAnalysis, type SentenceTreeClauseNode
} from '../data/sentenceTree'

export type LocalSentenceAiProvider = 'deepseek-r1:8b' | 'qwen2.5:7b' | 'qwen2.5:14b'
export type PaidSentenceAiProvider = 'qwen' | 'deepseek' | 'glm'
export type SentenceAiProvider = LocalSentenceAiProvider | PaidSentenceAiProvider

export interface SentenceAiModelConfig {
  id: SentenceAiProvider
  label: string
  description: string
  keyUrl: string
  local: boolean
}

export const LOCAL_SENTENCE_AI_MODELS: SentenceAiModelConfig[] = [
  {
    id: 'deepseek-r1:8b',
    label: 'deepseek-r1:8b',
    description: '通过本地 Ollama 运行，模型分析不消耗在线余额',
    keyUrl: 'https://ollama.com/download',
    local: true
  },
  {
    id: 'qwen2.5:7b',
    label: 'qwen2.5:7b',
    description: '轻量本地 Qwen 模型，适合普通电脑',
    keyUrl: 'https://ollama.com/download',
    local: true
  },
  {
    id: 'qwen2.5:14b',
    label: 'qwen2.5:14b',
    description: '更大本地 Qwen 模型，句法分析更稳定但需要更多内存',
    keyUrl: 'https://ollama.com/download',
    local: true
  }
]

export const PAID_SENTENCE_AI_MODELS: SentenceAiModelConfig[] = [
  {
    id: 'qwen',
    label: 'Qwen',
    description: '阿里云百炼 Qwen 兼容接口',
    keyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
    local: false
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    description: 'DeepSeek 开放平台',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    local: false
  },
  {
    id: 'glm',
    label: 'GLM',
    description: '智谱开放平台 GLM',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    local: false
  }
]

export const SENTENCE_AI_MODELS: SentenceAiModelConfig[] = [
  ...LOCAL_SENTENCE_AI_MODELS,
  ...PAID_SENTENCE_AI_MODELS
]

export function isLocalSentenceAiProvider(provider: SentenceAiProvider): boolean {
  return LOCAL_SENTENCE_AI_MODELS.some(item => item.id === provider)
}

const MODEL_STORAGE_KEY = 'vocflow.sentence.ai.model'
const API_KEY_PREFIX = 'vocflow.sentence.ai.api-key.'
const CACHE_STORAGE_KEY = 'vocflow.sentence.ai.cache.v2'
const OLLAMA_INSTALL_PATH_KEY = 'vocflow.sentence.ai.ollama-install-path'
const OLLAMA_MODEL_PATH_KEY = 'vocflow.sentence.ai.ollama-model-path'
const MAX_AI_CACHE = 120

export class SentenceAiError extends Error {
  code: 'missing_key' | 'request_failed' | 'invalid_response'

  constructor(code: SentenceAiError['code'], message: string) {
    super(message)
    this.name = 'SentenceAiError'
    this.code = code
  }
}

export function getSentenceAiModelConfig(provider: SentenceAiProvider): SentenceAiModelConfig {
  return SENTENCE_AI_MODELS.find(item => item.id === provider) || SENTENCE_AI_MODELS[0]
}

export function readSentenceAiProvider(): SentenceAiProvider {
  try {
    const saved = localStorage.getItem(MODEL_STORAGE_KEY)
    if (SENTENCE_AI_MODELS.some(item => item.id === saved)) return saved as SentenceAiProvider
  } catch {}
  return 'qwen2.5:7b'
}

export function saveSentenceAiProvider(provider: SentenceAiProvider): void {
  try { localStorage.setItem(MODEL_STORAGE_KEY, provider) } catch {}
}

export function readSentenceAiApiKey(provider: SentenceAiProvider): string {
  try { return localStorage.getItem(API_KEY_PREFIX + provider) || '' } catch { return '' }
}

export function readOllamaInstallPath(): string {
  try { return localStorage.getItem(OLLAMA_INSTALL_PATH_KEY) || '' } catch { return '' }
}

export function saveOllamaInstallPath(value: string): void {
  try { localStorage.setItem(OLLAMA_INSTALL_PATH_KEY, String(value || '').trim()) } catch {}
}

export function readOllamaModelPath(): string {
  try { return localStorage.getItem(OLLAMA_MODEL_PATH_KEY) || '' } catch { return '' }
}

export function saveOllamaModelPath(value: string): void {
  try { localStorage.setItem(OLLAMA_MODEL_PATH_KEY, String(value || '').trim()) } catch {}
}

export function saveSentenceAiApiKey(provider: SentenceAiProvider, apiKey: string): void {
  try { localStorage.setItem(API_KEY_PREFIX + provider, String(apiKey || '').trim()) } catch {}
}

export interface SentenceAiAnalysis {
  translation: string
  componentTranslations: Record<string, string>
  tree: SentenceTreeAnalysis
  complete: boolean
}

interface AiCacheEntry {
  provider: SentenceAiProvider
  modelPath: string
  sentence: string
  analysis: SentenceAiAnalysis
}

function readAiCache(): AiCacheEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_STORAGE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch { return [] }
}

function writeAiCache(entries: AiCacheEntry[]): void {
  try { localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_AI_CACHE))) } catch {}
}

export function getCachedSentenceAiAnalysis(provider: SentenceAiProvider, modelPath: string, sentence: string): SentenceAiAnalysis | null {
  const entry = readAiCache().find(item => item.provider === provider && item.modelPath === modelPath && item.sentence === sentence)
  return entry?.analysis?.complete ? entry.analysis : null
}

export function cacheSentenceAiAnalysis(provider: SentenceAiProvider, modelPath: string, sentence: string, analysis: SentenceAiAnalysis): void {
  if (!analysis.complete) return
  const entries = readAiCache().filter(item => !(item.provider === provider && item.modelPath === modelPath && item.sentence === sentence))
  entries.push({ provider, modelPath, sentence, analysis })
  writeAiCache(entries)
}

function extractJsonText(value: unknown): string {
  const text = String(value || '').trim()
  if (!text) return ''
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  return (fenced?.[1] || text).trim()
}

export function componentTranslationKey(text: string, label: string): string {
  return JSON.stringify([text.trim(), label])
}

function translationTargets(analysis: SentenceAnalysis): Array<{ id: string; text: string; label: string }> {
  const targets = new Map<string, { id: string; text: string; label: string }>()
  function add(text: string, label: string): void {
    if (!/[A-Za-z0-9]/.test(text)) return
    const key = componentTranslationKey(text, label)
    if (!targets.has(key)) targets.set(key, { id: String(targets.size + 1), text, label })
  }
  function addTree(node: SentenceTreeClauseNode): void {
    for (const field of SENTENCE_TREE_PHRASE_FIELDS) {
      const phrase = node[field]
      if (phrase) add(phrase.text, phrase.label)
    }
    node.modifiers?.forEach(modifier => add(modifier.text, '修饰语'))
    node.children.forEach(addTree)
  }
  analysis.chunks.forEach(chunk => add(chunk.text, chunk.label))
  for (const clause of analysis.clauses) {
    add(clause.text, clause.clauseType)
    clause.components.forEach(component => add(component.text, component.label))
  }
  analysis.tree.tree.forEach(addTree)
  return [...targets.values()]
}

function validateAiAnalysis(
  payload: unknown, analysis: SentenceAnalysis, targets: ReturnType<typeof translationTargets>
): SentenceAiAnalysis {
  const response = payload as { translation?: unknown; componentTranslations?: Record<string, unknown> } | null
  const translation = chineseTranslation(response?.translation)
  if (!translation) throw new SentenceAiError('invalid_response', '模型未返回整句中文译文')
  const componentTranslations: Record<string, string> = {}
  for (const target of targets) {
    const translated = chineseTranslation(response?.componentTranslations?.[target.id])
    if (translated) componentTranslations[componentTranslationKey(target.text, target.label)] = translated
  }
  const tree = validateSentenceTreePayload(payload, analysis.text)
  function hasTreeTranslations(node: SentenceTreeClauseNode): boolean {
    return Boolean(node.translation)
      && SENTENCE_TREE_PHRASE_FIELDS.every(field => {
        const phrase = node[field]
        return !phrase?.text || Boolean(phrase.translation || componentTranslations[componentTranslationKey(phrase.text, phrase.label)])
      })
      && (node.modifiers || []).every(modifier => Boolean(modifier.translation || componentTranslations[componentTranslationKey(modifier.text, '修饰语')]))
      && node.children.every(hasTreeTranslations)
  }
  const complete = targets.length === Object.keys(componentTranslations).length
    && tree.tree.length > 0 && tree.tree.every(hasTreeTranslations)
  return { translation, componentTranslations, tree, complete }
}

export async function requestSentenceAnalysisWithAi(
  analysis: SentenceAnalysis, provider: SentenceAiProvider, apiKey: string, modelPath = ''
): Promise<SentenceAiAnalysis> {
  const key = apiKey.trim()
  if (!isLocalSentenceAiProvider(provider) && !key) throw new SentenceAiError('missing_key', 'API密钥未填写')
  const targets = translationTargets(analysis)
  const sentence = JSON.stringify({ sentence: analysis.text, components: targets })
  let lastError: unknown = null
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const result = await window.cet4Api.requestSentenceAi({
        provider,
        apiKey: key,
        sentence,
        systemPrompt: SENTENCE_TREE_SYSTEM_PROMPT,
        schema: SENTENCE_TREE_JSON_SCHEMA,
        modelPath: modelPath || undefined
      })
      if (!result.success || !result.content) {
        throw new SentenceAiError('request_failed', result.message || '接口请求失败')
      }
      let payload: unknown
      try { payload = JSON.parse(extractJsonText(result.content)) } catch {
        throw new SentenceAiError('invalid_response', '模型返回内容不是有效 JSON')
      }
      return validateAiAnalysis(payload, analysis, targets)
    } catch (error) {
      lastError = error
      if (error instanceof SentenceAiError && error.code === 'request_failed') throw error
    }
  }
  if (lastError instanceof SentenceAiError) throw lastError
  throw new SentenceAiError('request_failed', lastError instanceof Error ? lastError.message : '接口请求失败')
}
