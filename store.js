/**
 * store.js - Shared IndexedDB helper.
 *
 * The background service worker saves the captured slices here and the
 * result page reads them back. This avoids sending tens of megabytes of
 * base64 through chrome.runtime messaging (which has a size limit) and
 * survives the service worker being shut down.
 *
 * Works in both a service worker (importScripts) and a normal page.
 */

const FPStore = (function () {

    const DB_NAME = 'fullpage-screenshot';
    const STORE = 'captures';
    const KEY = 'last';

    function openDb() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    async function run(mode, fn) {
        const db = await openDb();
        try {
            return await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE, mode);
                const request = fn(tx.objectStore(STORE));
                tx.oncomplete = () => resolve(request ? request.result : undefined);
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error);
            });
        } finally {
            db.close();
        }
    }

    return {
        save: capture => run('readwrite', s => s.put(capture, KEY)),
        load: () => run('readonly', s => s.get(KEY)),
        clear: () => run('readwrite', s => s.delete(KEY))
    };

})();
