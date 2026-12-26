import { contextBridge, ipcRenderer } from 'electron';

/** All a page of the hub can ask of the app. */
contextBridge.exposeInMainWorld('landhub', {
  pickFolder: (): Promise<string | undefined> => ipcRenderer.invoke('pick-folder'),
});
