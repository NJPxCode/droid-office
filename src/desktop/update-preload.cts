import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('droidUpdate', {
  act: (action: string) => ipcRenderer.send('update:action', action),
  height: (px: number) => ipcRenderer.send('update:height', px),
  onView: (fn: (view: unknown) => void) => void ipcRenderer.on('update:view', (_e, view) => fn(view)),
});
