<script setup lang="ts">
import AppLayout from './components/layout/AppLayout.vue'
import GlobalWordLookup from './components/GlobalWordLookup.vue'
import GlobalSentenceLookup from './components/GlobalSentenceLookup.vue'
import AppNotifications from './components/AppNotifications.vue'
import AppUpdateProgress from './components/AppUpdateProgress.vue'

const desktop = !__VOCFLOW_MOBILE__
</script>

<template>
  <AppLayout>
    <router-view />
  </AppLayout>
  <GlobalWordLookup />
  <GlobalSentenceLookup />
  <AppNotifications />
  <AppUpdateProgress v-if="desktop" />
</template>
