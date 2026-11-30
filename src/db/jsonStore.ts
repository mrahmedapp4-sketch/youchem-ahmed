import fs from 'fs';
import path from 'path';

// Simple file-backed JSON data store. Replaces the Postgres/Drizzle layer.
// All lessons, quizzes, codes, users and student-lesson access records live
// in a single JSON file on disk. Good enough for this app's scale; every
// read/write goes through an in-memory cache that is persisted synchronously
// so we never serve stale data across requests.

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

function ensureFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(emptyData(), null, 2));
  }
}

function load(): DBShape {
  if (cache) return cache;
  ensureFile();
  const raw = fs.readFileSync(DATA_FILE, 'utf-8');
  let parsed: Partial<DBShape>;
  try {
    parsed = raw.trim() ? JSON.parse(raw) : {};
  } catch (err) {
    // Never silently replace a damaged database with an empty one: the next
    // write would wipe every student. Keep a copy, then try the last good backup.
    const corruptCopy = `${DATA_FILE}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(DATA_FILE, corruptCopy); } catch { /* ignore */ }
    console.error(`[jsonStore] db.json is not valid JSON. A copy was saved to ${corruptCopy}.`);
    if (fs.existsSync(BACKUP_FILE)) {
      parsed = JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf-8'));
      console.error('[jsonStore] Recovered data from db.json.bak');
    } else {
      throw new Error('db.json is corrupted and no backup is available; refusing to start with empty data.');
    }
  }
  cache = sanitizeShape(parsed);
  return cache;
}

function sanitizeShape(input: Partial<DBShape> | null | undefined): DBShape {
  const base = emptyData();
  if (!input || typeof input !== 'object') return base;
  for (const key of Object.keys(base) as (keyof DBShape)[]) {
    const value = (input as any)[key];
    if (Array.isArray(value)) (base as any)[key] = value;
  }
  return base;
}

// Writes are batched: many changes in a row (e.g. generating 500 codes, or
// dozens of students' viewing-time heartbeats) become a single disk write.
// Before, every change re-serialised and rewrote the whole database
// synchronously, which froze the server for everyone while a big file was
// written. Now only the JSON serialisation runs on the main thread; the file
// write happens in the background. The in-memory cache stays the source of
// truth, so reads are unaffected, and pending changes are flushed on shutdown.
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

// Temp file + rename, so a crash mid-write never leaves a half-written
// db.json behind. db.json.bak keeps the previous version (refreshed at most
// once a minute).
async function writeToDiskAsync() {
  if (!cache) return;
  const seq = ++writeSeq;
  writing = true;
  const tmpFile = `${DATA_FILE}.tmp`;
  try {
    const json = JSON.stringify(cache);
    await fs.promises.writeFile(tmpFile, json);
    // A synchronous flush (shutdown / restore) wrote newer data meanwhile.
    if (lastSyncWriteSeq > seq) { await fs.promises.unlink(tmpFile).catch(() => {}); return; }
    if (shouldBackup()) {
      await fs.promises.copyFile(DATA_FILE, BACKUP_FILE).catch(() => { /* best-effort */ });
    }
    await fs.promises.rename(tmpFile, DATA_FILE);
  } finally {
    writing = false;
    if (changedDuringWrite) {
      changedDuringWrite = false;
      persist();
    }
  }
}

function writeToDiskSync() {
  if (!cache) return;
  lastSyncWriteSeq = ++writeSeq;
  const tmpFile = `${DATA_FILE}.tmp-sync`;
  fs.writeFileSync(tmpFile, JSON.stringify(cache));
  if (shouldBackup()) {
    try { if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, BACKUP_FILE); } catch { /* best-effort */ }
  }
  fs.renameSync(tmpFile, DATA_FILE);
}

function persist() {
  if (writing) { changedDuringWrite = true; return; }
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    writeToDiskAsync().catch((err) => console.error('[jsonStore] write failed:', err));
  }, PERSIST_DELAY_MS);
}

/** Write any pending changes to disk right now (synchronously). */
export function flushDb() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  changedDuringWrite = false;
  writeToDiskSync();
}

// Railway stops the container with SIGTERM: save pending changes first.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    try { flushDb(); } catch (err) { console.error('[jsonStore] flush on exit failed:', err); }
    process.exit(0);
  });
}
process.once('beforeExit', () => { try { flushDb(); } catch { /* ignore */ } });

type TableName = keyof DBShape;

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
    persist();
    return record;
  },
  update<T extends TableName>(table: T, predicate: (item: any) => boolean, updates: any): any {
    const data = load();
    let updated: any = null;
    (data as any)[table] = (data[table] as any[]).map((item: any) => {
      if (predicate(item)) {
        updated = { ...item, ...updates };
        return updated;
      }
      return item;
    });
    persist();
    return updated;
  },
  remove<T extends TableName>(table: T, predicate: (item: any) => boolean): boolean {
    const data = load();
    const before = (data[table] as any[]).length;
    (data as any)[table] = (data[table] as any[]).filter((item: any) => !predicate(item));
    persist();
    return before !== (data[table] as any[]).length;
  },
  getBackupData(): DBShape {
    return JSON.parse(JSON.stringify(load()));
  },
  restoreBackupData(newData: Partial<DBShape>): void {
    cache = sanitizeShape(newData);
    flushDb();
  },
};

export const newId = (): string => {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
};
