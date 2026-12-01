<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { playWordPronunciation, stopWordPronunciation, type PronunciationAccent } from '../../composables/useWordPronunciation'

const props = defineProps<{
  word: string
  phonetic: string
  meaning: string
  example: string
}>()

const isFlipped = ref(false)
const playingAccent = ref<'' | PronunciationAccent>('')
const audioNotice = ref('')
let playbackId = 0
let noticeTimer: number | undefined

function flip() {
  isFlipped.value = !isFlipped.value
}

async function speak(accent: PronunciationAccent = 'us') {
  const id = ++playbackId
  window.clearTimeout(noticeTimer)
  audioNotice.value = ''
  if (playingAccent.value === accent) {
    stopWordPronunciation()
    playingAccent.value = ''
    return
  }
  playingAccent.value = accent
  try {
    await playWordPronunciation(props.word, accent)
  } catch (error) {
    if (id !== playbackId) return
    audioNotice.value = (error as Error).message || '发音播放失败'
    noticeTimer = window.setTimeout(() => { audioNotice.value = '' }, 2400)
  } finally {
    if (id === playbackId) playingAccent.value = ''
  }
}

function resetCard() {
  playbackId += 1
  if (playingAccent.value) stopWordPronunciation()
  playingAccent.value = ''
  audioNotice.value = ''
  window.clearTimeout(noticeTimer)
  isFlipped.value = false
}

watch(() => props.word, resetCard)
onBeforeUnmount(resetCard)

defineExpose({ flip, speak })
</script>

<template>
  <div class="word-card" @click="flip">
    <div v-if="!isFlipped" class="card-face">
      <div class="word-display">{{ word }}</div>
      <div class="phonetic-display">{{ phonetic }}</div>
      <div class="word-audio-actions">
        <button class="speak-btn" :class="{ playing: playingAccent === 'us' }" @click.stop="speak('us')" title="美式发音">🔊 美</button>
        <button class="speak-btn" :class="{ playing: playingAccent === 'uk' }" @click.stop="speak('uk')" title="英式发音">🔊 英</button>
      </div>
      <div v-if="audioNotice" class="audio-notice">{{ audioNotice }}</div>
      <div class="flip-hint">点击翻转 · 空格键</div>
    </div>
    <div v-else class="card-face">
      <div class="word-display small">{{ word }}</div>
      <div class="meaning-display">{{ meaning || '暂无释义，请在查词中补充' }}</div>
      <div v-if="example" class="example-display">{{ example }}</div>
    </div>
  </div>
</template>

<style scoped>
.word-card {
  display: grid;
  width: 100%;
  max-width: 480px;
  min-height: 270px;
  cursor: pointer;
  margin: 0 auto;
}

.card-face {
  position: relative;
  min-width: 0;
  border-radius: var(--radius-xl);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: var(--bg-card);
  border: 1px solid var(--glass-border);
  padding: 32px clamp(16px, 5vw, 32px);
  overflow-wrap: anywhere;
  box-shadow: var(--shadow-lg);
}

.card-face::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--gradient-card);
  pointer-events: none;
}

.word-display {
  font-size: 46px;
  font-family: var(--font-display);
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: 0.5px;
  margin-bottom: 10px;
  position: relative;
  z-index: 1;
}

.word-display.small {
  font-size: 24px;
  margin-bottom: 18px;
  color: var(--text-secondary);
  font-weight: 400;
}

.phonetic-display {
  font-size: 15px;
  color: var(--text-muted);
  font-family: var(--font-mono);
  position: relative;
  z-index: 1;
}

.meaning-display {
  font-size: 22px;
  color: var(--accent);
  text-align: center;
  margin-bottom: 16px;
  font-weight: 500;
  position: relative;
  z-index: 1;
}

.example-display {
  font-size: 13px;
  color: var(--text-secondary);
  text-align: center;
  font-style: italic;
  max-width: 360px;
  line-height: 1.6;
  position: relative;
  z-index: 1;
}

.flip-hint {
  position: absolute;
  bottom: 14px;
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.5px;
  opacity: 0.6;
}

.speak-btn {
  padding: 6px 14px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  background: rgba(217, 119, 6, 0.08);
  color: var(--accent);
  margin-bottom: 6px;
  position: relative;
  z-index: 1;
  letter-spacing: 0.5px;
}

.word-audio-actions { display:flex; gap:6px; position:relative; z-index:2; }
.speak-btn.playing { animation: word-audio-pulse .7s ease-in-out infinite alternate; background: rgba(217,119,6,.18); }
.audio-notice { position:relative; z-index:2; margin:4px 0; color:#9a3412; font-size:10px; }
@keyframes word-audio-pulse { to { transform: scale(1.07); opacity:.72; } }
.speak-btn:hover {
  background: rgba(217, 119, 6, 0.15);
}
</style>
