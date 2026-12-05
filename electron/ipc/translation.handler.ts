import type { IpcMain } from 'electron'
import { net } from 'electron'
import { translateSentences } from '../../src/lib/sentenceTranslation'

export function registerTranslationHandlers(ipcMain: IpcMain): void {
  ipcMain.handle('sentence:translate', (_event, sentences: string[]) =>
    translateSentences(sentences, (url, options) => net.fetch(url, options)))
}
