<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useUpdateState } from '../composables/useUpdateState'

const {
  progress, visible, background, acting, updateInProgress, canCancel,
  openProgress, closeProgress, listenForUpdateProgress, cancelUpdate, restartToInstall
} = useUpdateState()
const dialog = ref<HTMLDialogElement | null>(null)
const percent = computed(() => {
  if (progress.value.phase === 'ready' || progress.value.phase === 'installing') return 100
  if (progress.value.phase !== 'downloading' || !progress.value.totalBytes) return null
  return Math.min(100, Math.floor(progress.value.receivedBytes * 100 / progress.value.totalBytes))
})
const ready = computed(() => progress.value.phase === 'ready')
const installing = computed(() => progress.value.phase === 'installing')
const shortStatus = computed(() => {
  if (ready.value) return '更新已就绪'
  if (progress.value.phase === 'error') return '更新失败'
  if (progress.value.phase === 'cancelled') return '已取消更新'
  return percent.value === null ? '更新进行中' : `更新 ${percent.value}%`
})

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

let unsubscribe = () => {}
onMounted(() => { unsubscribe = listenForUpdateProgress() })
onUnmounted(() => unsubscribe())
watch(visible, shown => {
  if (shown && !dialog.value?.open) dialog.value?.showModal()
  if (!shown && dialog.value?.open) dialog.value.close()
}, { flush: 'post' })
</script>

<template>
  <button v-if="background" class="update-indicator" type="button" @click="openProgress">
    {{ shortStatus }} · 查看
  </button>

  <dialog ref="dialog" class="update-dialog" aria-labelledby="update-heading" aria-describedby="update-status" @cancel.prevent="closeProgress">
    <div class="update-content">
      <h2 id="update-heading">软件更新 <span v-if="progress.version">v{{ progress.version }}</span></h2>
      <p id="update-status" role="status">{{ progress.message }}</p>

      <div v-if="updateInProgress" class="update-meter">
        <progress v-if="percent !== null" :value="percent" max="100" aria-label="更新进度" />
        <progress v-else aria-label="更新进度" />
        <div v-if="progress.phase === 'downloading'" class="update-metrics">
          <span>{{ formatBytes(progress.receivedBytes) }}<template v-if="progress.totalBytes"> / {{ formatBytes(progress.totalBytes) }}</template></span>
          <span v-if="percent !== null">{{ percent }}%</span>
        </div>
      </div>

      <div class="update-actions">
        <button v-if="canCancel" type="button" class="update-secondary" :disabled="acting" @click="cancelUpdate">取消更新</button>
        <button v-if="updateInProgress && !installing" type="button" class="update-secondary" @click="closeProgress">
          {{ ready ? '稍后安装' : '转到后台' }}
        </button>
        <button v-if="ready" type="button" class="update-primary" :disabled="acting" @click="restartToInstall">重启并安装</button>
        <button v-if="!updateInProgress" type="button" class="update-primary" @click="closeProgress">关闭</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.update-dialog {
  width: min(430px, calc(100vw - 36px));
  max-width: none;
  padding: 0;
  margin: auto;
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-lg);
  color: var(--text-primary);
  background: var(--bg-card);
  box-shadow: var(--shadow-lg);
}
.update-dialog::backdrop { background: rgb(36 28 20 / 43%); }
.update-content { padding: 24px; }
.update-content h2 { display: flex; align-items: baseline; gap: 12px; font-size: 20px; }
.update-content h2 span, .update-metrics { color: var(--text-muted); font-family: var(--font-mono); font-size: 12px; }
.update-content p { margin-top: 10px; color: var(--text-secondary); line-height: 1.6; overflow-wrap: anywhere; }
.update-meter { margin-top: 18px; }
.update-meter progress { display: block; width: 100%; height: 10px; accent-color: var(--accent); }
.update-metrics { display: flex; justify-content: space-between; margin-top: 8px; }
.update-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 20px; }
.update-actions button, .update-indicator { min-height: 34px; padding: 7px 12px; border-radius: var(--radius-sm); font-size: 13px; }
.update-secondary, .update-indicator { border: 1px solid var(--glass-border); color: var(--text-primary); background: var(--bg-secondary); }
.update-primary { color: #fff; background: var(--accent-dim); }
.update-indicator { position: fixed; top: 46px; right: 18px; z-index: 299999; box-shadow: var(--shadow-lg); }
.update-actions button:disabled { opacity: .55; }
</style>
