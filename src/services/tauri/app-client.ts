import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow, type Theme } from '@tauri-apps/api/window'

export type AppInitializationSnapshot = {
  appInitializing: boolean
}

type TextDownload = {
  filename: `clockalong-${string}.${'json' | 'txt'}`
  contents: string
}

export const app = {
  getInitializationState: () => invoke<AppInitializationSnapshot>('app_get_initialization_state'),
  readLogFile: () => invoke<string>('app_read_log_file'),
  clearLogFile: () => invoke<void>('app_clear_log_file'),
  saveDownload,
  setWindowTheme: (theme: Theme) => (isTauri() ? getCurrentWindow().setTheme(theme) : Promise.resolve()),
  showWindow: () => (isTauri() ? getCurrentWindow().show() : Promise.resolve()),
}

async function saveDownload(download: TextDownload) {
  const { filename, contents } = download
  if (isTauri()) return invoke<string>('app_save_download', { filename, contents })

  const type = filename.endsWith('.json') ? 'application/json' : 'text/plain'
  const blob = new Blob([contents], { type: `${type};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')

  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
