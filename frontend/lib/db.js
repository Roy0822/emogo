// Local SQLite store. Every record is saved here first (so nothing is lost when
// offline) and marked synced=1 once the backend has accepted it.
import * as SQLite from "expo-sqlite";
import * as Crypto from "expo-crypto";

let dbPromise = null;

export function getDb() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync("emogo.db");
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS sentiments (
          client_id TEXT PRIMARY KEY, score INTEGER NOT NULL, recorded_at TEXT NOT NULL,
          latitude REAL, longitude REAL, synced INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS gps (
          client_id TEXT PRIMARY KEY, latitude REAL NOT NULL, longitude REAL NOT NULL,
          accuracy REAL, source TEXT NOT NULL, recorded_at TEXT NOT NULL,
          synced INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS vlogs (
          client_id TEXT PRIMARY KEY, uri TEXT NOT NULL, recorded_at TEXT NOT NULL,
          latitude REAL, longitude REAL, synced INTEGER NOT NULL DEFAULT 0);
      `);
      return db;
    })();
  }
  return dbPromise;
}

export const newId = () => Crypto.randomUUID();

export async function getDeviceId() {
  const db = await getDb();
  const row = await db.getFirstAsync("SELECT value FROM kv WHERE key = 'device_id'");
  if (row) return row.value;
  const id = newId();
  await db.runAsync("INSERT INTO kv (key, value) VALUES ('device_id', ?)", id);
  return id;
}

export async function addSentiment({ client_id, score, recorded_at, latitude, longitude }) {
  const db = await getDb();
  await db.runAsync(
    "INSERT INTO sentiments (client_id, score, recorded_at, latitude, longitude) VALUES (?, ?, ?, ?, ?)",
    client_id, score, recorded_at, latitude ?? null, longitude ?? null
  );
}

export async function addGps({ client_id, latitude, longitude, accuracy, source, recorded_at }) {
  const db = await getDb();
  await db.runAsync(
    "INSERT INTO gps (client_id, latitude, longitude, accuracy, source, recorded_at) VALUES (?, ?, ?, ?, ?, ?)",
    client_id, latitude, longitude, accuracy ?? null, source, recorded_at
  );
}

export async function addVlog({ client_id, uri, recorded_at, latitude, longitude }) {
  const db = await getDb();
  await db.runAsync(
    "INSERT INTO vlogs (client_id, uri, recorded_at, latitude, longitude) VALUES (?, ?, ?, ?, ?)",
    client_id, uri, recorded_at, latitude ?? null, longitude ?? null
  );
}

export async function pending(table) {
  const db = await getDb();
  return db.getAllAsync(`SELECT * FROM ${table} WHERE synced = 0 ORDER BY recorded_at`);
}

export async function markSynced(table, client_id) {
  const db = await getDb();
  await db.runAsync(`UPDATE ${table} SET synced = 1 WHERE client_id = ?`, client_id);
}

export async function recentHistory(limit = 50) {
  const db = await getDb();
  return db.getAllAsync(
    `SELECT 'sentiment' AS kind, client_id, recorded_at, synced, score AS detail FROM sentiments
     UNION ALL SELECT 'vlog', client_id, recorded_at, synced, NULL FROM vlogs
     UNION ALL SELECT 'gps', client_id, recorded_at, synced,
       printf('%.4f, %.4f', latitude, longitude) FROM gps
     ORDER BY recorded_at DESC LIMIT ?`,
    limit
  );
}

export async function counts() {
  const db = await getDb();
  const out = {};
  for (const t of ["sentiments", "vlogs", "gps"]) {
    out[t] = await db.getFirstAsync(
      `SELECT COUNT(*) AS total, COALESCE(SUM(synced = 0), 0) AS pending FROM ${t}`
    );
  }
  return out;
}
