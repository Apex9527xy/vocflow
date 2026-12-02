import { computed, ref } from 'vue'
import type { UpdateProgress } from '../../electron/ipc/update-core'

const progress = ref<UpdateProgress>({
  phase: 'idle', version: '', receivedBytes: 0, totalBytes: null, message: ''
})
const updateMessage = ref('')
const visible = ref(false)
const background = ref(false)
const acting = ref(false)
const idlePhases = new Set<UpdateProgress['phase']>(['idle', 'error', 'cancelled'])
const updateInProgress = computed(() => !idlePhases.has(progress.value.phase))
const canCancel = computed(() => updateInProgress.value && progress.value.phase !== 'cancelling' && progress.value.phase !== 'installing')

function openProgress(): void {
  visible.value = true
  background.value = false
}

function closeProgress(): void {
  if (progress.value.phase === 'installing') return
  visible.value = false
  background.value = updateInProgress.value
}

function listenForUpdateProgress(): () => void {
  let subscribed = true
  let receivedEvent = false
  const unsubscribe = window.cet4Api.onUpdateProgress(value => {
    receivedEvent = true
    progress.value = value
    if (value.phase === 'error' || value.phase === 'cancelled') updateMessage.value = value.message
  })
  void window.cet4Api.getUpdateProgress().then(value => {
    if (subscribed && !receivedEvent) {
      progress.value = value
      if (updateInProgress.value && !visible.value) background.value = true
    }
  }).catch(() => undefined)
  return () => {
    subscribed = false
    unsubscribe()
  }
}

async function prepareUpdate(version: string): Promise<void> {
  openProgress()
  if (updateInProgress.value) return
  progress.value = { phase: 'checking', version, receivedBytes: 0, totalBytes: null, message: '正在检查更新包…' }
  try {
    const result = await window.cet4Api.prepareUpdate()
    if (!result.success && updateInProgress.value && progress.value.phase !== 'cancelling') {
      progress.value = { ...progress.value, phase: 'error', message: result.message }
    }
  } catch {
    progress.value = { ...progress.value, phase: 'error', message: '无法准备更新，请稍后重试。' }
  }
}

async function cancelUpdate(): Promise<void> {
  if (!canCancel.value || acting.value) return
  acting.value = true
  try {
    const result = await window.cet4Api.cancelUpdate()
    if (!result.success) progress.value = { ...progress.value, message: result.message }
  } catch {
    progress.value = { ...progress.value, message: '暂时无法取消更新，请重试。' }
  } finally {
    acting.value = false
  }
}

async function restartToInstall(): Promise<void> {
  if (progress.value.phase !== 'ready' || acting.value) return
  acting.value = true
  try {
    const result = await window.cet4Api.installUpdate()
    if (!result.success) progress.value = { ...progress.value, phase: 'ready', message: result.message }
  } catch {
    progress.value = { ...progress.value, phase: 'ready', message: '无法启动安装，请重试。' }
  } finally {
    acting.value = false
  }
}

export function useUpdateState() {
  return {
    progress, updateMessage, visible, background, acting, updateInProgress, canCancel,
    openProgress, closeProgress, listenForUpdateProgress, prepareUpdate, cancelUpdate, restartToInstall
  }
}
