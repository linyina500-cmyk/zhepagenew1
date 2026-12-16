import { archiveBytes, archiveEntries, archiveSha256 } from "./fontArchive";

const database = "zhepage-fonts";

function openFonts() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function importLocalFonts(file: File) {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) {
    throw new Error("当前浏览器不支持本机字体存储，请使用 Chrome 打开正式站。");
  }
  const mismatch = "请直接选择与当前版本配套的折页字体包 ZIP，无需解压。";
  if (file.size !== archiveBytes) throw new Error(mismatch);
  const bytes = await file.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, value => value.toString(16).padStart(2, "0")).join("") !== archiveSha256) {
    throw new Error(mismatch);
  }
  // The ZIP is stored uncompressed. Read only verified byte ranges, never
  // execute or extract archive paths, and do not request any remote assets.
  try {
    const db = await openFonts();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("files", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        const files = tx.objectStore("files");
        files.clear();
        for (const [name, start, length] of archiveEntries) {
          files.put(bytes.slice(start, start + length), "/fonts/" + name);
        }
      });
      localStorage.setItem(database, archiveSha256);
    } finally {
      db.close();
    }
  } catch {
    throw new Error("浏览器无法保存字体包，请检查站点存储权限和可用空间。");
  }
}

export async function localPosterFont(path: string) {
  try {
    if (localStorage.getItem(database) !== archiveSha256) return;
    const db = await openFonts();
    try {
      const bytes = await new Promise<ArrayBuffer | undefined>((resolve, reject) => {
        const request = db.transaction("files").objectStore("files").get(path);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (bytes) return new Response(bytes, { headers: { "Content-Type": "font/woff2" } });
    } finally {
      db.close();
    }
  } catch {
    // Site storage may be disabled. The regular per-file fetch still works.
    return;
  }
}
