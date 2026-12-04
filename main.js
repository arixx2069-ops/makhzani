'use strict';

const { app, BrowserWindow, Menu, dialog, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = __dirname;
const ICON_PATH = path.join(APP_DIR, 'icons', 'icon-512.png');

app.setName('Makhzani');

let mainWindow = null;

function windowStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  try {
    const state = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'));
    if (!state || !Number.isFinite(state.width) || !Number.isFinite(state.height)) return null;

    const width = Math.max(390, Math.round(state.width));
    const height = Math.max(560, Math.round(state.height));
    const onScreen = Number.isFinite(state.x) && Number.isFinite(state.y)
      && screen.getAllDisplays().some(({ workArea }) => (
        state.x < workArea.x + workArea.width
        && state.x + width > workArea.x
        && state.y < workArea.y + workArea.height
        && state.y + height > workArea.y
      ));

    return {
      width,
      height,
      x: onScreen ? Math.round(state.x) : undefined,
      y: onScreen ? Math.round(state.y) : undefined,
      isMaximized: Boolean(state.isMaximized)
    };
  } catch (error) {
    return null;
  }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const bounds = mainWindow.getNormalBounds();
    fs.mkdirSync(path.dirname(windowStateFile()), { recursive: true });
    fs.writeFileSync(windowStateFile(), JSON.stringify({
      ...bounds,
      isMaximized: mainWindow.isMaximized()
    }, null, 2));
  } catch (error) {
    /* تجاهل أخطاء حفظ موضع النافذة */
  }
}

function runInPage(script) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.executeJavaScript(script, true).catch(() => {});
}

function showAbout() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'حول مخزني',
    message: 'مخزني — مدير المخزون',
    detail: `الإصدار ${app.getVersion()}\n\nتطبيق عربي لإدارة الأصناف والصور والأسعار، مع حفظ محلي كامل على هذا الجهاز.`,
    buttons: ['حسناً'],
    noLink: true
  });
}

function buildMenu() {
  const template = [
    {
      label: 'ملف',
      submenu: [
        {
          label: 'إضافة صنف جديد',
          accelerator: 'CmdOrCtrl+N',
          click: () => runInPage("document.querySelector('#addBtn').click();")
        },
        {
          label: 'بحث في المخزون',
          accelerator: 'CmdOrCtrl+F',
          click: () => runInPage("document.querySelector('#searchInput').focus();")
        },
        {
          label: 'استيراد أسعار من PDF',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => runInPage("document.querySelector('#pdfBtn').click();")
        },
        {
          label: 'تصدير نسخة احتياطية',
          accelerator: 'CmdOrCtrl+Shift+E',
          click: () => runInPage("document.querySelector('#exportBtn').click();")
        },
        { type: 'separator' },
        { role: 'close', label: 'إغلاق النافذة' },
        { role: 'quit', label: 'خروج' }
      ]
    },
    {
      label: 'تعديل',
      submenu: [
        { role: 'undo', label: 'تراجع' },
        { role: 'redo', label: 'إعادة' },
        { type: 'separator' },
        { role: 'cut', label: 'قص' },
        { role: 'copy', label: 'نسخ' },
        { role: 'paste', label: 'لصق' },
        { role: 'selectAll', label: 'تحديد الكل' }
      ]
    },
    {
      label: 'عرض',
      submenu: [
        { role: 'reload', label: 'إعادة تحميل' },
        { role: 'forceReload', label: 'إعادة تحميل كاملة' },
        { role: 'toggleDevTools', label: 'أدوات المطوّر' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'الحجم الأصلي' },
        { role: 'zoomIn', label: 'تكبير' },
        { role: 'zoomOut', label: 'تصغير' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'ملء الشاشة' }
      ]
    },
    {
      label: 'مساعدة',
      submenu: [
        { label: 'حول مخزني', click: showAbout }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const saved = loadWindowState();

  mainWindow = new BrowserWindow({
    width: saved ? saved.width : 1280,
    height: saved ? saved.height : 860,
    x: saved ? saved.x : undefined,
    y: saved ? saved.y : undefined,
    minWidth: 390,
    minHeight: 560,
    title: 'مخزني — مدير المخزون',
    backgroundColor: '#f5f2ea',
    icon: ICON_PATH,
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(APP_DIR, 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (saved && saved.isMaximized) mainWindow.maximize();
    mainWindow.show();
  });

  mainWindow.on('close', saveWindowState);
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) event.preventDefault();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    buildMenu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
