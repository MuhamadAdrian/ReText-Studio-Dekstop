const database = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("retext-fonts", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("fonts");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function register(name: string, bytes: ArrayBuffer) {
  const font = await new FontFace(name, bytes).load();
  document.fonts.add(font);
}
export const localFonts = database.then(
  (db) =>
    new Promise<string[]>((resolve, reject) => {
      const store = db.transaction("fonts").objectStore("fonts"),
        cursor = store.openCursor();
      const loads: Promise<string>[] = [];
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) {
          Promise.all(loads).then(resolve, reject);
          return;
        }
        const name = String(c.key);
        loads.push(register(name, c.value).then(() => name));
        c.continue();
      };
      cursor.onerror = () => reject(cursor.error);
    }),
);
export async function importFont(file: File) {
  if (!/\.(ttf|otf)$/i.test(file.name)) throw Error("Pilih font TTF atau OTF.");
  const name = file.name.replace(/\.[^.]+$/, ""),
    bytes = await file.arrayBuffer();
  await register(name, bytes);
  const db = await database;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("fonts", "readwrite");
    tx.objectStore("fonts").put(bytes, name);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  return name;
}
