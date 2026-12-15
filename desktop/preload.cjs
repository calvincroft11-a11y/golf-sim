// Exposes the setup/offline actions to the app's own local pages only — never to the hub site.
const { contextBridge, ipcRenderer } = require("electron");

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("golfDesktop", {
    setUrl: (url) => ipcRenderer.invoke("golfsim:set-url", url),
    retry: () => ipcRenderer.invoke("golfsim:retry"),
    setup: () => ipcRenderer.invoke("golfsim:setup"),
  });
}
