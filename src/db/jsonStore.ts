import fs from 'fs';
import path from 'path';

// Data store. All lessons, quizzes, codes, users and student-lesson access
// records are served from an in-memory cache and saved to SQLite row by row
// (see STORAGE below). The `jsonDb` name is kept so callers didn't change.

export interface DbDeviceSession {
  deviceId: string;
  sessionToken: string;
  sessionExpiresAt: string;
}

export interface DbUser {
  id: string;
  googleId?: string;
  name: string;
  email: string;
  picture?: string;
  phone?: string;
  guardianPhone?: string;
  school?: string;
  role: 'student' | 'admin';
  gradeLevel?: '2nd_sec' | '3rd_sec' | null;
  createdAt: string;
  blocked?: boolean;
  /** Stable browser/device identifier used for the extra device-ban layer. */
  deviceId?: string | null;
  /** Token that must match the one in the student's JWT cookie.
   *  Cleared on logout so the student can log in again from any device. */
  activeSessionToken?: string | null;
  /** ISO timestamp when the current session expires (mirrors JWT expiry).
   *  A session past this date is treated as expired and allows a new login. */
  sessionExpiresAt?: string | null;
  /** Maximum number of simultaneous devices allowed for this student (default: 1). */
  maxDevices?: number;
  /** Active per-device sessions supporting 1..N allowed devices. */
  deviceSessions?: DbDeviceSession[];
  /** All device IDs ever associated with this student (for block/unblock cleanup). */
  knownDeviceIds?: string[];
}

export interface DbLesson {
  id: string;
  title: string;
  gradeLevel: '2nd_sec' | '3rd_sec';
  platform: 'youtube' | 'vimeo' | 'bunny';
  videoUrl: string;
  thumbnailUrl?: string | null;
  /** Optional Bunny playback segment to skip for students and teacher previews. */
  skipFromSeconds?: number | null;
  skipToSeconds?: number | null;
  isFree: boolean;
  isHidden: boolean;
  createdAt: string;
}

export interface DbQuiz {
  id: string;
  lessonId: string;
  questions: any[];
  examDurationMinutes?: number; // 0 or undefined = no time limit
  createdAt: string;
  updatedAt?: string;
}

export interface DbCode {
  id: string;
  codeString: string;
  isUsed: boolean;
  usedBy?: string | null;
  /** When the code was redeemed. */
  usedAt?: string;
  lessonId?: string; // which exam/lesson this code unlocks
  /** Promo codes unlock a snapshot of the student's current lessons. */
  kind?: 'lesson' | 'promo' | 'multi';
  /** Exact lesson IDs unlocked by a multi-lesson code. */
  lessonIds?: string[];
  /** Groups the codes created in one multi-code batch. */
  batchId?: string;
  /** Calendar date (YYYY-MM-DD) on which a promo code expires. */
  expiresAt?: string | null;
  /** A used promo code can stop opening newly-created lessons without revoking existing access. */
  isPaused?: boolean;
  createdAt: string;
}

export interface DbStudentLessonAccess {
  userId: string;
  lessonId: string;
  unlockedAt: string;
  quizPassed: boolean;
  quizExempt: boolean;
  // Persist the student's latest quiz attempt so the result can be shown
  // again whenever they revisit the lesson, not just right after submitting.
  quizScore?: number;
  quizTotal?: number;
  quizResults?: Array<{ question: string; image?: string | null; options?: string[] | null; studentAnswer: string | null; correctAnswer: string; isCorrect: boolean }>;
  quizSubmittedAt?: string;
  // Minutes the student spent on the lesson viewing page (incremented by heartbeat)
  viewingMinutes?: number;
  // Kept for backwards compatibility with older records. Access is now
  // permanent after code activation, so a failed attempt does not lock the lesson.
  lessonLocked?: boolean;
  // How many times the student has attempted the quiz
  quizAttempts?: number;
  // When the current timed exam attempt started (cleared on submit).
  quizStartedAt?: string | null;
}

export interface DbQuizSubmission {
  id: string;
  userId: string;
  lessonId: string;
  score: number;
  total: number;
  passed: boolean;
  submittedAt: string;
  results: Array<{
    question: string;
    image?: string | null;
    options?: string[] | null;
    /** Why the correct answer is correct (shown to the student after submitting). */
    explanation?: string | null;
    studentAnswer: string | null;
    correctAnswer: string;
    isCorrect: boolean;
  }>;
}

// A homework is a PDF the teacher publishes for a lesson, plus a bubble-sheet
// answer key (one letter per question number). Students solve the PDF on
// paper, then pick their answer per question number on the platform.
export interface DbHomework {
  id: string;
  title: string;
  gradeLevel: '2nd_sec' | '3rd_sec';
  lessonId?: string; // kept optional for old records
  pdfUrl: string;
  pdfFileName: string;
  numQuestions: number;
  answerKey: string[]; // e.g. ['A', 'C', 'B', ...], one entry per question
  createdAt: string;
}

export interface DbHomeworkSubmission {
  id: string;
  userId: string;
  homeworkId: string;
  lessonId?: string; // optional — kept for old records
  answers: string[];
  score: number;
  total: number;
  createdAt: string;
}

// A manually graded exam entered by the teacher. The maximum can be 20 or 60.
export interface DbManualExamGrade {
  id: string;
  studentId: string;
  examName: string;
  gradeType?: 'exam' | 'quiz';
  score: number;
  maxScore: 10 | 20 | 60;
  percentage: number;
  confirmed: boolean;
  createdAt: string;
  confirmedAt?: string;
}

export interface DbSettings {
  id: string; // always 'main'
  teacherPasswordHash?: string;
  /** Random token embedded in the teacher JWT and stored here.
   *  Cleared on logout so stolen cookies are invalidated server-side. */
  activeTeacherToken?: string | null;
  /** Device identifiers that may not authenticate, even if their old account is deleted. */
  blockedDeviceIds?: string[];
  /** Maximum total size in MB allowed for teacher-uploaded files. Default: 500. */
  filesStorageLimitMB?: number;
  /** Secret token used to authenticate the public /api/public/students endpoint. */
  apiKey?: string;
}

// A file the teacher uploads for students to download.
export interface DbFile {
  id: string;
  title: string;
  fileName: string;
  fileUrl: string;
  fileSize?: number;
  gradeLevel: '2nd_sec' | '3rd_sec' | 'all';
  uploadedAt: string;
}

interface DBShape {
  users: DbUser[];
  lessons: DbLesson[];
  quizzes: DbQuiz[];
  quizSubmissions: DbQuizSubmission[];
  codes: DbCode[];
  studentLessonAccess: DbStudentLessonAccess[];
  homeworks: DbHomework[];
  homeworkSubmissions: DbHomeworkSubmission[];
  manualExamGrades: DbManualExamGrade[];
  settings: DbSettings[];
  files: DbFile[];
}

// Allow overriding the data directory via env var so it can be pointed at a
// mounted persistent volume (e.g. Railway) regardless of the process cwd.
// Priority: RAILWAY_VOLUME_MOUNT_PATH (set automatically by Railway when a
// Volume is attached) → DATA_DIR (manual override) → /app/data in production
// → ./data during local development.
const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH
  ? path.resolve(process.env.RAILWAY_VOLUME_MOUNT_PATH)
  : process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : process.env.NODE_ENV === 'production'
      ? '/app/data'
      : path.join(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
const BACKUP_FILE = path.join(DATA_DIR, 'db.json.bak');
console.log(`[jsonStore] Using data directory: ${DATA_DIR}`);

const emptyData = (): DBShape => ({
  users: [],
  lessons: [],
  quizzes: [],
  quizSubmissions: [],
  codes: [],
  studentLessonAccess: [],
  homeworks: [],
  homeworkSubmissions: [],
  manualExamGrades: [],
  settings: [],
  files: [],
});

let cache: DBShape | null = null;

// ═══════════════════════════════════════════════════════════════════════════
// STORAGE
// The app reads everything from the in-memory `cache` (fast, unchanged).
// Changes are saved to a SQLite database (youchem.sqlite in DATA_DIR): only the
// rows that changed are written, inside a transaction, right after the
// request that made them — nothing is lost if the server crashes, and saving
// stays instant however big the data gets.
//
// On the first start, an existing db.json is imported automatically and then
// renamed to db.json.pre-sqlite (kept as a backup).
//
// If this Node.js has no built-in SQLite (older than 22.13), the store falls
// back to the previous behaviour: the whole cache is written to db.json.
// ═══════════════════════════════════════════════════════════════════════════

type TableName = keyof DBShape;
type Backend = 'sqlite' | 'json';

const SQLITE_FILE = path.join(DATA_DIR, 'youchem.sqlite');
const PRE_SQLITE_FILE = path.join(DATA_DIR, 'db.json.pre-sqlite');
const TABLES = Object.keys(emptyData()) as TableName[];

let backend: Backend | null = null;
let sqlite: any = null; // node:sqlite DatabaseSync

// Which SQLite row each cached record lives in. Records are never mutated in
// place (update() replaces the object), so a WeakMap keyed by object works.
const rowIdOf = new WeakMap<object, number>();
const nextRowId: Record<string, number> = {};

function sanitizeShape(input: Partial<DBShape> | null | undefined): DBShape {
  const base = emptyData();
  if (!input || typeof input !== 'object') return base;
  for (const key of Object.keys(base) as (keyof DBShape)[]) {
    const value = (input as any)[key];
    if (Array.isArray(value)) (base as any)[key] = value;
  }
  return base;
}

/** Reads db.json, falling back to db.json.bak if it's damaged. Never returns silently-empty data for a broken file. */
function readJsonFile(): Partial<DBShape> {
  const raw = fs.readFileSync(DATA_FILE, 'utf-8');
  try {
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    // Never silently replace a damaged database with an empty one: the next
    // write would wipe every student. Keep a copy, then try the last good backup.
    const corruptCopy = `${DATA_FILE}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(DATA_FILE, corruptCopy); } catch { /* ignore */ }
    console.error(`[jsonStore] db.json is not valid JSON. A copy was saved to ${corruptCopy}.`);
    if (fs.existsSync(BACKUP_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf-8'));
      console.error('[jsonStore] Recovered data from db.json.bak');
      return parsed;
    }
    throw new Error('db.json is corrupted and no backup is available; refusing to start with empty data.');
  }
}

function loadSqliteModule(): any | null {
  if (process.env.YOUCHEM_FORCE_JSON === '1') return null; // escape hatch / tests
  try {
    const mod = (process as any).getBuiltinModule?.('node:sqlite');
    return mod?.DatabaseSync ? mod : null;
  } catch {
    return null;
  }
}

function load(): DBShape {
  if (cache) return cache;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const sqliteModule = loadSqliteModule();
  if (sqliteModule) {
    cache = openSqlite(sqliteModule);
    backend = 'sqlite';
    return cache;
  }

  // Fallback: whole-file JSON.
  if (fs.existsSync(SQLITE_FILE)) {
    // The data already moved to SQLite; starting from an old db.json would
    // silently roll every student back. Refuse instead.
    throw new Error(`[jsonStore] ${SQLITE_FILE} exists but this Node.js (${process.version}) has no built-in SQLite. Use Node.js 22.13 or newer.`);
  }
  console.warn(`[jsonStore] Node.js ${process.version} has no built-in SQLite — using db.json (upgrade to Node 22.13+).`);
  if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, JSON.stringify(emptyData(), null, 2));
  cache = sanitizeShape(readJsonFile());
  backend = 'json';
  return cache;
}

function openSqlite(sqliteModule: any): DBShape {
  const isNew = !fs.existsSync(SQLITE_FILE);
  sqlite = new sqliteModule.DatabaseSync(SQLITE_FILE);
  // WAL: a crash can't corrupt the file. synchronous=FULL: a committed change
  // survives even a power cut.
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
  sqlite.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  for (const table of TABLES) {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS "${table}" (rowid INTEGER PRIMARY KEY, data TEXT NOT NULL)`);
  }

  const initialised = sqlite.prepare('SELECT value FROM meta WHERE key = ?').get('initialisedAt');
  if (!initialised) {
    // First start on SQLite: import db.json if there is one.
    const hasJson = fs.existsSync(DATA_FILE);
    const source = hasJson ? sanitizeShape(readJsonFile()) : emptyData();
    const imported = TABLES.reduce((n, t) => n + source[t].length, 0);
    sqlite.exec('BEGIN');
    try {
      for (const table of TABLES) {
        const insert = sqlite.prepare(`INSERT INTO "${table}" (rowid, data) VALUES (?, ?)`);
        source[table].forEach((record: any, i: number) => insert.run(i + 1, JSON.stringify(record)));
      }
      const setMeta = sqlite.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
      setMeta.run('initialisedAt', new Date().toISOString());
      setMeta.run('importedFromJson', hasJson ? String(imported) : 'none');
      sqlite.exec('COMMIT');
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
      sqlite.close();
      if (isNew) {
        for (const f of [SQLITE_FILE, `${SQLITE_FILE}-wal`, `${SQLITE_FILE}-shm`]) {
          try { fs.unlinkSync(f); } catch { /* ignore */ }
        }
      }
      throw err;
    }
    console.log(`[jsonStore] Created ${SQLITE_FILE}${hasJson ? ` and imported ${imported} records from db.json` : ''}.`);
  }

  // db.json is no longer used; keep it next to the database as a backup.
  if (fs.existsSync(DATA_FILE)) {
    const target = fs.existsSync(PRE_SQLITE_FILE) ? `${PRE_SQLITE_FILE}-${Date.now()}` : PRE_SQLITE_FILE;
    try {
      fs.renameSync(DATA_FILE, target);
      console.log(`[jsonStore] db.json kept as ${path.basename(target)}.`);
    } catch (err) {
      console.error('[jsonStore] Could not rename db.json:', err);
    }
  }

  const data = emptyData();
  for (const table of TABLES) {
    const rows = sqlite.prepare(`SELECT rowid, data FROM "${table}" ORDER BY rowid`).all() as { rowid: number; data: string }[];
    let max = 0;
    for (const row of rows) {
      const record = JSON.parse(row.data);
      rowIdOf.set(record, row.rowid);
      (data[table] as any[]).push(record);
      if (row.rowid > max) max = row.rowid;
    }
    nextRowId[table] = max + 1;
  }
  // Fold the write-ahead log back into the main file so it doesn't keep growing.
  try { sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* not critical */ }
  console.log(`[jsonStore] Using SQLite: ${SQLITE_FILE}`);
  return data;
}

// ── Pending SQLite changes ──
// Everything one request changes is committed together, right after it runs
// (setImmediate): 500 new codes = one transaction, not 500.
type PendingRow = { table: TableName; rowid: number; record: object | null };
const pendingRows = new Map<string, PendingRow>();
let pendingReset = false;
let flushScheduled = false;

function queueRow(table: TableName, rowid: number, record: object | null) {
  pendingRows.set(`${table}:${rowid}`, { table, rowid, record });
  scheduleFlush();
}

function scheduleFlush() {
  if (flushScheduled) return;
  flushScheduled = true;
  setImmediate(() => {
    flushScheduled = false;
    try {
      flushSqlite();
    } catch (err) {
      console.error('[jsonStore] SQLite write failed, retrying in 1s:', err);
      setTimeout(scheduleFlush, 1000);
    }
  });
}

const statements = new Map<string, any>();
function stmt(sql: string) {
  let s = statements.get(sql);
  if (!s) { s = sqlite.prepare(sql); statements.set(sql, s); }
  return s;
}

function flushSqlite() {
  if (!sqlite || (!pendingReset && pendingRows.size === 0)) return;
  const rows = [...pendingRows.values()];
  const reset = pendingReset;
  sqlite.exec('BEGIN');
  try {
    if (reset) for (const table of TABLES) sqlite.exec(`DELETE FROM "${table}"`);
    for (const { table, rowid, record } of rows) {
      if (record) stmt(`INSERT OR REPLACE INTO "${table}" (rowid, data) VALUES (?, ?)`).run(rowid, JSON.stringify(record));
      else stmt(`DELETE FROM "${table}" WHERE rowid = ?`).run(rowid);
    }
    sqlite.exec('COMMIT');
  } catch (err) {
    try { sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err; // pending changes are kept for the retry
  }
  // Only clear what was written; anything queued meanwhile stays pending.
  if (reset) pendingReset = false;
  for (const r of rows) {
    const key = `${r.table}:${r.rowid}`;
    if (pendingRows.get(key) === r) pendingRows.delete(key);
  }
}

function trackInsert(table: TableName, record: any) {
  if (backend !== 'sqlite') return;
  const rowid = nextRowId[table]++;
  rowIdOf.set(record, rowid);
  queueRow(table, rowid, record);
}

function trackReplace(table: TableName, before: any, after: any) {
  if (backend !== 'sqlite') return;
  let rowid = rowIdOf.get(before);
  if (rowid === undefined) rowid = nextRowId[table]++;
  rowIdOf.set(after, rowid);
  queueRow(table, rowid, after);
}

function trackRemove(table: TableName, record: any) {
  if (backend !== 'sqlite') return;
  const rowid = rowIdOf.get(record);
  if (rowid !== undefined) queueRow(table, rowid, null);
}

// ── JSON fallback: whole-file writes, batched and off the main thread ──
const PERSIST_DELAY_MS = 1000;
const BACKUP_INTERVAL_MS = 60_000;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let lastBackupAt = 0;
let writing = false;
let changedDuringWrite = false;
let writeSeq = 0;
let lastSyncWriteSeq = 0;

function shouldBackup() {
  const now = Date.now();
  if (now - lastBackupAt < BACKUP_INTERVAL_MS) return false;
  lastBackupAt = now;
  return true;
}

async function writeJsonAsync() {
  if (!cache) return;
  const seq = ++writeSeq;
  writing = true;
  const tmpFile = `${DATA_FILE}.tmp`;
  try {
    await fs.promises.writeFile(tmpFile, JSON.stringify(cache));
    if (lastSyncWriteSeq > seq) { await fs.promises.unlink(tmpFile).catch(() => {}); return; }
    if (shouldBackup()) await fs.promises.copyFile(DATA_FILE, BACKUP_FILE).catch(() => { /* best-effort */ });
    await fs.promises.rename(tmpFile, DATA_FILE);
  } finally {
    writing = false;
    if (changedDuringWrite) { changedDuringWrite = false; persistJson(); }
  }
}

function writeJsonSync() {
  if (!cache) return;
  lastSyncWriteSeq = ++writeSeq;
  const tmpFile = `${DATA_FILE}.tmp-sync`;
  fs.writeFileSync(tmpFile, JSON.stringify(cache));
  if (shouldBackup()) {
    try { if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, BACKUP_FILE); } catch { /* best-effort */ }
  }
  fs.renameSync(tmpFile, DATA_FILE);
}

function persistJson() {
  if (backend !== 'json') return;
  if (writing) { changedDuringWrite = true; return; }
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    writeJsonAsync().catch((err) => console.error('[jsonStore] write failed:', err));
  }, PERSIST_DELAY_MS);
}

/** Save any pending changes right now (synchronously). */
export function flushDb() {
  if (backend === 'sqlite') {
    flushSqlite();
    return;
  }
  if (backend !== 'json') return;
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  changedDuringWrite = false;
  writeJsonSync();
}

/** Which storage is in use ('sqlite' normally). */
export function storageBackend(): Backend | null {
  load();
  return backend;
}

// Railway stops the container with SIGTERM: save pending changes first.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    try { flushDb(); } catch (err) { console.error('[jsonStore] flush on exit failed:', err); }
    try { sqlite?.close(); } catch { /* ignore */ }
    process.exit(0);
  });
}
process.once('beforeExit', () => { try { flushDb(); } catch { /* ignore */ } });

export const jsonDb = {
  getAll<T extends TableName>(table: T): DBShape[T] {
    return load()[table];
  },
  find<T extends TableName>(table: T, predicate: (item: any) => boolean): any {
    return (load()[table] as any[]).find(predicate);
  },
  filter<T extends TableName>(table: T, predicate: (item: any) => boolean): any[] {
    return (load()[table] as any[]).filter(predicate);
  },
  insert<T extends TableName>(table: T, record: any): any {
    const data = load();
    (data[table] as any[]).push(record);
    trackInsert(table, record);
    persistJson();
    return record;
  },
  update<T extends TableName>(table: T, predicate: (item: any) => boolean, updates: any): any {
    const data = load();
    let updated: any = null;
    (data as any)[table] = (data[table] as any[]).map((item: any) => {
      if (predicate(item)) {
        updated = { ...item, ...updates };
        trackReplace(table, item, updated);
        return updated;
      }
      return item;
    });
    if (updated) persistJson();
    return updated;
  },
  remove<T extends TableName>(table: T, predicate: (item: any) => boolean): boolean {
    const data = load();
    const kept: any[] = [];
    let removed = 0;
    for (const item of data[table] as any[]) {
      if (predicate(item)) { trackRemove(table, item); removed++; } else kept.push(item);
    }
    (data as any)[table] = kept;
    if (removed) persistJson();
    return removed > 0;
  },
  getBackupData(): DBShape {
    return JSON.parse(JSON.stringify(load()));
  },
  restoreBackupData(newData: Partial<DBShape>): void {
    load();
    cache = sanitizeShape(newData);
    if (backend === 'sqlite') {
      pendingRows.clear();
      pendingReset = true;
      for (const table of TABLES) {
        nextRowId[table] = 1;
        for (const record of cache[table] as any[]) trackInsert(table, record);
      }
    }
    flushDb();
  },
};

export const newId = (): string => {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

// Open the database (and import db.json on the first run) when the server
// boots, so any problem stops the start-up instead of failing a request.
load();
