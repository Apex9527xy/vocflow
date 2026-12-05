const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { randomUUID } = require('node:crypto')

const [pid, payload, appRoot, executable, version, attempt] = process.argv.slice(2)
const workspace = __dirname
const extractRoot = path.join(workspace, 'extracted') + path.sep
if (!path.basename(workspace).startsWith('vocflow-download-')
  || !payload || !path.resolve(payload).startsWith(extractRoot)
  || !appRoot || !path.isAbsolute(appRoot)
  || !executable || executable !== path.basename(executable)
  || !/^[a-f\d-]{36}$/i.test(attempt || '')
  || !/^\d+\.\d+\.\d+$/.test(version || '')) {
  throw new Error('Unexpected VocFlow update paths or version')
}
const resources = path.join(appRoot, 'resources')
const source = path.join(payload, 'resources', 'app')
const installed = path.join(resources, 'app')
const staging = path.join(resources, `.app-update-${randomUUID()}`)
const backup = path.join(resources, `.app-backup-${randomUUID()}`)
const exe = path.join(appRoot, executable)
const logFile = path.join(tmpdir(), 'vocflow-update.log')
const marker = name => path.join(workspace, `updater-${attempt}-${name}`)

async function log(message) {
  await fs.appendFile(logFile, `${new Date().toISOString()} ${message}\n`, 'utf8').catch(() => {})
}

async function checkVersion(directory) {
  const metadata = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'))
  if (metadata.version !== version) throw new Error(`Expected app version ${version}, found ${metadata.version}`)
  await fs.access(path.join(directory, 'dist-electron', 'main.js'))
}

async function waitForExit(targetPid) {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    try {
      process.kill(targetPid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') return
      if (error.code !== 'EPERM') throw error
    }
    await delay(250)
  }
  throw new Error('VocFlow did not exit within 90 seconds')
}

async function waitForCommit() {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    try {
      await fs.access(marker('commit'))
      return
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await delay(100)
  }
  throw new Error('VocFlow did not confirm the installation')
}

async function rename(from, to) {
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      await fs.rename(from, to)
      return
    } catch (error) {
      if (!['EACCES', 'EBUSY', 'EPERM'].includes(error.code) || Date.now() >= deadline) throw error
      await delay(250)
    }
  }
}

async function restart() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(exe, [], { cwd: appRoot, env, detached: true, windowsHide: true, stdio: 'ignore' })
  await once(child, 'spawn')
  child.unref()
}

async function apply() {
  let parentExited = false
  let originalMoved = false
  let newInstalled = false
  let stagingCreated = false
  let ready = false
  let committed = false
  try {
    const targetPid = Number(pid)
    if (!Number.isSafeInteger(targetPid) || targetPid <= 0) throw new Error('Invalid target process ID')
    await log(`Preparing VocFlow ${version} for process ${targetPid}`)
    await fs.access(exe)
    await fs.access(path.join(installed, 'package.json'))
    await checkVersion(source)
    await fs.mkdir(staging)
    stagingCreated = true
    await fs.cp(source, staging, { recursive: true, force: false, errorOnExist: true })
    await checkVersion(staging)
    await fs.writeFile(marker('ready'), 'ready', { flag: 'wx' })
    ready = true

    await waitForCommit()
    committed = true
    await waitForExit(targetPid)
    parentExited = true
    await rename(installed, backup)
    originalMoved = true
    await rename(staging, installed)
    newInstalled = true
    await checkVersion(installed)
    await restart()
    await log(`Installed VocFlow ${version} and relaunched ${exe}`)
    await fs.rm(backup, { recursive: true, force: true }).catch(error => log(`Could not remove backup: ${error.message}`))
  } catch (error) {
    await log(`Update failed: ${error.message}`)
    if (!ready) await fs.writeFile(marker('error'), error.message, 'utf8').catch(() => {})
    if (originalMoved) {
      if (newInstalled) await rename(installed, staging)
      await rename(backup, installed)
    }
    if (parentExited) await restart()
    process.exitCode = 1
  } finally {
    if (stagingCreated) await fs.rm(staging, { recursive: true, force: true }).catch(error => log(`Could not remove staging: ${error.message}`))
    if (committed) await fs.rm(workspace, { recursive: true, force: true }).catch(error => log(`Could not remove workspace: ${error.message}`))
  }
}

apply().catch(async error => {
  await log(`Could not restore the previous installation: ${error.message}`)
  process.exitCode = 1
})
