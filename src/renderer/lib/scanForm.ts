import { loadScanForm, saveScanForm, type KeyValueStore, type ScanForm } from '../../shared/scanForm'

// Even reading window.localStorage can throw (blocked storage), so it is only touched inside the guarded calls of the shared module.
const storage: KeyValueStore = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key)
}

/** The New scan form as it was left last time. */
export const readScanForm = () => loadScanForm(storage)
export const writeScanForm = (form: ScanForm) => saveScanForm(storage, form)
