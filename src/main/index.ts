import { app, BrowserWindow, session, shell } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerIpc } from './ipc'

// Throwaway profile for test runs. Must be set before the app is ready.
if (process.env.POE2ECON_USER_DATA) app.setPath('userData', process.env.POE2ECON_USER_DATA)

const screenshotPath = process.env.POE2ECON_SCREENSHOT || null
const SCREENSHOT_FALLBACK_MS = 25_000
const devUrl = process.env.ELECTRON_RENDERER_URL

let mainWindow: BrowserWindow | null = null
let screenshotTaken = false

async function takeScreenshot(): Promise<void> {
  if (!screenshotPath || screenshotTaken) return
  screenshotTaken = true
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const image = await mainWindow.webContents.capturePage()
      await writeFile(screenshotPath, image.toPNG())
      console.log(`[smoke] screenshot written to ${screenshotPath}`)
    }
  } catch (e) {
    console.error(`[smoke] screenshot failed: ${(e as Error).message}`)
    process.exitCode = 1
  }
  app.quit()
}

function isDevOrigin(url: string): boolean {
  if (!devUrl) return false
  try {
    return new URL(url).origin === new URL(devUrl).origin
  } catch {
    return false
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#14110f',
    title: 'poe2-econ',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  win.once('ready-to-show', () => win.show())

  // External https links open in the default browser; the app never opens child windows.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Block in-app navigation away from the app (only the dev server origin is allowed while developing).
  win.webContents.on('will-navigate', (event, url) => {
    if (isDevOrigin(url)) return
    event.preventDefault()
    if (url.startsWith('https://')) void shell.openExternal(url)
  })

  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock && !screenshotPath) {
  app.quit()
} else {
  app.whenReady().then(() => {
    // The app needs no web permissions (camera, geolocation, notifications...).
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    registerIpc({ app, onRendered: () => void takeScreenshot() })
    createWindow()
    if (screenshotPath) setTimeout(() => void takeScreenshot(), SCREENSHOT_FALLBACK_MS)
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
      }
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
