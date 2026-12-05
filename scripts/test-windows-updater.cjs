const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

async function waitFor(predicate, description) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(50)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

function hasExited(pid) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error.code === 'ESRCH') return true
    throw error
  }
}

async function launchAndExit([workspace, payload, appRoot, executable, attempt]) {
  const script = path.join(workspace, 'apply-update.cjs')
  const helper = spawn(path.join(appRoot, executable), [
    '--preserve-symlinks-main', script, String(process.pid), payload, appRoot, executable, '2.0.0', attempt
  ], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  })
  await once(helper, 'spawn')
  const ready = path.join(workspace, `updater-${attempt}-ready`)
  await waitFor(() => fs.existsSync(ready), 'the updater to stage the new app')
  const installed = path.join(appRoot, 'resources', 'app', 'package.json')
  assert.equal(JSON.parse(fs.readFileSync(installed, 'utf8')).version, '1.0.0')
  fs.writeFileSync(path.join(workspace, `updater-${attempt}-commit`), 'install')
  helper.unref()
}

function createApp(directory, version, script) {
  const main = 'dist-electron/main.js'
  fs.mkdirSync(path.join(directory, 'dist-electron'), { recursive: true })
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'vocflow-updater-fixture', version, main }))
  fs.writeFileSync(path.join(directory, main), script)
}

async function test() {
  assert.equal(process.platform, 'win32')
  const runtime = process.argv[2] ? path.resolve(process.argv[2]) : require('electron')
  const runtimeRoot = path.dirname(runtime)
  const executable = path.basename(runtime)
  const temp = fs.mkdtempSync(path.join(path.resolve('.'), '.tmp-win-updater-test-'))
  const appRoot = path.join(temp, 'install with spaces')
  const started = path.join(temp, 'app-started')
  const workspace = fs.mkdtempSync(path.join(tmpdir(), 'vocflow-download-'))
  try {
    const bundledApp = path.join(runtimeRoot, 'resources', 'app')
    fs.cpSync(runtimeRoot, appRoot, { recursive: true, filter: file => file !== bundledApp })
    const installed = path.join(appRoot, 'resources', 'app')
    const payload = path.join(workspace, 'extracted', 'payload')
    createApp(installed, '1.0.0', 'require("electron").app.quit()')
    const userData = path.join(temp, 'user-data')
    fs.mkdirSync(userData)
    createApp(path.join(payload, 'resources', 'app'), '2.0.0', `
      const { app } = require('electron')
      app.setPath('userData', ${JSON.stringify(userData)})
      app.whenReady().then(() => {
        const fs = require('node:fs')
        const marker = ${JSON.stringify(started)}
        fs.writeFileSync(marker + '.tmp', JSON.stringify({ version: app.getVersion(), pid: process.pid }))
        fs.renameSync(marker + '.tmp', marker)
        app.quit()
      })
    `)
    const updater = process.argv[2]
      ? path.join(bundledApp, 'resources', 'apply-update.cjs')
      : path.join(__dirname, '..', 'resources', 'apply-update.cjs')
    fs.copyFileSync(updater, path.join(workspace, 'apply-update.cjs'))
    const parent = spawn(process.execPath, [
      __filename, '--launch', workspace, payload, appRoot, executable, randomUUID()
    ], { env: { ...process.env, TEMP: temp, TMP: temp }, stdio: 'inherit', windowsHide: true })
    const [exitCode] = await once(parent, 'exit')
    assert.equal(exitCode, 0)
    await waitFor(() => fs.existsSync(started), 'the replacement app to start')
    const relaunched = JSON.parse(fs.readFileSync(started, 'utf8'))
    assert.equal(relaunched.version, '2.0.0')
    assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version, '2.0.0')
    await waitFor(() => hasExited(relaunched.pid), 'the replacement app to exit')
    await waitFor(() => !fs.existsSync(workspace), 'the updater to finish cleanup')
    console.log('Windows update replaced the original app directory and restarted the executable at version 2.0.0.')
  } finally {
    for (const directory of [workspace, temp]) {
      await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
    }
  }
}

const action = process.argv[2] === '--launch' ? launchAndExit(process.argv.slice(3)) : test()
action.catch(error => {
  console.error(error)
  process.exit(1)
})
