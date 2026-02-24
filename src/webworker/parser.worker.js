import createZstdModule from "./vendor/zstd.js";

let zstd = null;
let zstdInitPromise = null;

async function initZstd() {
  if (zstd) return zstd;
  if (zstdInitPromise) return zstdInitPromise;

  zstdInitPromise = (async () => {
    const mod = await createZstdModule();
    zstd = mod;
    return zstd;
  })();

  return zstdInitPromise;
}

const DB_NAME = "dict-proto";
const DB_VERSION = 1;

const STORE_ENTRIES = "entries";
const STORE_META = "meta";

const OFF_LIMIT_DELTA = 0x40;
const OFF_START = 0x60;
const RECORD_HEADER_SKIP = 8;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
        const entries = db.createObjectStore(STORE_ENTRIES, {
          keyPath: "id",
          autoIncrement: true,
        });
        entries.createIndex("by_title", "title", { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadDictFromIDBAndSet() {
  await initZstd();
  const db = await openDatabase();

  try {
    const tx = db.transaction([STORE_META], "readonly");
    const meta = tx.objectStore(STORE_META);

    const req = meta.get("zstd_dict_v1");
    const row = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });

    await txComplete(tx);

    if (!row?.dict) return { hasDict: false };

    const dictU8 = new Uint8Array(row.dict);

    const dictPtr = zstd._malloc(dictU8.length);
    try {
      zstd.HEAPU8.set(dictU8, dictPtr);
      const ok = zstd._zstd_set_dict(
        dictPtr,
        dictU8.length,
        row.compressionLevel ?? 3,
      );
      if (!ok) throw new Error("zstd_set_dict failed on startup load");
    } finally {
      zstd._free(dictPtr);
    }

    return {
      hasDict: true,
      dictSize: dictU8.length,
      compressionLevel: row.compressionLevel ?? 3,
      createdAt: row.createdAt ?? null,
      trainCount: row.trainCount ?? null,
      dictCapacity: row.dictCapacity ?? null,
    };
  } finally {
    db.close();
  }
}

function prefixRange(prefix) {
  return IDBKeyRange.bound(prefix, prefix + "\uffff", false, false);
}

let activeSearchTx = null;
let activeSearchRequestId = 0;

async function searchTitlesByPrefixAndDecompress({ q, limit = 10, requestId }) {
  await initZstd(); // ensures zstd module exists (dict should already be set in init)

  // Abort any previous search transaction
  try {
    activeSearchTx?.abort();
  } catch {}
  activeSearchTx = null;
  activeSearchRequestId = requestId;

  const db = await openDatabase(); // NOT openDatabaseFresh()
  try {
    // Single readonly transaction for performance
    const tx = db.transaction([STORE_ENTRIES], "readonly");
    activeSearchTx = tx;

    const store = tx.objectStore(STORE_ENTRIES);
    const index = store.index("by_title"); // switch to by_titleNorm if you normalized

    const range = q ? prefixRange(q) : null;
    const req = range ? index.openCursor(range) : index.openCursor();

    const results = [];

    await new Promise((resolve, reject) => {
      req.onsuccess = () => {
        // If a newer request arrived, abort quickly
        if (activeSearchRequestId !== requestId) {
          try {
            tx.abort();
          } catch {}
          return resolve();
        }

        const cursor = req.result;
        if (!cursor) return resolve();

        const row = cursor.value;
        // row shape: { id, title, zstd, zstdSize, rawSize, ... }
        try {
          const compU8 = new Uint8Array(row.zstd);
          const xmlText = zstdDecompressToString(compU8, row.rawSize);

          results.push({
            id: row.id,
            title: row.title,
            xmlText,
          });
        } catch (e) {
          // If one entry fails, you can skip it instead of failing whole search
          results.push({
            id: row.id,
            title: row.title,
            xmlText: `<pre>Decompress error: ${String(e)}</pre>`,
          });
        }

        if (results.length >= limit) return resolve();
        cursor.continue();
      };

      req.onerror = () => reject(req.error);

      // Aborted search is not an error for us
      tx.onabort = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Only return if still the latest request
    if (activeSearchRequestId !== requestId) {
      return { requestId, results: [], aborted: true };
    }

    return { requestId, results, aborted: false };
  } finally {
    activeSearchTx = null;
    db.close();
  }
}
function i32le(u8, off) {
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getInt32(
    off,
    true,
  );
}

async function readAt(file, offset, len) {
  return new Uint8Array(await file.slice(offset, offset + len).arrayBuffer());
}

function u8ToStream(u8) {
  return new ReadableStream({
    start(c) {
      c.enqueue(u8);
      c.close();
    },
  });
}

function decompressDeflateStream(compressedBytes) {
  return u8ToStream(compressedBytes).pipeThrough(
    new DecompressionStream("deflate"),
  );
}

const utf8Decoder = new TextDecoder("utf-8");

const NIKKUD_REGEX = /[\u0591-\u05BD\u05BF\u05C1-\u05C2\u05C4-\u05C5]/g;

function normalizeHebrew(str) {
  return str.replace(/[\u0591-\u05BD\u05BF\u05C1-\u05C2\u05C4-\u05C5]/g, "").normalize("NFC");
}

function extractTitle(entryBytes) {
  const needle = [0x64, 0x3a, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x3d, 0x22]; // d:title="
  outer: for (let i = 0; i <= entryBytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (entryBytes[i + j] !== needle[j]) continue outer;
    }
    const start = i + needle.length;
    let end = start;
    while (end < entryBytes.length && entryBytes[end] !== 0x22) end++;
    if (end >= entryBytes.length) return null;
    return normalizeHebrew(utf8Decoder.decode(entryBytes.subarray(start, end)));
  }
  return null;
}

// -----------------------------
// IndexedDB helpers
// -----------------------------
function deleteDatabase(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () =>
      reject(
        new Error(
          `deleteDatabase(${name}) blocked (close other tabs using it)`,
        ),
      );
  });
}

function openDatabaseFresh() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      const entries = db.createObjectStore(STORE_ENTRIES, {
        keyPath: "id",
        autoIncrement: true,
      });
      entries.createIndex("by_title", "title", { unique: false });

      db.createObjectStore(STORE_META, { keyPath: "key" });
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txComplete(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("transaction aborted"));
  });
}

// -----------------------------
// Streaming frame parser
// -----------------------------
async function* parseLengthPrefixedFrames(readable) {
  const reader = readable.getReader();
  let carry = new Uint8Array(0);

  const concat = (a, b) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    if (value && value.length) {
      carry = carry.length ? concat(carry, value) : value;
    }

    while (carry.length >= 4) {
      const len = i32le(carry, 0);
      if (len <= 0 || len > 50_000_000) return; // likely metadata tail
      if (carry.length < 4 + len) break;

      const entryBytes = carry.subarray(4, 4 + len);
      carry = carry.subarray(4 + len);
      yield entryBytes;
    }
  }
}

// -----------------------------
// Zstd WASM integration
// -----------------------------

function zstdThrowIfError(code) {
  if (zstd._zstd_is_error(code)) {
    const namePtr = zstd._zstd_get_error_name(code);
    throw new Error(`zstd error: ${zstd.UTF8ToString(namePtr)}`);
  }
}

function zstdTrainDict(samplesConcat, sizesU32, dictCapacity = 64 * 1024) {
  const dictPtr = zstd._malloc(dictCapacity);
  const samplesPtr = zstd._malloc(samplesConcat.length);
  const sizesPtr = zstd._malloc(sizesU32.byteLength);

  try {
    zstd.HEAPU8.set(samplesConcat, samplesPtr);
    zstd.HEAPU32.set(sizesU32, sizesPtr >>> 2);

    const trainedSize = zstd._zstd_train_dict(
      dictPtr,
      dictCapacity,
      samplesPtr,
      sizesPtr,
      sizesU32.length,
    );

    if (trainedSize <= 0 || trainedSize > dictCapacity) {
      throw new Error(
        `Dict training failed (trainedSize=${trainedSize}, cap=${dictCapacity})`,
      );
    }

    const dict = new Uint8Array(trainedSize);
    dict.set(zstd.HEAPU8.subarray(dictPtr, dictPtr + trainedSize));
    return dict;
  } finally {
    zstd._free(dictPtr);
    zstd._free(samplesPtr);
    zstd._free(sizesPtr);
  }
}

function zstdCompressAfterDict(srcU8) {
  const srcPtr = zstd._malloc(srcU8.length);
  const dstCap = zstd._ZSTD_compressBound(srcU8.length);
  const dstPtr = zstd._malloc(dstCap);

  try {
    zstd.HEAPU8.set(srcU8, srcPtr);

    const cSize = zstd._zstd_compress(dstPtr, dstCap, srcPtr, srcU8.length);

    if (zstd._zstd_is_error(cSize)) {
      const namePtr = zstd._zstd_get_error_name(cSize);
      throw new Error(`zstd compress failed: ${zstd.UTF8ToString(namePtr)}`);
    }

    const out = new Uint8Array(cSize);
    out.set(zstd.HEAPU8.subarray(dstPtr, dstPtr + cSize));
    return out;
  } finally {
    zstd._free(dstPtr);
    zstd._free(srcPtr);
  }
}

// -----------------------------
// Main ingestion logic
// -----------------------------
async function ingestToIndexedDB(
  file,
  {
    trainCount = 10_000, // 5_000 or 10_000
    dictCapacity = 64 * 1024,
    compressionLevel = 3,
    batchSize = 500,
    maxEntries = Infinity,
  } = {},
) {
  // Prototype behavior: start clean
  await deleteDatabase(DB_NAME);
  const db = await openDatabaseFresh();

  // Parse boundary
  const limBytes = await readAt(file, OFF_LIMIT_DELTA, 4);
  const limit = OFF_LIMIT_DELTA + i32le(limBytes, 0);

  // Collect training subset in memory (title + bytes)
  const trainItems = [];
  const trainSizes = [];
  let trainTotalBytes = 0;

  let dictU8 = null;

  let batch = [];
  let stored = 0;

  const flushBatch = async () => {
    if (!batch.length) return;

    const tx = db.transaction([STORE_ENTRIES], "readwrite");
    const store = tx.objectStore(STORE_ENTRIES);
    for (const row of batch) store.add(row);

    await txComplete(tx);
    batch = [];
  };

  const saveDictToMeta = async (dictBytes) => {
    const tx = db.transaction([STORE_META], "readwrite");
    const meta = tx.objectStore(STORE_META);

    meta.put({
      key: "zstd_dict_v1",
      dict: dictBytes.buffer,
      dictSize: dictBytes.length,
      trainCount,
      dictCapacity,
      compressionLevel,
      createdAt: Date.now(),
    });

    await txComplete(tx);
  };

  self.postMessage({
    type: "status",
    text: `Parsing… collecting ${trainCount.toLocaleString()} training samples (no DB writes yet).`,
  });

  let cursor = OFF_START;

  while (cursor < limit && stored < maxEntries) {
    const szBytes = await readAt(file, cursor, 4);
    const sz = i32le(szBytes, 0);
    cursor += 4;

    if (sz <= 0) {
      throw new Error(
        `Invalid record size sz=${sz} at 0x${(cursor - 4).toString(16)}`,
      );
    }

    const rec = await readAt(file, cursor, sz);
    cursor += sz;

    if (rec.length <= RECORD_HEADER_SKIP) continue;

    const compressed = rec.subarray(RECORD_HEADER_SKIP);
    const decompressedReadable = decompressDeflateStream(compressed);

    for await (const entryBytesView of parseLengthPrefixedFrames(
      decompressedReadable,
    )) {
      const entryBytes = entryBytesView.slice();
      const title = extractTitle(entryBytes) ?? "";

      // Phase 1: collect training items
      if (!dictU8 && trainItems.length < trainCount) {
        trainItems.push({ title, bytes: entryBytes });
        trainSizes.push(entryBytes.length);
        trainTotalBytes += entryBytes.length;

        if (trainItems.length === trainCount) {
          // Train dictionary
          self.postMessage({
            type: "status",
            text: `Training zstd dict (${trainCount.toLocaleString()} samples, ~${Math.round(trainTotalBytes / 1024 / 1024)} MB)…`,
          });

          await initZstd();

          const sizesU32 = new Uint32Array(trainSizes);
          const samplesConcat = new Uint8Array(trainTotalBytes);

          let off = 0;
          for (const it of trainItems) {
            samplesConcat.set(it.bytes, off);
            off += it.bytes.length;
          }

          dictU8 = zstdTrainDict(samplesConcat, sizesU32, dictCapacity);
          await saveDictToMeta(dictU8);

          const dictPtr = zstd._malloc(dictU8.length);
          zstd.HEAPU8.set(dictU8, dictPtr);
          const ok = zstd._zstd_set_dict(
            dictPtr,
            dictU8.length,
            compressionLevel,
          );
          zstd._free(dictPtr);

          if (!ok) throw new Error("zstd_set_dict failed");

          self.postMessage({
            type: "status",
            text: `Dict trained (${dictU8.length.toLocaleString()} bytes). Compressing and storing training subset…`,
          });

          for (const it of trainItems) {
            const compU8 = zstdCompressAfterDict(it.bytes);
            batch.push({
              title: it.title,
              zstd: compU8.buffer,
              zstdSize: compU8.length,
              rawSize: it.bytes.length,
              compressed: true,
            });
            stored++;

            if (batch.length >= batchSize) {
              await flushBatch();
              self.postMessage({ type: "progress", stored });
            }

            if (stored >= maxEntries) break;
          }

          // Free training subset memory
          trainItems.length = 0;
          trainSizes.length = 0;
          trainTotalBytes = 0;

          self.postMessage({
            type: "status",
            text: `Training subset stored. Continuing with remaining entries (compress → store)…`,
          });
        }

        // Important: don’t count these toward `stored` yet; they’re not in DB until after training.
        continue;
      }

      // If maxEntries < trainCount, dict never trains; decide what you want in that case.
      if (!dictU8) {
        // Prototype policy: if dict isn't trained, skip storing.
        // (Alternative: store uncompressed, but you asked for everything compressed.)
        continue;
      }

      // Phase 2b: compress + store all remaining entries
      const compU8 = zstdCompressAfterDict(entryBytes);

      batch.push({
        title,
        zstd: compU8.buffer,
        zstdSize: compU8.length,
        rawSize: entryBytes.length,
        compressed: true,
      });

      stored++;

      if (batch.length >= batchSize) {
        await flushBatch();
        self.postMessage({ type: "progress", stored });
      }

      if (stored >= maxEntries) break;
    }
  }

  await flushBatch();
  db.close();

  return stored;
}

function zstdDecompressToString(compU8, rawSize) {
  // compU8: Uint8Array (compressed frame)
  // rawSize: number (expected decompressed size)

  const srcPtr = zstd._malloc(compU8.length);
  const dstPtr = zstd._malloc(rawSize);

  try {
    zstd.HEAPU8.set(compU8, srcPtr);

    const dSize = zstd._zstd_decompress(dstPtr, rawSize, srcPtr, compU8.length);

    if (zstd._zstd_is_error(dSize)) {
      const namePtr = zstd._zstd_get_error_name(dSize);
      throw new Error(`zstd decompress failed: ${zstd.UTF8ToString(namePtr)}`);
    }

    // dSize should equal rawSize for your stored data, but we trust returned size.
    return utf8Decoder.decode(zstd.HEAPU8.subarray(dstPtr, dstPtr + dSize));
  } finally {
    zstd._free(dstPtr);
    zstd._free(srcPtr);
  }
}

// -----------------------------
// Worker entrypoint
// -----------------------------
self.onmessage = async (ev) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === "init") {
    try {
      const info = await loadDictFromIDBAndSet();
      self.postMessage({ type: "init_done", ...info });
    } catch (e) {
      self.postMessage({ type: "error", error: e?.stack || String(e) });
    }
    return;
  }

  if (msg.type === "search_title_prefix") {
    try {
      const q = String(msg.q ?? "");
      const requestId = Number(msg.requestId ?? 0);

      const out = await searchTitlesByPrefixAndDecompress({
        q,
        limit: msg.limit ?? 10,
        requestId,
      });

      self.postMessage({ type: "search_results", ...out });
    } catch (e) {
      self.postMessage({
        type: "search_results",
        requestId: msg.requestId ?? 0,
        results: [],
        aborted: false,
        error: e?.stack || String(e),
      });
    }
    return;
  }

  if (msg.type === "ingest") {
    try {
      self.postMessage({ type: "status", text: "Clearing DB and ingesting…" });
      const stored = await ingestToIndexedDB(msg.file, {
        trainCount: msg.trainCount ?? 10_000,
        dictCapacity: msg.dictCapacity ?? 100 * 1024,
        compressionLevel: msg.compressionLevel ?? 3,
        batchSize: msg.batchSize ?? 500,
        maxEntries: msg.maxEntries ?? Infinity,
      });
      self.postMessage({ type: "done", stored });
    } catch (e) {
      self.postMessage({ type: "error", error: e?.stack || String(e) });
    }
  }
};
