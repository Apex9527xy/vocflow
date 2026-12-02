import { app } from 'electron'
import type { IpcMain, WebContents } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { promisify } from 'node:util'
import { inflateRaw } from 'node:zlib'
import { prepareCloudUpdateEndpoint } from '../cloud/cloud-sync'
import {
  candidateFromManifest as candidateFromManifestCore,
  compareVersions,
  isInstallable as isInstallableCore,
  isPathInside,
  localUpdateSourcesEnabled,
  manifestFromUpdateState,
  isProtectedAppPath as isProtectedAppPathCore,
  normalizeManifest as normalizeManifestCore,
  normalizePayloadDir,
  normalizeSha256,
  normalizeVersion,
  packageVersionFromPayload,
  selectCandidate,
  selectUpdateCandidate,
  validateDownloadUrl as validateDownloadUrlCore,
  validateRedirectUrl as validateRedirectUrlCore,
  type ReleaseEntry,
  type UpdateActionResult,
  type UpdateCandidate,
  type UpdateManifest,
  type UpdateProgress,
  type UpdateSource
} from './update-core'

interface GitHubReleaseAsset {
  name?: string
  browser_download_url?: string
  digest?: string
}

interface GitHubRelease {
  tag_name?: string
  name?: string
  body?: string
  published_at?: string
  assets?: GitHubReleaseAsset[]
}

interface LocalFeedManifest {
  manifest: UpdateManifest
  baseUrl: string
}

interface UpdateState {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  remoteAvailable: boolean
  publishedAt: string
  downloadUrl: string
  sha256: string
  payloadDir: string
  releaseNotes: ReleaseEntry[]
  source: UpdateSource
}

const USER_BUILD = __VOCFLOW_USER_BUILD__
const DEFAULT_REMOTE_UPDATE_URL = 'https://github.com/Apex9527xy/vocflow/releases/latest/download/update.json'
const REMOTE_UPDATE_URL = USER_BUILD
  ? DEFAULT_REMOTE_UPDATE_URL
  : (process.env.VOCFLOW_UPDATE_URL || DEFAULT_REMOTE_UPDATE_URL)
const GITHUB_REPOSITORY = USER_BUILD
  ? 'Apex9527xy/vocflow'
  : (process.env.VOCFLOW_REPOSITORY || 'Apex9527xy/vocflow')
const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases/latest`
const MAX_UPDATE_BYTES = 1024 * 1024 * 1024

let cachedRemote: { manifest: UpdateManifest; source: Exclude<UpdateSource, 'none'> } | null = null
let cachedAt = 0

function normalizeManifest(value: unknown, baseUrl: string): UpdateManifest | null {
  return normalizeManifestCore(value, baseUrl, USER_BUILD)
}

function isInstallable(manifest: UpdateManifest | null): manifest is UpdateManifest {
  return isInstallableCore(manifest, USER_BUILD)
}

function validateDownloadUrl(value: string): string {
  return validateDownloadUrlCore(value, USER_BUILD)
}

function validateRedirectUrl(value: string): string {
  return validateRedirectUrlCore(value, USER_BUILD)
}

function candidateFromManifest(
  value: unknown,
  source: Exclude<UpdateSource, 'none'>,
  baseUrl: string
): UpdateCandidate | null {
  return candidateFromManifestCore(value, source, baseUrl, USER_BUILD)
}

function isProtectedAppPath(appRoot: string): boolean {
  const windowsStore = Boolean((process as NodeJS.Process & { windowsStore?: boolean }).windowsStore)
  return isProtectedAppPathCore(appRoot, windowsStore)
}

function localManifest(): LocalFeedManifest | null {
  if (!localUpdateSourcesEnabled(USER_BUILD)) return null
  const paths = [
    join(app.getAppPath(), 'update.json'),
    join(app.getAppPath(), 'resources', 'update.json'),
    join(process.resourcesPath, 'update.json')
  ]
  for (const file of paths) {
    if (!existsSync(file)) continue
    try {
      const baseUrl = pathToFileURL(file).href
      const candidate = candidateFromManifest(JSON.parse(readFileSync(file, 'utf8')), 'local', baseUrl)
      if (candidate) return { manifest: candidate.manifest, baseUrl }
    } catch {}
  }
  return null
}

function localFeedManifest(): LocalFeedManifest | null {
  if (!localUpdateSourcesEnabled(USER_BUILD)) return null
  const programData = process.env.PROGRAMDATA || 'C:\\ProgramData'
  const paths = [
    join(dirname(process.execPath), 'updates', 'update.json'),
    join(process.resourcesPath, 'updates', 'update.json'),
    join(process.resourcesPath, 'app', 'updates', 'update.json'),
    join(app.getPath('userData'), 'updates', 'update.json'),
    join(programData, 'VocFlow', 'Updates', 'update.json')
  ]
  const visited = new Set<string>()
  for (const file of paths) {
    const key = resolve(file).toLowerCase()
    if (visited.has(key) || !existsSync(file)) continue
    visited.add(key)
    try {
      const baseUrl = pathToFileURL(file).href
      const candidate = candidateFromManifest(JSON.parse(readFileSync(file, 'utf8')), 'local-feed', baseUrl)
      if (candidate) return { manifest: candidate.manifest, baseUrl }
    } catch {}
  }
  return null
}

function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function fetchJson(url: string, timeoutMs = 5000, signal?: AbortSignal): Promise<unknown | null> {
  try {
    const separator = url.includes('?') ? '&' : '?'
    const response = await fetch(`${url}${separator}t=${Date.now()}`, {
      headers: {
        Accept: 'application/vnd.github+json, application/json',
        'User-Agent': `VocFlow/${app.getVersion()}`,
        'X-GitHub-Api-Version': '2022-11-28'
      },
      signal: requestSignal(timeoutMs, signal),
      cache: 'no-store'
    })
    if (!response.ok) return null
    if (!validateRedirectUrl(response.url || url)) return null
    return JSON.parse(await response.text())
  } catch {
    return null
  }
}

async function fetchText(url: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'text/plain',
        'User-Agent': `VocFlow/${app.getVersion()}`
      },
      signal: requestSignal(5000, signal),
      cache: 'no-store'
    })
    if (!response.ok) return null
    if (!validateRedirectUrl(response.url || url)) return null
    return await response.text()
  } catch {
    return null
  }
}

function instructionsToNotes(release: GitHubRelease, version: string): ReleaseEntry[] {
  const items = String(release.body || '')
    .split(/\r?\n/)
    .map(line => line.replace(/^[-*+]\s+/, '').replace(/^#{1,6}\s+/, '').trim())
    .filter(line => line && !line.startsWith('```'))
  if (!items.length) items.push(`鍙戝竷 VocFlow ${version}`)
  return [{
    version,
    date: release.published_at?.slice(0, 10) || '',
    title: release.name || `VocFlow ${version}`,
    items
  }]
}

async function fetchManifest(signal?: AbortSignal): Promise<UpdateCandidate | null> {
  const payload = await fetchJson(REMOTE_UPDATE_URL, 5000, signal)
  return candidateFromManifest(payload, 'manifest', REMOTE_UPDATE_URL)
}

async function fetchLatestGitHubRelease(signal?: AbortSignal): Promise<UpdateCandidate | null> {
  const release = await fetchJson(GITHUB_LATEST_RELEASE_URL, 5000, signal) as GitHubRelease | null
  const version = normalizeVersion(release?.tag_name || '')
  if (!release || !version) return null

  const assets = Array.isArray(release.assets) ? release.assets : []
  const expectedName = `VocFlow-${version}-update.zip`
  const zipAsset = assets.find(asset => String(asset.name || '').toLowerCase() === expectedName.toLowerCase())
  if (!zipAsset?.browser_download_url) return null

  let sha256 = normalizeSha256(zipAsset.digest)
  if (!sha256) {
    const expectedChecksumName = `${expectedName}.sha256`
    const checksumAsset = assets.find(asset => String(asset.name || '').toLowerCase() === expectedChecksumName.toLowerCase())
    if (checksumAsset?.browser_download_url) {
      const checksum = await fetchText(checksumAsset.browser_download_url, signal)
      sha256 = normalizeSha256(checksum?.match(/\b[a-f0-9]{64}\b/i)?.[0] || '')
    }
  }

  return candidateFromManifest({
    version,
    publishedAt: release.published_at?.slice(0, 10) || '',
    downloadUrl: zipAsset.browser_download_url,
    sha256,
    payloadDir: 'payload',
    releaseNotes: instructionsToNotes(release, version)
  }, 'github-release', GITHUB_LATEST_RELEASE_URL)
}

async function fetchServiceManifest(signal?: AbortSignal): Promise<UpdateCandidate | null> {
  try {
    const endpoint = (await prepareCloudUpdateEndpoint()).replace(/\/+$/, '')
    if (!endpoint) return null
    const payload = await fetchJson(`${endpoint}/api/app-update/manifest`, 4000, signal) as { manifest?: unknown } | null
    if (!payload) return null
    return candidateFromManifest(payload.manifest || payload, USER_BUILD ? 'worker' : 'server', `${endpoint}/`)
  } catch {
    return null
  }
}

async function fetchRemoteManifest(force = false, signal?: AbortSignal): Promise<{
  manifest: UpdateManifest | null
  source: UpdateSource
  available: boolean
}> {
  if (!force && cachedRemote && Date.now() - cachedAt < 60_000) {
    return { manifest: cachedRemote.manifest, source: cachedRemote.source, available: true }
  }

  const [manifest, githubRelease, serviceManifest] = await Promise.all([
    fetchManifest(signal),
    fetchLatestGitHubRelease(signal),
    fetchServiceManifest(signal)
  ])
  signal?.throwIfAborted()
  const candidates = [manifest, githubRelease, serviceManifest].filter((item): item is UpdateCandidate => Boolean(item))
  const selected = selectCandidate(candidates)
  cachedRemote = selected ? { manifest: selected.manifest, source: selected.source } : null
  cachedAt = Date.now()
  return {
    manifest: selected?.manifest || null,
    source: selected?.source || 'none',
    available: candidates.length > 0
  }
}

function mergeReleaseNotes(...groups: Array<ReleaseEntry[] | undefined>): ReleaseEntry[] {
  const merged = new Map<string, ReleaseEntry>()
  for (const note of groups.flatMap(group => group || [])) {
    if (!note?.version) continue
    const version = normalizeVersion(note.version)
    if (!version || merged.has(version)) continue
    merged.set(version, { ...note, version })
  }
  return [...merged.values()].sort((a, b) => compareVersions(b.version, a.version))
}

async function updateState(force = false, signal?: AbortSignal): Promise<UpdateState> {
  const currentVersion = normalizeVersion(app.getVersion()) || app.getVersion()
  const local = localUpdateSourcesEnabled(USER_BUILD) ? localManifest() : null
  const feed = localUpdateSourcesEnabled(USER_BUILD) ? localFeedManifest() : null
  const remote = await fetchRemoteManifest(force, signal)

  const candidates: UpdateCandidate[] = []
  if (remote.manifest && remote.source !== 'none') {
    candidates.push({ manifest: remote.manifest, source: remote.source })
  }
  if (feed) candidates.push({ manifest: feed.manifest, source: 'local-feed' })
  if (local) candidates.push({ manifest: local.manifest, source: 'local' })

  const viable = candidates.filter(candidate => compareVersions(candidate.manifest.version, currentVersion) >= 0)
  const selected = selectUpdateCandidate(viable, USER_BUILD)
  const latestVersion = selected && compareVersions(selected.manifest.version, currentVersion) > 0
    ? selected.manifest.version
    : currentVersion

  return {
    currentVersion,
    latestVersion,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    remoteAvailable: remote.available,
    publishedAt: selected?.manifest.publishedAt || '',
    downloadUrl: selected?.manifest.downloadUrl || '',
    sha256: selected?.manifest.sha256 || '',
    payloadDir: selected?.manifest.payloadDir || 'payload',
    releaseNotes: mergeReleaseNotes(
      selected?.manifest.releaseNotes,
      remote.manifest?.releaseNotes,
      feed?.manifest.releaseNotes,
      local?.manifest.releaseNotes
    ),
    source: selected?.source || 'none'
  }
}

function writeUpdaterScript(directory: string): string {
  const scriptPath = join(directory, 'apply-update.ps1')
  const script = `param([int]$TargetPid,[string]$Source,[string]$Destination,[string]$Executable)
$ErrorActionPreference = 'Stop'
$log = Join-Path $env:TEMP 'vocflow-update.log'
function Log-Update([string]$Message) {
  Add-Content -LiteralPath $log -Value ((Get-Date).ToString('s') + ' ' + $Message) -Encoding UTF8
}
Log-Update ("updater started; target pid=" + $TargetPid)
for ($i = 0; $i -lt 180; $i++) {
  if (-not (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 500
}
if (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue) {
  Log-Update 'target process did not exit'
  exit 3
}
Start-Sleep -Milliseconds 800
$sourceApp = Join-Path $Source 'resources\\app'
$destinationApp = Join-Path $Destination 'resources\\app'
$resourcesDir = Split-Path -Parent $destinationApp
$staging = Join-Path $resourcesDir ('.app-update-' + [guid]::NewGuid().ToString('N'))
$backup = Join-Path $resourcesDir ('.app-backup-' + [guid]::NewGuid().ToString('N'))
$originalMoved = $false
$newInstalled = $false
try {
  if (-not (Test-Path -LiteralPath (Join-Path $sourceApp 'package.json'))) { throw 'source package.json missing' }
  if (-not (Test-Path -LiteralPath $resourcesDir)) { throw 'destination resources directory missing' }
  Get-ChildItem -LiteralPath $resourcesDir -Directory -Filter '.app-backup-*' -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -ne $backup } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Copy-Item -LiteralPath $sourceApp -Destination $staging -Recurse -Force
  if (Test-Path -LiteralPath $destinationApp) {
    Move-Item -LiteralPath $destinationApp -Destination $backup
    $originalMoved = $true
  }
  Move-Item -LiteralPath $staging -Destination $destinationApp
  $newInstalled = $true
  $exe = Join-Path $Destination $Executable
  if (-not (Test-Path -LiteralPath $exe)) { throw 'application executable missing' }
  Start-Process -FilePath $exe -WorkingDirectory $Destination
  Log-Update 'update installed and application restarted'
  if ($originalMoved) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
} catch {
  Log-Update ('update failed: ' + $_.Exception.ToString())
  if ($originalMoved) {
    if ($newInstalled -and (Test-Path -LiteralPath $destinationApp)) {
      Remove-Item -LiteralPath $destinationApp -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $backup) {
      Move-Item -LiteralPath $backup -Destination $destinationApp -Force
    }
  }
  $exe = Join-Path $Destination $Executable
  if (Test-Path -LiteralPath $exe) {
    Start-Process -FilePath $exe -WorkingDirectory $Destination
  }
  exit 1
} finally {
  $workspace = Split-Path -Parent $PSCommandPath
  if ((Split-Path -Leaf $workspace) -like 'vocflow-download-*') {
    Remove-Item -LiteralPath $workspace -Recurse -Force -ErrorAction SilentlyContinue
  }
}
`
  writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8')
  return scriptPath
}

const inflate = promisify(inflateRaw)

async function unzipBufferToDir(buffer: Buffer, destDir: string, signal: AbortSignal): Promise<void> {
  let offset = 0
  let extracted = 0
  let totalSize = 0
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    signal.throwIfAborted()
    const flags = buffer.readUInt16LE(offset + 6)
    const method = buffer.readUInt16LE(offset + 8)
    const compressedSize = buffer.readUInt32LE(offset + 18)
    const size = buffer.readUInt32LE(offset + 22)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const dataStart = nameStart + nameLength + extraLength
    const dataEnd = dataStart + compressedSize
    totalSize += size
    if ((flags & 9) !== 0 || (method !== 0 && method !== 8)
      || !nameLength || dataEnd > buffer.length || totalSize > MAX_UPDATE_BYTES) {
      throw new Error('更新包的 ZIP 目录或压缩格式无效。')
    }
    const name = buffer.toString('utf8', nameStart, nameStart + nameLength)
    const destination = resolve(destDir, name)
    if (destination === resolve(destDir) || !isPathInside(destDir, destination)) {
      throw new Error('更新包中存在无效的文件路径。')
    }
    if (!name.endsWith('/')) {
      const compressed = buffer.subarray(dataStart, dataEnd)
      const content = method === 0 ? compressed : await inflate(compressed, { maxOutputLength: Math.max(1, size) })
      if (content.length !== size) throw new Error('更新包中的文件长度无效。')
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, content, { signal })
      extracted += 1
    }
    offset = dataEnd
  }
  if (extracted === 0) throw new Error('更新包解压后未发现任何文件。')
}

type DownloadProgress = (receivedBytes: number, totalBytes: number | null) => void

async function writeArchive(
  source: Readable, destFile: string, totalBytes: number | null, signal: AbortSignal, report: DownloadProgress
): Promise<string> {
  const hash = createHash('sha256')
  let received = 0
  let lastReport = 0
  report(0, totalBytes)
  await pipeline(source, async function* (chunks: AsyncIterable<Buffer>) {
    for await (const chunk of chunks) {
      received += chunk.length
      if (received > MAX_UPDATE_BYTES) throw new Error('更新包超过允许大小。')
      hash.update(chunk)
      const now = Date.now()
      if (now - lastReport >= 100) {
        lastReport = now
        report(received, totalBytes)
      }
      yield chunk
    }
  }, createWriteStream(destFile), { signal })
  report(received, totalBytes)
  return hash.digest('hex')
}

async function downloadToFile(
  url: string, destFile: string, signal: AbortSignal, report: DownloadProgress
): Promise<string> {
  if (url.startsWith('file:')) {
    const file = fileURLToPath(url)
    if (!existsSync(file) || !statSync(file).isFile()) throw new Error('本地更新包不存在。')
    const size = statSync(file).size
    if (size > MAX_UPDATE_BYTES) throw new Error('更新包超过允许大小。')
    return writeArchive(createReadStream(file), destFile, size, signal, report)
  }

  const response = await fetch(url, {
    headers: {
      Accept: 'application/octet-stream',
      'User-Agent': `VocFlow/${app.getVersion()}`
    },
    signal,
    redirect: 'follow'
  })
  if (!response.ok || !validateRedirectUrl(response.url)) {
    await response.body?.cancel()
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
    throw new Error('更新下载发生不安全跳转。')
  }
  const size = Number(response.headers.get('content-length'))
  if (size > MAX_UPDATE_BYTES) {
    await response.body?.cancel()
    throw new Error('更新包超过允许大小。')
  }
  if (!response.body) throw new Error('服务器没有返回更新文件。')
  const bytes = Number.isSafeInteger(size) && size > 0 && !response.headers.has('content-encoding') ? size : null
  return writeArchive(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), destFile, bytes, signal, report)
}

async function launchUpdater(directory: string, source: string, destination: string, executable: string): Promise<void> {
  const scriptPath = writeUpdaterScript(directory)
  await new Promise<void>((resolveLaunch, rejectLaunch) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-TargetPid', String(process.pid),
      '-Source', source,
      '-Destination', destination,
      '-Executable', executable
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.once('spawn', () => {
      child.unref()
      resolveLaunch()
    })
    child.once('error', rejectLaunch)
  })
}

interface PreparedUpdate {
  directory: string
  payload: string
  appRoot: string
}

export function registerUpdateHandlers(ipcMain: IpcMain): void {
  let progress: UpdateProgress = {
    phase: 'idle', version: '', receivedBytes: 0, totalBytes: null, message: ''
  }
  let listener: WebContents | null = null
  let controller: AbortController | null = null
  let preparation: Promise<UpdateActionResult> | null = null
  let prepared: PreparedUpdate | null = null
  let waitingToQuit = false

  function report(phase: UpdateProgress['phase'], message: string, details: Partial<UpdateProgress> = {}): void {
    progress = { ...progress, ...details, phase, message }
    if (listener && !listener.isDestroyed()) listener.send('update:progress', progress)
  }

  function removeStaging(directory: string): void {
    try {
      rmSync(directory, { recursive: true, force: true })
    } catch (error) {
      console.warn('清理临时更新文件失败:', error)
    }
  }

  async function prepare(signal: AbortSignal): Promise<UpdateActionResult> {
    let directory = ''
    try {
      const state = await updateState(true, signal)
      signal.throwIfAborted()
      const manifest = normalizeManifest(manifestFromUpdateState(state), REMOTE_UPDATE_URL)
      if (!state.hasUpdate || !isInstallable(manifest)
        || compareVersions(manifest.version, state.currentVersion) <= 0) {
        throw new Error('当前没有通过完整性校验的可用更新。')
      }

      const appRoot = dirname(process.execPath)
      if (isProtectedAppPath(appRoot)) {
        throw new Error('当前为 Microsoft Store/MSIX 安装，请通过 Microsoft Store 或完整安装包更新。')
      }
      const downloadUrl = validateDownloadUrl(manifest.downloadUrl || '')
      const sha256 = normalizeSha256(manifest.sha256)
      const payloadDir = normalizePayloadDir(manifest.payloadDir)
      if (!downloadUrl || !sha256 || !payloadDir) {
        throw new Error('更新清单缺少必要校验信息。')
      }

      directory = mkdtempSync(join(tmpdir(), 'vocflow-download-'))
      const zipPath = join(directory, 'VocFlow-update.zip')
      const downloadSignal = requestSignal(15 * 60_000, signal)
      let sourceLabel = '正在下载更新包…'
      const onDownload: DownloadProgress = (receivedBytes, totalBytes) => {
        if (!signal.aborted) report('downloading', sourceLabel, { receivedBytes, totalBytes, version: manifest.version })
      }

      let digest: string
      try {
        onDownload(0, null)
        digest = await downloadToFile(downloadUrl, zipPath, downloadSignal, onDownload)
      } catch (error) {
        if (state.source !== 'worker' || downloadSignal.aborted) throw error
        sourceLabel = '正在通过 GitHub 下载更新包…'
        onDownload(0, null)
        const fallback = `https://github.com/${GITHUB_REPOSITORY}/releases/download/v${manifest.version}/VocFlow-${manifest.version}-update.zip`
        digest = await downloadToFile(fallback, zipPath, downloadSignal, onDownload)
      }

      signal.throwIfAborted()
      report('verifying', '正在校验更新包…')
      if (digest !== sha256) throw new Error('更新包 SHA256 校验失败。')

      report('extracting', '正在解压并准备安装…')
      const extractDir = join(directory, 'extracted')
      await unzipBufferToDir(await readFile(zipPath, { signal }), extractDir, signal)

      const payload = resolve(extractDir, payloadDir)
      if (!isPathInside(extractDir, payload)) throw new Error('更新包目录无效。')
      if (packageVersionFromPayload(payload) !== manifest.version) {
        throw new Error('更新包内应用版本与清单不一致。')
      }
      if (!existsSync(join(payload, 'resources', 'app', 'dist-electron', 'main.js'))) {
        throw new Error('更新包缺少应用主进程文件。')
      }
      signal.throwIfAborted()
      prepared = { directory, payload, appRoot }
      report('ready', '更新已准备好，重启后完成安装。')
      return { success: true, message: progress.message }
    } catch (error) {
      if (directory) removeStaging(directory)
      if (signal.aborted) {
        report('cancelled', '已取消更新。')
      } else {
        const message = (error as Error).name === 'TimeoutError'
          ? '下载更新超时，请稍后重试。'
          : (error as Error).message
        report('error', message || '准备更新失败。')
      }
      return { success: false, message: progress.message }
    }
  }

  ipcMain.handle('update:getVersion', () => app.getVersion())

  ipcMain.handle('update:check', async (_event, force?: boolean) => {
    try {
      return await updateState(Boolean(force))
    } catch (error) {
      return {
        currentVersion: app.getVersion(),
        latestVersion: app.getVersion(),
        hasUpdate: false,
        remoteAvailable: false,
        error: (error as Error).message
      }
    }
  })

  ipcMain.handle('update:getProgress', event => {
    listener = event.sender
    return progress
  })

  ipcMain.handle('update:prepare', event => {
    listener = event.sender
    if (preparation) return preparation
    if (prepared || progress.phase === 'installing') return { success: true, message: progress.message }
    controller = new AbortController()
    report('checking', '正在检查更新包…', { version: '', receivedBytes: 0, totalBytes: null })
    preparation = prepare(controller.signal).finally(() => {
      controller = null
      preparation = null
    })
    return preparation
  })

  ipcMain.handle('update:cancel', () => {
    if (progress.phase === 'installing') return { success: false, message: '应用正在重启安装。' }
    if (controller && !controller.signal.aborted) {
      report('cancelling', '正在取消更新…')
      controller.abort()
    } else if (prepared) {
      removeStaging(prepared.directory)
      prepared = null
      report('cancelled', '已取消更新。')
    }
    return { success: true, message: progress.message }
  })

  ipcMain.handle('update:install', async () => {
    if (!prepared || progress.phase !== 'ready') {
      return { success: false, message: '更新包尚未准备好。' }
    }
    report('installing', '正在重启 VocFlow 完成安装…')
    try {
      await launchUpdater(prepared.directory, prepared.payload, prepared.appRoot, basename(process.execPath))
      prepared = null
      setTimeout(() => app.quit(), 900)
      return { success: true, message: progress.message }
    } catch (error) {
      report('ready', `无法启动安装：${(error as Error).message}。请重试。`)
      return { success: false, message: progress.message }
    }
  })

  app.on('before-quit', event => {
    if (progress.phase === 'installing') return
    if (preparation) {
      event.preventDefault()
      if (waitingToQuit) return
      waitingToQuit = true
      controller?.abort()
      void preparation.finally(() => app.quit())
    } else if (prepared) {
      removeStaging(prepared.directory)
      prepared = null
    }
  })
}

