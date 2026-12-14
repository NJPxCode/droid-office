import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('droidOfficeNative', {
  presenter: { stats: (reset: boolean, plannedMs: number, samples: boolean) => ipcRenderer.invoke('presenter:stats', reset, plannedMs, samples), setHdr: (on: boolean) => ipcRenderer.send('presenter:hdr', on) },
});
