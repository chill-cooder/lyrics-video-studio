"use client";
import type { BeatAnalysis } from "../hooks/useBeatSync";

// Unchanged audio reuses the exact serialized result, without an expiry.
// Bump this namespace only when intentionally changing the analysis contract.
const DATABASE = "lyrics-audio-analysis-v1";
const memory = new Map<string, { text: string; persisted: boolean }>();
export async function audioFileHash(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("Browser storage unavailable"));
    let settled = false;
    const fail = (error: unknown) => { if (settled) return; settled = true; clearTimeout(timer); reject(error); };
    const timer = setTimeout(() => fail(new Error("Analysis storage did not respond")), 5000);
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("results");
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true; clearTimeout(timer); resolve(request.result);
    };
    request.onerror = () => fail(request.error);
    request.onblocked = () => fail(new Error("Analysis storage blocked by another tab"));
  });
}
function transaction<T>(db: IDBDatabase, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("results", mode), request = operation(tx.objectStore("results"));
    const timer = setTimeout(() => { tx.abort(); reject(new Error("Analysis storage did not respond")); }, 5000);
    tx.oncomplete = () => { clearTimeout(timer); resolve(request.result); };
    tx.onerror = tx.onabort = () => { clearTimeout(timer); reject(tx.error || request.error); };
  });
}
export async function readAudioAnalysis(hash: string): Promise<{ analysis: BeatAnalysis; persisted: boolean } | null> {
  const cached = memory.get(hash);
  if (cached) return { analysis: JSON.parse(cached.text), persisted: cached.persisted };
  let db: IDBDatabase | undefined;
  try {
    db = await database();
    const text: unknown = await transaction(db, "readonly", store => store.get(hash));
    if (typeof text !== "string") return null;
    const analysis = JSON.parse(text) as BeatAnalysis;
    memory.set(hash, { text, persisted: true }); return { analysis, persisted: true };
  } catch { return null; } finally { db?.close(); }
}
export async function storeAudioAnalysis(hash: string, analysis: BeatAnalysis): Promise<boolean> {
  const text = JSON.stringify(analysis); memory.set(hash, { text, persisted: false });
  let db: IDBDatabase | undefined;
  try {
    db = await database();
    await transaction(db, "readwrite", store => store.put(text, hash));
    memory.set(hash, { text, persisted: true }); return true;
  } catch { return false; } finally { db?.close(); }
}
