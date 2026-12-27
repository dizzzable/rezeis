// Drafts are deliberately private to this administrator and browser origin.
// A private browsing quota / blocked database must not disable live editing.
export type LocalDraft = { id: string; name: string; savedAt: number; data: string }
export const MAX_DRAFTS = 6

export function editLocalDrafts(
  owner: string,
  change?: (stored: LocalDraft[]) => LocalDraft[],
): Promise<LocalDraft[]> {
  return new Promise((resolve, reject) => {
    if (!owner || typeof indexedDB === 'undefined') return reject(Error('unavailable'))
    const open = indexedDB.open('rezeis-appearance', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('drafts')
    open.onerror = open.onblocked = () => reject(Error('unavailable'))
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('drafts', change ? 'readwrite' : 'readonly')
        const store = tx.objectStore('drafts')
        const read = store.get(owner)
        let result: LocalDraft[] = []
        tx.oncomplete = () => resolve(result)
        tx.onerror = tx.onabort = () => reject(Error('storage'))
        read.onsuccess = () => {
          const drafts = Array.isArray(read.result)
            ? (read.result
                .slice(0, MAX_DRAFTS)
                .filter(
                  (d) =>
                    d &&
                    typeof d.id === 'string' &&
                    typeof d.name === 'string' &&
                    Number.isFinite(d.savedAt) &&
                    typeof d.data === 'string',
                ) as LocalDraft[])
            : []
          result = change ? change(drafts) : drafts
          if (result.length > MAX_DRAFTS) {
            tx.abort()
            return
          }
          if (change) store.put(result, owner)
        }
      } catch {
        reject(Error('unavailable'))
      } finally {
        db.close()
      }
    }
  })
}
