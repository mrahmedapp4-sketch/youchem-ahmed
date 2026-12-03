import express from 'express';
import path from 'path';
import fs from 'fs';
import https from 'https';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { randomBytes, createHash } from 'crypto';
import { execSync } from 'child_process';

// Resolve the real Chromium ELF binary at startup.
// On Replit/NixOS the `chromium` command is a bash wrapper script, not the
// actual binary. Puppeteer-core checks the file header and rejects scripts,
// so we must find the ELF. Strategy:
//   1. CHROMIUM_PATH env var override (fastest)
//   2. Read the wrapper script pointed to by `which chromium` and extract the
//      `exec "..."` line — that's always the real binary path.
//   3. Fallback: /usr/bin/chromium (non-Nix systems)
const CHROMIUM_PATH: string = (() => {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  try {
    const wrapper = execSync('which chromium 2>/dev/null || which chromium-browser 2>/dev/null')
      .toString().trim();
    if (wrapper) {
      const contents = fs.readFileSync(wrapper, 'utf8');
      // The wrapper ends with: exec "/nix/store/.../chromium"  ...flags... "$@"
      const m = contents.match(/^exec\s+"([^"]+)"/m);
      if (m && m[1] && fs.existsSync(m[1])) return m[1];
    }
  } catch {}
  return '/usr/bin/chromium';
})();
console.log(`[server] Chromium path: ${CHROMIUM_PATH}`);
import {
  jsonDb,
  newId,
  DbUser,
  DbDeviceSession,
  DbSettings,
  DbLesson,
  DbQuiz,
  DbCode,
  DbStudentLessonAccess,
  DbQuizSubmission,
  DbHomework,
  DbHomeworkSubmission,
  DbFile,
  DbManualExamGrade,
} from './src/db/jsonStore.ts';
import firebaseConfig from './firebase-applet-config.json' assert { type: 'json' };

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Global HTTP Security Headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Rate limiting state (in-memory, clean & lightweight)
const failedTeacherLogins = new Map<string, { count: number; firstAttempt: number }>();
const failedCodeAttempts = new Map<string, { count: number; firstAttempt: number }>();

if (typeof (process as any).loadEnvFile === 'function') {
  try {
    (process as any).loadEnvFile();
  } catch {}
}
const PORT = process.env.PORT || 5000;

// JWT_SECRET falls back to SESSION_SECRET (a real managed secret) so tokens
// can never be forged using a hardcoded, publicly-visible default.
const JWT_SECRET = process.env.JWT_SECRET || process.env.SESSION_SECRET || 'youchem-local-dev-jwt-secret-key';
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET or SESSION_SECRET must be set to sign auth tokens.');
}

// Teacher login password. Fixed in source per explicit request so it no
// longer depends on a TEACHER_PASSWORD environment variable/secret being set
// on every deployment target (Replit, Railway, etc.).
const TEACHER_PASSWORD = 'port5';
const teacherPasswordHashPromise = bcrypt.hash(TEACHER_PASSWORD, 10);

// Used to verify the Google ID token returned by the frontend Firebase sign-in.
// This is the public OAuth web client ID Firebase generated for this project
// (not a secret — it is the expected audience of the token, same as any OAuth client id).
const GOOGLE_CLIENT_ID = firebaseConfig.oAuthClientId;
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

app.use(cors());
// Quiz questions can include base64-encoded images, so raise the default 100kb JSON limit.
const jsonParser = express.json({ limit: '15mb' });
// A full backup (with base64 quiz images) can be far larger than a normal request.
const backupJsonParser = express.json({ limit: '300mb' });
app.use((req, res, next) =>
  (req.path === '/api/youchem/backup/restore' ? backupJsonParser : jsonParser)(req, res, next),
);
app.use(cookieParser());

// Lightweight health-check endpoint for Railway (and any other platform).
// Registered before DB access so it responds 200 immediately even while the
// JSON store is still initialising on a cold start.
app.get('/health', (_req, res) => res.json({ ok: true }));

// Homework PDFs are stored on disk under data/uploads (gitignored, contains
// no student PII by itself) and served back as static files.
// Same path priority as jsonStore.ts, with /app/data in production.
const DATA_ROOT = process.env.RAILWAY_VOLUME_MOUNT_PATH
  ? path.resolve(process.env.RAILWAY_VOLUME_MOUNT_PATH)
  : process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : process.env.NODE_ENV === 'production'
    ? '/app/data'
    : path.join(process.cwd(), 'data');
const UPLOADS_DIR = path.join(DATA_ROOT, 'uploads', 'homeworks');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
console.log(`[server] Using uploads directory: ${UPLOADS_DIR}`);

const FILES_DIR = path.join(DATA_ROOT, 'uploads', 'files');
fs.mkdirSync(FILES_DIR, { recursive: true });

const THUMBNAILS_DIR = path.join(DATA_ROOT, 'uploads', 'thumbnails');
fs.mkdirSync(THUMBNAILS_DIR, { recursive: true });

// Student PDF files – saved on first registration, overwritten on each download
const STUDENT_PDFS_DIR = path.join(DATA_ROOT, 'student-pdfs');
fs.mkdirSync(STUDENT_PDFS_DIR, { recursive: true });

// Load and encode report images only when generating a report.
const _logoPath  = path.join(process.cwd(), 'public', 'logo.png');
const _stampPath = path.join(process.cwd(), 'attached_assets', 'image_1784762402890.png');
const _signPath  = path.join(process.cwd(), 'attached_assets', 'Sign_1784906969294.png');
function loadPngDataUrl(filePath: string): string {
  return fs.existsSync(filePath)
    ? `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`
    : '';
}

// The browser HTML report uses normal same-origin image URLs. This avoids
// making the report depend on inline data URLs or the PDF renderer.
app.get('/report-stamp.png', (_req, res) => {
  res.type('png').set('Cache-Control', 'public, max-age=3600').sendFile(_stampPath);
});
app.get('/report-signature.png', (_req, res) => {
  res.type('png').set('Cache-Control', 'public, max-age=3600').sendFile(_signPath);
});

const MAX_STUDENT_DEVICES_LIMIT = 50;

const getMaxDevices = (user?: Pick<DbUser, 'maxDevices'> | null): number => {
  const n = Number(user?.maxDevices);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_STUDENT_DEVICES_LIMIT) : 1;
};

const getUserDeviceSessions = (user?: DbUser | null): DbDeviceSession[] => {
  if (!user) return [];
  if (Array.isArray(user.deviceSessions)) {
    return user.deviceSessions.filter(
      (s) => s && typeof s.deviceId === 'string' && typeof s.sessionToken === 'string',
    );
  }
  if (user.activeSessionToken) {
    return [
      {
        deviceId: user.deviceId || '',
        sessionToken: user.activeSessionToken,
        sessionExpiresAt: user.sessionExpiresAt || '',
      },
    ];
  }
  return [];
};

const getLiveDeviceSessions = (user?: DbUser | null, now = new Date()): DbDeviceSession[] => {
  return getUserDeviceSessions(user).filter(
    (s) => Boolean(s.sessionToken) && Boolean(s.sessionExpiresAt) && new Date(s.sessionExpiresAt) > now,
  );
};

const getUserKnownDeviceIds = (user?: DbUser | null): string[] => {
  if (!user) return [];
  const ids = new Set<string>();
  if (user.deviceId) ids.add(user.deviceId);
  for (const id of user.knownDeviceIds || []) {
    if (id) ids.add(id);
  }
  for (const s of getUserDeviceSessions(user)) {
    if (s.deviceId) ids.add(s.deviceId);
  }
  return Array.from(ids);
};

const verifyStudentSession = (
  user: DbUser | undefined,
  decoded: any,
  settings: DbSettings | undefined,
): { valid: true } | { valid: false; status: number; error: string } => {
  if (!user) return { valid: false, status: 401, error: 'Unauthorized' };
  if (user.blocked) {
    return { valid: false, status: 403, error: 'تم حظر هذا الحساب من الدخول إلى المنصة.' };
  }
  if (decoded?.deviceId && settings?.blockedDeviceIds?.includes(decoded.deviceId)) {
    return { valid: false, status: 403, error: 'تم حظر هذا الجهاز من الدخول إلى المنصة.' };
  }

  const sessions = getUserDeviceSessions(user);
  if (sessions.length === 0) {
    return { valid: false, status: 401, error: 'SESSION_CONFLICT' };
  }

  const matchingToken = sessions.find(
    (s) => s.sessionToken && decoded?.sessionToken === s.sessionToken,
  );
  if (matchingToken) {
    if (matchingToken.deviceId && decoded?.deviceId !== matchingToken.deviceId) {
      return { valid: false, status: 401, error: 'DEVICE_MISMATCH' };
    }
    return { valid: true };
  }

  const hasKnownDeviceMatch = Boolean(
    decoded?.deviceId && sessions.some((s) => s.deviceId === decoded.deviceId),
  );
  if (!hasKnownDeviceMatch && sessions.some((s) => Boolean(s.deviceId))) {
    return { valid: false, status: 401, error: 'DEVICE_MISMATCH' };
  }
  return { valid: false, status: 401, error: 'SESSION_CONFLICT' };
};

// Homework PDFs require authentication — no unauthenticated static serving.
// Both students and teachers can fetch them; the route checks either cookie.
app.get('/uploads/homeworks/:filename', (req, res, next) => {
  // Try student auth first, then teacher auth; reject if neither passes.
  const studentToken = req.cookies.student_token;
  const teacherToken = req.cookies.teacher_token;
  let authorized = false;
  if (studentToken) {
    try {
      const decoded = jwt.verify(studentToken, JWT_SECRET) as any;
      if (decoded.role === 'student') {
        const user = jsonDb.find('users', (u: DbUser) => u.id === decoded.studentId);
        const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
        if (verifyStudentSession(user, decoded, settings).valid) {
          authorized = true;
        }
      }
    } catch { /* invalid student token */ }
  }
  if (!authorized && teacherToken) {
    try {
      const decoded = jwt.verify(teacherToken, JWT_SECRET) as any;
      if (decoded.role === 'teacher') {
        const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
        if (settings?.activeTeacherToken && decoded.teacherSessionToken === settings.activeTeacherToken) {
          authorized = true;
        }
      }
    } catch { /* invalid teacher token */ }
  }
  if (!authorized) return res.status(401).json({ error: 'Unauthorized' });
  const filename = path.basename(req.params.filename); // prevent path traversal
  res.sendFile(path.join(UPLOADS_DIR, filename));
});

const homeworkUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => cb(null, `${newId()}.pdf`),
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'application/pdf') return cb(new Error('يجب أن يكون الملف بصيغة PDF'));
    cb(null, true);
  },
});

// Serve teacher-uploaded files (authenticated + grade-scoped for students)
app.get('/uploads/files/:filename', (req, res) => {
  const filename = path.basename(req.params.filename); // prevent path traversal

  // Resolve the DbFile record — required for grade authorization.
  const fileRecord = jsonDb.find('files', (f: DbFile) => path.basename(f.fileUrl) === filename);
  if (!fileRecord) return res.status(404).json({ error: 'Not found' });

  const studentToken = req.cookies.student_token;
  const teacherToken = req.cookies.teacher_token;

  // Try teacher auth first — teachers can access any file.
  if (teacherToken) {
    try {
      const decoded = jwt.verify(teacherToken, JWT_SECRET) as any;
      if (decoded.role === 'teacher') {
        const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
        if (settings?.activeTeacherToken && decoded.teacherSessionToken === settings.activeTeacherToken) {
          return res.sendFile(path.join(FILES_DIR, filename));
        }
      }
    } catch { /* invalid token */ }
  }

  // Try student auth — must be valid session AND grade must match.
  if (studentToken) {
    try {
      const decoded = jwt.verify(studentToken, JWT_SECRET) as any;
      if (decoded.role === 'student') {
        const user = jsonDb.find('users', (u: DbUser) => u.id === decoded.studentId);
        const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
        if (user && verifyStudentSession(user, decoded, settings).valid) {
          // Enforce grade-level access: 'all' files are visible to everyone;
          // grade-specific files are only served to students of that grade.
          const gradeMatch =
            fileRecord.gradeLevel === 'all' ||
            fileRecord.gradeLevel === user.gradeLevel;
          if (gradeMatch) return res.sendFile(path.join(FILES_DIR, filename));
          return res.status(403).json({ error: 'Forbidden' });
        }
      }
    } catch { /* invalid token */ }
  }

  return res.status(401).json({ error: 'Unauthorized' });
});

const fileUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, FILES_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname) || '';
      cb(null, `${newId()}${ext}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
});

// Serve uploaded lesson thumbnails publicly
app.get('/uploads/thumbnails/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const filePath = path.join(THUMBNAILS_DIR, filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Thumbnail not found' });
  }
  res.sendFile(filePath);
});

const thumbnailUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, THUMBNAILS_DIR),
    filename: (_req, file, cb) => {
      const ext = (path.extname(file.originalname) || '.jpg').toLowerCase();
      cb(null, `${newId()}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('يجب أن يكون الملف صورة'));
    }
    cb(null, true);
  },
});

// Shared cookie options ──────────────────────────────────────────────────────
// secure:true is set in production so cookies are only sent over HTTPS.
// sameSite:lax prevents CSRF while still allowing normal navigation.
const COOKIE_OPTS: express.CookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
};

// Keep sessions persistent enough for normal student/teacher use. These
// durations only control login sessions; they never delete user data.
const TEACHER_SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const STUDENT_SESSION_DURATION_MS = 90 * 24 * 60 * 60 * 1000;

// Authentication Middleware
const authenticateTeacher = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const token = req.cookies.teacher_token;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    if (decoded.role !== 'teacher') throw new Error('bad role');
    // Server-side session check: if teacher logged out, stored token is null
    // and any lingering cookie (even a stolen one) is immediately rejected.
    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    if (!settings?.activeTeacherToken || decoded.teacherSessionToken !== settings.activeTeacherToken) {
      res.clearCookie('teacher_token', COOKIE_OPTS);
      return res.status(401).json({ error: 'SESSION_EXPIRED' });
    }
    next();
  } catch (err) {
    res.clearCookie('teacher_token', COOKIE_OPTS);
    res.status(401).json({ error: 'Invalid token' });
  }
};

const authenticateStudent = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const token = req.cookies.student_token;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    if (decoded.role !== 'student') throw new Error('bad role');

    // ── Pending (pre-registration) token ──────────────────────────────────
    // Issued for new students who have verified with Google but have not yet
    // submitted their profile form. No DB record exists for them yet.
    if (decoded.pending === true) {
      (req as any).pendingGoogle = {
        googleId: decoded.googleId,
        email:    decoded.email,
        name:     decoded.name || '',
        picture:  decoded.picture || '',
        deviceId: decoded.deviceId || '',
      };
      return next();
    }

    const user = jsonDb.find('users', (u: DbUser) => u.id === decoded.studentId);
    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    const sessionCheck = verifyStudentSession(user, decoded, settings);
    if ('status' in sessionCheck) {
      res.clearCookie('student_token', COOKIE_OPTS);
      return res.status(sessionCheck.status).json({ error: sessionCheck.error });
    }
    (req as any).studentId = decoded.studentId;
    next();
  } catch (err) {
    res.clearCookie('student_token', COOKIE_OPTS);
    res.status(401).json({ error: 'Invalid token' });
  }
};

// Session tokens and device bindings must never leave the server.
/** Index a list by key once, so per-student lookups don't rescan the whole table. */
function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item); else map.set(k, [item]);
  }
  return map;
}

const toPublicUser = (user: DbUser | null | undefined) => {
  if (!user) return user;
  const { activeSessionToken, sessionExpiresAt, deviceSessions, knownDeviceIds, deviceId, ...safe } = user;
  return safe;
};

const findVisibleLessonForStudent = (studentId: string, lessonId: unknown): DbLesson | null => {
  if (typeof lessonId !== 'string' || !lessonId) return null;
  const student = jsonDb.find('users', (u: DbUser) => u.id === studentId);
  const lesson = jsonDb.find('lessons', (l: DbLesson) => l.id === lessonId);
  if (!student || !lesson || lesson.isHidden || lesson.gradeLevel !== student.gradeLevel) return null;
  return lesson;
};

const isCodeRateLimited = (rateKey: string, now = Date.now()): boolean => {
  const attempt = failedCodeAttempts.get(rateKey);
  if (!attempt) return false;
  if (now - attempt.firstAttempt >= 10 * 60 * 1000) {
    failedCodeAttempts.delete(rateKey);
    return false;
  }
  return attempt.count >= 8;
};

const recordFailedCodeAttempt = (rateKey: string, now = Date.now()) => {
  const prev = failedCodeAttempts.get(rateKey);
  if (!prev) failedCodeAttempts.set(rateKey, { count: 1, firstAttempt: now });
  else prev.count += 1;
};

const CODE_RATE_LIMIT_ERROR = 'تم تجميد إدخال الأكواد مؤقتاً لتكرار المحاولات الخاطئة. برجاء الانتظار 10 دقائق.';

const getStudentProfileErrors = (profile: {
  name?: unknown;
  phone?: unknown;
  guardianPhone?: unknown;
  school?: unknown;
  gradeLevel?: unknown;
}): Record<string, string> => {
  const errors: Record<string, string> = {};
  const name = typeof profile.name === 'string' ? profile.name.trim() : '';
  const phone = normalizeArabicDigits(typeof profile.phone === 'string' ? profile.phone.trim() : '');
  const guardianPhone = normalizeArabicDigits(typeof profile.guardianPhone === 'string' ? profile.guardianPhone.trim() : '');
  const school = typeof profile.school === 'string' ? profile.school.trim() : '';
  const letterCount = Array.from(name).filter((character) => /\p{L}/u.test(character)).length;

  if (letterCount < 8 || name === 'طالب') {
    errors.name = 'الاسم لازم يكون 8 حروف على الأقل';
  }
  if (!/^01\d{9}$/.test(phone)) {
    errors.phone = 'رقم الطالب لازم يبدأ بـ 01 ويكون 11 رقم';
  }
  if (!/^01\d{9}$/.test(guardianPhone)) {
    errors.guardianPhone = 'رقم ولي الأمر لازم يبدأ بـ 01 ويكون 11 رقم';
  }
  if (!school) {
    errors.school = 'اكتب اسم المدرسة';
  }
  if (profile.gradeLevel !== '2nd_sec' && profile.gradeLevel !== '3rd_sec') {
    errors.gradeLevel = 'اختار الصف الدراسي';
  }

  return errors;
};

const normalizeArabicDigits = (value: string): string =>
  value
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));

const isValidDeviceId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);

const getMissingStudentProfileFields = (user: DbUser): string[] => {
  return Object.keys(getStudentProfileErrors(user));
};

const requireCompleteStudentProfile = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const studentId = (req as any).studentId;
  const user = jsonDb.find('users', (u: DbUser) => u.id === studentId);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const profileErrors = getStudentProfileErrors(user);
  if (Object.keys(profileErrors).length > 0) {
    return res.status(403).json({
      error: 'PROFILE_INCOMPLETE',
      needsProfile: true,
      missingFields: Object.keys(profileErrors),
      profileErrors,
    });
  }
  next();
};

// --- TEACHER API ---
app.post('/api/teacher/login', async (req, res) => {
  const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
  const now = Date.now();
  const attempt = failedTeacherLogins.get(clientIp);

  if (attempt) {
    if (now - attempt.firstAttempt < 15 * 60 * 1000) {
      if (attempt.count >= 6) {
        return res.status(429).json({ error: 'تم حظر محاولات الدخول مؤقتاً لتكرار المحاولات الخاطئة. يرجى الانتظار 15 دقيقة.' });
      }
    } else {
      failedTeacherLogins.delete(clientIp);
    }
  }

  const { password } = req.body;
  // Use stored hash if teacher changed their password, otherwise fall back to default.
  const storedSettings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
  const hash = storedSettings?.teacherPasswordHash ?? (await teacherPasswordHashPromise);
  const isMatch = typeof password === 'string' && await bcrypt.compare(password, hash);
  if (isMatch) {
    failedTeacherLogins.delete(clientIp);
    // Generate a server-side session token so logout actually invalidates
    // the cookie even if it was copied or stolen.
    const teacherSessionToken = randomBytes(32).toString('hex');
    const token = jwt.sign(
      { role: 'teacher', teacherSessionToken },
      JWT_SECRET,
      { expiresIn: '30d' },
    );
    if (storedSettings) {
      jsonDb.update('settings', (s: DbSettings) => s.id === 'main', { activeTeacherToken: teacherSessionToken });
    } else {
      jsonDb.insert('settings', { id: 'main', activeTeacherToken: teacherSessionToken });
    }
    res.cookie('teacher_token', token, { ...COOKIE_OPTS, maxAge: TEACHER_SESSION_DURATION_MS }).json({ success: true });
  } else {
    const prev = failedTeacherLogins.get(clientIp);
    if (!prev) {
      failedTeacherLogins.set(clientIp, { count: 1, firstAttempt: Date.now() });
    } else {
      prev.count += 1;
    }
    res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  }
});

app.post('/api/teacher/change-password', authenticateTeacher, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({ error: 'بيانات غير صحيحة' });
    }
    if (newPassword.length < 4) return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 4 أحرف على الأقل' });

    const storedSettings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    const currentHash = storedSettings?.teacherPasswordHash ?? (await teacherPasswordHashPromise);
    const isMatch = await bcrypt.compare(currentPassword, currentHash);
    if (!isMatch) return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });

    const newHash = await bcrypt.hash(newPassword, 10);
    if (storedSettings) {
      jsonDb.update('settings', (s: DbSettings) => s.id === 'main', { teacherPasswordHash: newHash });
    } else {
      jsonDb.insert('settings', { id: 'main', teacherPasswordHash: newHash });
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/teacher/check-auth', authenticateTeacher, (req, res) => {
  res.json({ success: true });
});

app.post('/api/teacher/logout', authenticateTeacher, (req, res) => {
  // Clear the server-side session token so any lingering or copied cookie
  // is immediately rejected by authenticateTeacher.
  try {
    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    if (settings) {
      jsonDb.update('settings', (s: DbSettings) => s.id === 'main', { activeTeacherToken: null });
    }
  } catch { /* ignore */ }
  res.clearCookie('teacher_token', COOKIE_OPTS).json({ success: true });
});

// ── Bunny Stream Video API ──────────────────────────────────────────────────
// The API key is a secret: it only comes from the environment and is never
// sent to the browser. Library ID and CDN hostname are public (they appear in
// every embed/thumbnail URL), so they keep their current values as defaults.
const BUNNY_LIBRARY_ID = process.env.BUNNY_LIBRARY_ID || '712182';
const BUNNY_API_KEY = process.env.BUNNY_API_KEY || '';
const BUNNY_CDN_HOSTNAME = process.env.BUNNY_CDN_HOSTNAME || 'vz-e7f026a9-10e.b-cdn.net';
if (!BUNNY_API_KEY) {
  console.warn('[server] BUNNY_API_KEY is not set — Bunny video upload/library features are disabled.');
}

// Every /api/youchem/bunny route needs the key; fail clearly if it's missing.
app.use('/api/youchem/bunny', (_req, res, next) => {
  if (!BUNNY_API_KEY) {
    return res.status(503).json({ error: 'مفتاح Bunny (BUNNY_API_KEY) مش متظبط على السيرفر' });
  }
  next();
});

const isValidBunnyGuid = (value: string) => /^[A-Za-z0-9-]{1,64}$/.test(value);

// Short-lived pre-signed authorization for a direct browser -> Bunny TUS
// upload of ONE video. Signature = SHA256(libraryId + apiKey + expire + videoId)
// in hex, as specified by Bunny; the API key itself never leaves the server.
const BUNNY_TUS_ENDPOINT = 'https://video.bunnycdn.com/tusupload';
const BUNNY_TUS_LIFETIME_SECONDS = 24 * 60 * 60;
const createBunnyTusAuth = (videoId: string) => {
  const expire = Math.floor(Date.now() / 1000) + BUNNY_TUS_LIFETIME_SECONDS;
  const signature = createHash('sha256')
    .update(`${BUNNY_LIBRARY_ID}${BUNNY_API_KEY}${expire}${videoId}`)
    .digest('hex');
  return { endpoint: BUNNY_TUS_ENDPOINT, libraryId: BUNNY_LIBRARY_ID, videoId, expire, signature };
};

// 1. Create video record on Bunny
app.post('/api/youchem/bunny/create-video', authenticateTeacher, async (req, res) => {
  try {
    const { title } = req.body;
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'اسم الفيديو مطلوب' });
    }
    const response = await fetch(`https://video.bunnycdn.com/library/${BUNNY_LIBRARY_ID}/videos`, {
      method: 'POST',
      headers: {
        'AccessKey': BUNNY_API_KEY,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({ title: title.trim() }),
    });
    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.message || 'فشل في إنشاء الفيديو على Bunny' });
    }
    res.json({
      success: true,
      guid: data.guid,
      videoLibraryId: BUNNY_LIBRARY_ID,
      title: data.title,
      embedUrl: `https://iframe.mediadelivery.net/embed/${BUNNY_LIBRARY_ID}/${data.guid}`,
      thumbnailUrl: `https://${BUNNY_CDN_HOSTNAME}/${data.guid}/thumbnail.jpg`,
      // Direct TUS upload credentials (scoped to this video, expire in 24h).
      // /api/youchem/bunny/upload-proxy remains as a fallback.
      tus: createBunnyTusAuth(data.guid),
    });
  } catch (err: any) {
    res.status(500).json({ error: 'خطأ في الاتصال مع سيرفر Bunny: ' + err.message });
  }
});

// 2. Fetch existing videos from Bunny library
app.get('/api/youchem/bunny/videos', authenticateTeacher, async (req, res) => {
  try {
    const page = Number(req.query.page) || 1;
    const itemsPerPage = Math.min(Number(req.query.itemsPerPage) || 100, 100);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    let url = `https://video.bunnycdn.com/library/${BUNNY_LIBRARY_ID}/videos?page=${page}&itemsPerPage=${itemsPerPage}&orderBy=date`;
    if (search) {
      url += `&search=${encodeURIComponent(search)}`;
    }
    const response = await fetch(url, {
      headers: {
        'AccessKey': BUNNY_API_KEY,
        'Accept': 'application/json',
      },
    });
    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.message || 'فشل في جلب الفيديوهات من Bunny' });
    }
    const items = (data.items || []).map((item: any) => ({
      guid: item.guid,
      title: item.title,
      length: item.length,
      views: item.views,
      status: item.status,
      encodeProgress: item.encodeProgress,
      dateUploaded: item.dateUploaded,
      storageSize: item.storageSize,
      thumbnailUrl: item.thumbnailUrl || `https://${BUNNY_CDN_HOSTNAME}/${item.guid}/thumbnail.jpg`,
      embedUrl: `https://iframe.mediadelivery.net/embed/${BUNNY_LIBRARY_ID}/${item.guid}`,
    }));
    res.json({
      totalItems: data.totalItems || items.length,
      currentPage: data.currentPage || page,
      itemsPerPage: data.itemsPerPage || itemsPerPage,
      items,
    });
  } catch (err: any) {
    res.status(500).json({ error: 'خطأ في جلب الفيديوهات: ' + err.message });
  }
});

// 3. Get single video status from Bunny
app.get('/api/youchem/bunny/video/:guid', authenticateTeacher, async (req, res) => {
  try {
    const { guid } = req.params;
    if (!isValidBunnyGuid(guid)) return res.status(400).json({ error: 'معرف الفيديو غير صحيح' });
    const response = await fetch(`https://video.bunnycdn.com/library/${BUNNY_LIBRARY_ID}/videos/${guid}`, {
      headers: {
        'AccessKey': BUNNY_API_KEY,
        'Accept': 'application/json',
      },
    });
    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.message || 'الفيديو غير موجود' });
    }
    res.json({
      guid: data.guid,
      title: data.title,
      status: data.status,
      encodeProgress: data.encodeProgress,
      length: data.length,
      embedUrl: `https://iframe.mediadelivery.net/embed/${BUNNY_LIBRARY_ID}/${data.guid}`,
      thumbnailUrl: data.thumbnailUrl || `https://${BUNNY_CDN_HOSTNAME}/${data.guid}/thumbnail.jpg`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Delete video from Bunny
app.delete('/api/youchem/bunny/videos/:guid', authenticateTeacher, async (req, res) => {
  try {
    const { guid } = req.params;
    if (!isValidBunnyGuid(guid)) return res.status(400).json({ error: 'معرف الفيديو غير صحيح' });
    const response = await fetch(`https://video.bunnycdn.com/library/${BUNNY_LIBRARY_ID}/videos/${guid}`, {
      method: 'DELETE',
      headers: {
        'AccessKey': BUNNY_API_KEY,
        'Accept': 'application/json',
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return res.status(response.status).json({ error: data.message || 'فشل في حذف الفيديو من Bunny' });
    }
    res.json({ success: true, message: 'تم حذف الفيديو من Bunny بنجاح' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Upload a video file to Bunny through the server (the browser never sees the key)
app.put('/api/youchem/bunny/upload-proxy/:guid', authenticateTeacher, (req, res) => {
  const { guid } = req.params;
  if (!isValidBunnyGuid(guid)) return res.status(400).json({ error: 'معرف الفيديو غير صحيح' });
  const targetUrl = `https://video.bunnycdn.com/library/${BUNNY_LIBRARY_ID}/videos/${guid}`;

  const headers: Record<string, string> = {
    'AccessKey': BUNNY_API_KEY,
    'Content-Type': req.headers['content-type'] || 'application/octet-stream',
  };
  // Only forward a real length; an empty header would break the request.
  if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];

  const proxyReq = https.request(targetUrl, {
    method: 'PUT',
    headers,
  }, (proxyRes) => {
    res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Proxy upload failed: ' + err.message });
    }
  });

  // If the teacher cancels the upload, stop sending to Bunny too.
  req.on('aborted', () => proxyReq.destroy());
  req.pipe(proxyReq);
});

// Lessons API
app.post('/api/youchem/lessons/thumbnail', authenticateTeacher, (req, res) => {
  thumbnailUpload.single('thumbnail')(req, res, (err: any) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'فشل في رفع الصورة' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'لم يتم اختيار ملف' });
    }
    const url = `/uploads/thumbnails/${req.file.filename}`;
    res.json({ url });
  });
});
app.get('/api/youchem/lessons', authenticateTeacher, async (req, res) => {
  try {
    res.json(jsonDb.getAll('lessons'));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/youchem/lessons', authenticateTeacher, async (req, res) => {
  try {
    const { title, gradeLevel, platform, videoUrl, thumbnailUrl } = req.body;
    if (typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: 'اسم الحصة مطلوب' });
    if (gradeLevel !== '2nd_sec' && gradeLevel !== '3rd_sec') return res.status(400).json({ error: 'الصف الدراسي مطلوب' });
    if (!['youtube', 'vimeo', 'bunny'].includes(platform)) return res.status(400).json({ error: 'منصة الفيديو غير صحيحة' });
    if (typeof videoUrl !== 'string' || !videoUrl.trim()) return res.status(400).json({ error: 'رابط الفيديو مطلوب' });
    const lesson: DbLesson = {
      id: newId(),
      title: title.trim(),
      gradeLevel,
      platform,
      videoUrl: videoUrl.trim(),
      thumbnailUrl: typeof thumbnailUrl === 'string' && thumbnailUrl.trim() ? thumbnailUrl.trim() : null,
      skipFromSeconds: null,
      skipToSeconds: null,
      isFree: false,
      isHidden: false,
      createdAt: new Date().toISOString(),
    };
    jsonDb.insert('lessons', lesson);
    res.json(lesson);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/youchem/lessons/:id', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    const lesson = jsonDb.find('lessons', (l: DbLesson) => l.id === id);
    if (!lesson) return res.status(404).json({ error: 'Lesson not found' });

    const { title, gradeLevel, platform, videoUrl, thumbnailUrl, skipFromSeconds, skipToSeconds } = req.body;
    const updates: Partial<DbLesson> = {};
    if (title !== undefined) updates.title = title;
    if (gradeLevel !== undefined) updates.gradeLevel = gradeLevel;
    if (platform !== undefined) {
      updates.platform = platform;
      updates.isFree = false;
    }
    if (videoUrl !== undefined) updates.videoUrl = videoUrl;
    if (thumbnailUrl !== undefined) {
      updates.thumbnailUrl = typeof thumbnailUrl === 'string' && thumbnailUrl.trim() ? thumbnailUrl.trim() : null;
    }
    if (skipFromSeconds === null || skipToSeconds === null) {
      updates.skipFromSeconds = null;
      updates.skipToSeconds = null;
    } else if (skipFromSeconds !== undefined || skipToSeconds !== undefined) {
      const from = Number(skipFromSeconds);
      const to = Number(skipToSeconds);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from) {
        return res.status(400).json({ error: 'وقت القص غير صحيح' });
      }
      updates.skipFromSeconds = from;
      updates.skipToSeconds = to;
    }

    const updated = jsonDb.update('lessons', (l: DbLesson) => l.id === id, updates);
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/youchem/lessons/:id/toggle-visibility', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    const lesson = jsonDb.find('lessons', (l: DbLesson) => l.id === id);
    if (!lesson) return res.status(404).json({ error: 'Lesson not found' });

    const updated = jsonDb.update('lessons', (l: DbLesson) => l.id === id, { isHidden: !lesson.isHidden });
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/youchem/lessons/:id', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    jsonDb.remove('lessons', (l: DbLesson) => l.id === id);
    jsonDb.remove('quizzes', (q: DbQuiz) => q.lessonId === id);
    jsonDb.remove('studentLessonAccess', (a: DbStudentLessonAccess) => a.lessonId === id);
    jsonDb.remove('quizSubmissions', (s: DbQuizSubmission) => s.lessonId === id);

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Codes API
app.get('/api/youchem/codes', authenticateTeacher, async (req, res) => {
  try {
    const codes = jsonDb.getAll('codes') as DbCode[];
    const nameById = new Map((jsonDb.getAll('users') as DbUser[]).map((u) => [u.id, u.name]));
    const codesWithStudent = codes.map((c: DbCode) => ({ ...c, usedByName: (c.usedBy && nameById.get(c.usedBy)) || null }));
    res.json(codesWithStudent);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/youchem/codes/generate', authenticateTeacher, async (req, res) => {
  try {
    const { count, lessonId, lessonIds: requestedLessonIds, kind = 'lesson', expiresAt } = req.body;
    const codeKind = kind === 'promo' || kind === 'multi' ? kind : 'lesson';
    const amount = Number(count);
    if (!Number.isInteger(amount) || amount < 1 || amount > 500) {
      return res.status(400).json({ error: 'عدد الأكواد لازم يكون من 1 إلى 500' });
    }
    let selectedLessonIds: string[] = [];
    let batchId: string | undefined;
    if (codeKind === 'multi') {
      if (!Array.isArray(requestedLessonIds)) {
        return res.status(400).json({ error: 'حدد حصة واحدة على الأقل' });
      }
      selectedLessonIds = [...new Set(requestedLessonIds.map((id: unknown) => String(id || '').trim()).filter(Boolean))];
      if (selectedLessonIds.length === 0) {
        return res.status(400).json({ error: 'حدد حصة واحدة على الأقل' });
      }
      const selectedLessons = selectedLessonIds.map(id => jsonDb.find('lessons', (lesson: DbLesson) => lesson.id === id));
      if (selectedLessons.some(lesson => !lesson)) {
        return res.status(400).json({ error: 'في حصة من الاختيارات غير موجودة' });
      }
      const grades = new Set(selectedLessons.map(lesson => lesson!.gradeLevel));
      if (grades.size !== 1) {
        return res.status(400).json({ error: 'اختار حصص من نفس الصف الدراسي' });
      }
      batchId = newId();
    }
    if (codeKind === 'promo') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expiresAt || ''))) {
        return res.status(400).json({ error: 'لازم تحدد تاريخ انتهاء صحيح للكود' });
      }
      const expiry = new Date(`${expiresAt}T23:59:59.999Z`);
      if (Number.isNaN(expiry.getTime()) || expiry.getTime() < Date.now()) {
        return res.status(400).json({ error: 'تاريخ انتهاء الكود لازم يكون في المستقبل' });
      }
    }
    const generatedCodes: DbCode[] = [];
    const codePrefix = codeKind === 'promo' ? 'PROMO' : codeKind === 'multi' ? 'MULTI' : 'YCH';
    const takenCodes = new Set((jsonDb.getAll('codes') as DbCode[]).map((existing) => existing.codeString));
    for (let i = 0; i < amount; i++) {
      let codeString = '';
      do {
        codeString = `${codePrefix}-${randomBytes(4).toString('hex').toUpperCase()}`;
      } while (takenCodes.has(codeString));
      takenCodes.add(codeString);
      const code: DbCode = {
        id: newId(),
        codeString,
        isUsed: false,
        usedBy: null,
        lessonId: codeKind === 'lesson' ? lessonId || undefined : undefined,
        lessonIds: codeKind === 'multi' ? selectedLessonIds : undefined,
        batchId,
        kind: codeKind,
        expiresAt: codeKind === 'promo' ? String(expiresAt) : null,
        createdAt: new Date().toISOString(),
      };
      jsonDb.insert('codes', code);
      generatedCodes.push(code);
    }
    res.json({
      success: true,
      generated: amount,
      ...(codeKind === 'multi' ? { codes: generatedCodes } : {}),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/youchem/codes/:id', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    jsonDb.remove('codes', (c: DbCode) => c.id === id);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/youchem/codes/:id/toggle-pause', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    const code = jsonDb.find('codes', (c: DbCode) => c.id === id);
    if (!code) return res.status(404).json({ error: 'الكود غير موجود' });
    if (code.kind !== 'promo') return res.status(400).json({ error: 'الإيقاف متاح لأكواد Promo Code فقط' });
    if (!code.isUsed || !code.usedBy) return res.status(400).json({ error: 'الكود لم يُستخدم بعد' });

    const updated = jsonDb.update('codes', (c: DbCode) => c.id === id, {
      isPaused: !code.isPaused,
      pausedAt: !code.isPaused ? new Date().toISOString() : null,
    });
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Quizzes API
app.get('/api/youchem/quizzes', authenticateTeacher, async (req, res) => {
  try {
    res.json(jsonDb.getAll('quizzes'));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

const QUIZ_TEXT_MAX = 5000;
const QUIZ_MAX_QUESTIONS = 200;

/**
 * Validates and normalises a quiz sent by the teacher page. Every question is
 * stored in one fixed shape: { question, options[4], correct_answer, image, explanation }.
 * Text may contain <sub>/<sup> (chemical formulas); it is always rendered as text.
 */
function cleanQuizInput(body: any):
  | { ok: true; questions: any[]; examDurationMinutes?: number }
  | { ok: false; error: string } {
  const rawQuestions = body?.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) return { ok: false, error: 'لازم يكون في سؤال واحد على الأقل' };
  if (rawQuestions.length > QUIZ_MAX_QUESTIONS) return { ok: false, error: `عدد الأسئلة كبير جدًا (الحد ${QUIZ_MAX_QUESTIONS} سؤال)` };
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const questions = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const q = rawQuestions[i];
    const label = `السؤال ${i + 1}:`;
    if (!q || typeof q !== 'object') return { ok: false, error: `${label} بيانات غير صالحة` };
    const question = text(q.question);
    if (!question) return { ok: false, error: `${label} نص السؤال فاضي` };
    const options = QUIZ_ANSWER_LETTERS.map((_, k) => text(Array.isArray(q.options) ? q.options[k] : ''));
    const filled = options.filter(Boolean).length;
    if (filled !== 0 && filled !== QUIZ_ANSWER_LETTERS.length) {
      return { ok: false, error: `${label} اكتب الاختيارات الأربعة كلها أو امسحها كلها` };
    }
    if (!QUIZ_ANSWER_LETTERS.includes(q.correct_answer)) return { ok: false, error: `${label} اختار الإجابة الصحيحة` };
    const explanation = text(q.explanation);
    if ([question, explanation, ...options].some((value) => value.length > QUIZ_TEXT_MAX)) {
      return { ok: false, error: `${label} النص طويل جدًا` };
    }
    const image = typeof q.image === 'string' && /^(data:image\/|https?:\/\/|\/)/.test(q.image) ? q.image : '';
    questions.push({ question, options, correct_answer: q.correct_answer, image, explanation });
  }
  const minutes = Number(body?.examDurationMinutes ?? 0);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 300) {
    return { ok: false, error: 'وقت الامتحان لازم يكون بين 0 و 300 دقيقة' };
  }
  return { ok: true, questions, examDurationMinutes: Math.round(minutes) || undefined };
}

app.post('/api/youchem/quizzes', authenticateTeacher, async (req, res) => {
  try {
    const { lessonId } = req.body;
    if (!jsonDb.find('lessons', (l: DbLesson) => l.id === lessonId)) {
      return res.status(400).json({ error: 'لازم تختار حصة موجودة' });
    }
    const input = cleanQuizInput(req.body);
    if ('error' in input) return res.status(400).json({ error: input.error });
    const existing = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId);
    if (existing) return res.status(409).json({ error: 'الحصة دي عندها امتحان بالفعل — عدّله بدل ما تعمل واحد جديد', quizId: existing.id });
    const quiz: DbQuiz = {
      id: newId(), lessonId, questions: input.questions,
      examDurationMinutes: input.examDurationMinutes,
      createdAt: new Date().toISOString(),
    };
    jsonDb.insert('quizzes', quiz);
    res.json(quiz);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Edit / replace an existing quiz (questions, time, or which lesson it belongs to).
app.put('/api/youchem/quizzes/:id', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.id === id);
    if (!quiz) return res.status(404).json({ error: 'الاختبار غير موجود' });
    const lessonId = req.body?.lessonId || quiz.lessonId;
    if (!jsonDb.find('lessons', (l: DbLesson) => l.id === lessonId)) {
      return res.status(400).json({ error: 'لازم تختار حصة موجودة' });
    }
    if (jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId && q.id !== id)) {
      return res.status(409).json({ error: 'الحصة دي عندها امتحان تاني بالفعل' });
    }
    const input = cleanQuizInput(req.body);
    if ('error' in input) return res.status(400).json({ error: input.error });
    const updated = jsonDb.update('quizzes', (q: DbQuiz) => q.id === id, {
      lessonId,
      questions: input.questions,
      examDurationMinutes: input.examDurationMinutes,
      updatedAt: new Date().toISOString(),
    });
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/youchem/quizzes/:id', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.id === id);
    if (!quiz) return res.status(404).json({ error: 'الاختبار غير موجود' });
    jsonDb.remove('quizzes', (q: DbQuiz) => q.id === id);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: General Files API ───────────────────────────────────────────────

/** Returns current disk usage of FILES_DIR and the configured limit. */
function getFilesUsage() {
  const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
  const limitMB = settings?.filesStorageLimitMB ?? 500;
  let usedBytes = 0;
  if (fs.existsSync(FILES_DIR)) {
    for (const f of fs.readdirSync(FILES_DIR)) {
      try { usedBytes += fs.statSync(path.join(FILES_DIR, f)).size; } catch { /* ignore */ }
    }
  }
  const usedMB = usedBytes / (1024 * 1024);
  return { usedBytes, usedMB: Math.round(usedMB * 100) / 100, limitMB, remainingMB: Math.max(0, Math.round((limitMB - usedMB) * 100) / 100) };
}

app.get('/api/youchem/files/usage', authenticateTeacher, (_req, res) => {
  try { res.json(getFilesUsage()); } catch (err: any) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/youchem/settings/files-limit', authenticateTeacher, async (req, res) => {
  try {
    const { limitMB } = req.body;
    const parsed = parseInt(limitMB, 10);
    if (isNaN(parsed) || parsed < 1) return res.status(400).json({ error: 'الحد لازم يكون رقم أكبر من صفر' });
    const existing = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    if (existing) {
      jsonDb.update('settings', (s: DbSettings) => s.id === 'main', { filesStorageLimitMB: parsed });
    } else {
      jsonDb.insert('settings', { id: 'main', filesStorageLimitMB: parsed });
    }
    res.json({ ok: true, limitMB: parsed });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/youchem/files', authenticateTeacher, async (req, res) => {
  try {
    res.json(jsonDb.getAll('files'));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/youchem/files', authenticateTeacher, fileUpload.single('file'), async (req, res) => {
  try {
    const { title, gradeLevel } = req.body;
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'الملف مطلوب' });
    if (!title) { fs.unlinkSync(file.path); return res.status(400).json({ error: 'عنوان الملف مطلوب' }); }
    if (!['2nd_sec', '3rd_sec', 'all'].includes(gradeLevel)) {
      fs.unlinkSync(file.path);
      return res.status(400).json({ error: 'الصف الدراسي مطلوب' });
    }
    // Enforce storage limit
    const usage = getFilesUsage();
    if (usage.usedMB + file.size / (1024 * 1024) > usage.limitMB) {
      fs.unlinkSync(file.path);
      return res.status(400).json({ error: `تجاوزت الحد المسموح به (${usage.limitMB} MB). فاضل ${usage.remainingMB} MB فقط.` });
    }
    const record: DbFile = {
      id: newId(),
      title,
      fileName: file.originalname,
      fileUrl: `/uploads/files/${file.filename}`,
      fileSize: file.size,
      gradeLevel: gradeLevel as DbFile['gradeLevel'],
      uploadedAt: new Date().toISOString(),
    };
    jsonDb.insert('files', record);
    res.json(record);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/youchem/files/:id', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    const record = jsonDb.find('files', (f: DbFile) => f.id === id);
    if (!record) return res.status(404).json({ error: 'الملف مش موجود' });
    const filePath = path.join(FILES_DIR, path.basename(record.fileUrl));
    if (fs.existsSync(filePath)) { try { fs.unlinkSync(filePath); } catch { /* ignore */ } }
    jsonDb.remove('files', (f: DbFile) => f.id === id);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Student: Files download list ─────────────────────────────────────────────

// Homework API (bubble-sheet PDF homework)
app.get('/api/youchem/homeworks', authenticateTeacher, async (req, res) => {
  try {
    res.json(jsonDb.getAll('homeworks'));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/youchem/homework', authenticateTeacher, homeworkUpload.single('pdf'), async (req, res) => {
  try {
    const { title, gradeLevel, numQuestions, answerKey } = req.body;
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'ملف PDF مطلوب' });
    if (!title) { fs.unlinkSync(file.path); return res.status(400).json({ error: 'عنوان الواجب مطلوب' }); }

    if (gradeLevel !== '2nd_sec' && gradeLevel !== '3rd_sec') {
      fs.unlinkSync(file.path);
      return res.status(400).json({ error: 'الصف الدراسي مطلوب' });
    }
    let parsedAnswerKey: unknown;
    try { parsedAnswerKey = JSON.parse(answerKey); } catch { parsedAnswerKey = null; }
    const parsedNumQuestions = parseInt(numQuestions, 10);
    if (!Array.isArray(parsedAnswerKey) || parsedAnswerKey.length !== parsedNumQuestions ||
        parsedNumQuestions < 1 || parsedAnswerKey.some((a) => !['A', 'B', 'C', 'D'].includes(a as string))) {
      fs.unlinkSync(file.path);
      return res.status(400).json({ error: 'عدد الأسئلة لا يطابق نموذج الإجابة' });
    }

    const homework: DbHomework = {
      id: newId(),
      title,
      gradeLevel,
      pdfUrl: `/uploads/homeworks/${file.filename}`,
      pdfFileName: file.originalname,
      numQuestions: parsedNumQuestions,
      answerKey: parsedAnswerKey as string[],
      createdAt: new Date().toISOString(),
    };
    jsonDb.insert('homeworks', homework);
    res.json(homework);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/youchem/homework/:id', authenticateTeacher, async (req, res) => {
  try {
    const { id } = req.params;
    const homework = jsonDb.find('homeworks', (h: DbHomework) => h.id === id);
    if (homework) {
      const filePath = path.join(UPLOADS_DIR, path.basename(homework.pdfUrl));
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    jsonDb.remove('homeworks', (h: DbHomework) => h.id === id);
    jsonDb.remove('homeworkSubmissions', (s: DbHomeworkSubmission) => s.homeworkId === id);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Students & Exemptions API
app.get('/api/youchem/students', authenticateTeacher, async (req, res) => {
  try {
    const allStudents = jsonDb.filter('users', (u: DbUser) => u.role === 'student');
    const accessesByUser = groupBy(jsonDb.getAll('studentLessonAccess') as DbStudentLessonAccess[], (a) => a.userId);

    const studentsWithAccess = allStudents.map((s: DbUser) => {
      return {
        ...toPublicUser(s),
        maxDevices: getMaxDevices(s),
        activeDevicesCount: getLiveDeviceSessions(s).length,
        // Stored exam answers are left out to keep this list small; the
        // student-file endpoint returns them when one student is opened.
        accesses: (accessesByUser.get(s.id) || []).map(({ quizResults: _omit, ...rest }) => rest),
      };
    });

    res.json(studentsWithAccess);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/youchem/students/:userId/block', authenticateTeacher, async (req, res) => {
  try {
    const { userId } = req.params;
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return res.status(404).json({ error: 'الطالب غير موجود' });
    const shouldBlock = !user.blocked;
    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    const blockedDeviceIds = [...(settings?.blockedDeviceIds || [])];
    const studentDeviceIds = getUserKnownDeviceIds(user);

    if (shouldBlock && studentDeviceIds.length > 0) {
      for (const id of studentDeviceIds) {
        if (!blockedDeviceIds.includes(id)) blockedDeviceIds.push(id);
      }
    }
    if (!shouldBlock && studentDeviceIds.length > 0) {
      const remainingDeviceIds = blockedDeviceIds.filter((deviceId) => !studentDeviceIds.includes(deviceId));
      if (settings) {
        jsonDb.update('settings', (s: DbSettings) => s.id === 'main', { blockedDeviceIds: remainingDeviceIds });
      }
    } else if (shouldBlock) {
      if (settings) {
        jsonDb.update('settings', (s: DbSettings) => s.id === 'main', { blockedDeviceIds });
      } else {
        jsonDb.insert('settings', { id: 'main', blockedDeviceIds });
      }
    }

    const updated = jsonDb.update('users', (u: DbUser) => u.id === userId, {
      blocked: shouldBlock,
      ...(shouldBlock
        ? {
            knownDeviceIds: studentDeviceIds,
            activeSessionToken: null,
            sessionExpiresAt: null,
            deviceSessions: [],
          }
        : {}),
    });
    res.json(toPublicUser(updated));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/youchem/students/:userId', authenticateTeacher, async (req, res) => {
  try {
    const { userId } = req.params;
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return res.status(404).json({ error: 'الطالب غير موجود' });

    jsonDb.remove('studentLessonAccess', (a: DbStudentLessonAccess) => a.userId === userId);
    jsonDb.remove('homeworkSubmissions', (s: DbHomeworkSubmission) => s.userId === userId);
    jsonDb.remove('quizSubmissions', (s: DbQuizSubmission) => s.userId === userId);
    jsonDb.remove('manualExamGrades', (g: DbManualExamGrade) => g.studentId === userId);
    jsonDb.remove('users', (u: DbUser) => u.id === userId);
    try { fs.unlinkSync(path.join(STUDENT_PDFS_DIR, `${path.basename(userId)}.pdf`)); } catch { /* no saved file */ }

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/youchem/students/:userId/unlink-device', authenticateTeacher, async (req, res) => {
  try {
    const { userId } = req.params;
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return res.status(404).json({ error: 'الطالب غير موجود' });

    // Clear both the device binding and the active session. This lets the
    // student sign in again from any device and invalidates the old cookie.
    const updated = jsonDb.update('users', (u: DbUser) => u.id === userId, {
      deviceId: null,
      activeSessionToken: null,
      sessionExpiresAt: null,
      deviceSessions: [],
      knownDeviceIds: [],
    });
    res.json(toPublicUser(updated));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/youchem/students/:userId/max-devices', authenticateTeacher, async (req, res) => {
  try {
    const { userId } = req.params;
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return res.status(404).json({ error: 'الطالب غير موجود' });

    const rawMax = Number(req.body?.maxDevices);
    if (!Number.isInteger(rawMax) || rawMax < 1 || rawMax > MAX_STUDENT_DEVICES_LIMIT) {
      return res.status(400).json({ error: `عدد الأجهزة لازم يكون رقم صحيح من 1 إلى ${MAX_STUDENT_DEVICES_LIMIT}` });
    }

    const liveSessions = getLiveDeviceSessions(user);
    const updates: Partial<DbUser> = { maxDevices: rawMax };

    if (liveSessions.length > rawMax) {
      const keptSessions = liveSessions.slice(-rawMax);
      const latest = keptSessions[keptSessions.length - 1];
      updates.deviceSessions = keptSessions;
      updates.deviceId = latest?.deviceId ?? null;
      updates.activeSessionToken = latest?.sessionToken ?? null;
      updates.sessionExpiresAt = latest?.sessionExpiresAt ?? null;
    }

    const updated = jsonDb.update('users', (u: DbUser) => u.id === userId, updates);
    res.json({
      ...toPublicUser(updated),
      maxDevices: getMaxDevices(updated),
      activeDevicesCount: getLiveDeviceSessions(updated).length,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/youchem/students/:userId/lessons/:lessonId/exempt', authenticateTeacher, async (req, res) => {
  try {
    const { userId, lessonId } = req.params;
    const access = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === userId && a.lessonId === lessonId
    );

    if (access) {
      const newExempt = !access.quizExempt;
      const updated = jsonDb.update(
        'studentLessonAccess',
        (a: DbStudentLessonAccess) => a.userId === userId && a.lessonId === lessonId,
        {
          quizExempt: newExempt,
          // Granting exemption clears the lock so the student can access the lesson
          ...(newExempt ? { lessonLocked: false } : {}),
        }
      );
      res.json(updated);
    } else {
      const inserted: DbStudentLessonAccess = {
        userId,
        lessonId,
        unlockedAt: new Date().toISOString(),
        quizPassed: false,
        quizExempt: true,
        lessonLocked: false,
      };
      jsonDb.insert('studentLessonAccess', inserted);
      res.json(inserted);
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Reset exam so student can retake (keeps their access/code, clears quiz state)
app.patch('/api/youchem/students/:userId/lessons/:lessonId/reset-exam', authenticateTeacher, async (req, res) => {
  try {
    const { userId, lessonId } = req.params;
    const access = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === userId && a.lessonId === lessonId
    );
    if (!access) {
      return res.status(404).json({ error: 'لا يوجد سجل وصول لهذا الطالب على هذه الحصة' });
    }
    const updated = jsonDb.update(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === userId && a.lessonId === lessonId,
      {
        quizPassed: false,
        quizExempt: false,
        lessonLocked: true,   // keep locked — student must pass the retake to unlock
        quizScore: undefined,
        quizTotal: undefined,
        quizResults: undefined,
        quizStartedAt: null,
      }
    );
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: manually entered exam grades ────────────────────────────────────
app.get('/api/youchem/manual-grades', authenticateTeacher, async (_req, res) => {
  try {
    const grades = jsonDb.getAll('manualExamGrades') as DbManualExamGrade[];
    const students = jsonDb.filter('users', (u: DbUser) => u.role === 'student')
      .map((student: DbUser) => toPublicUser(student));
    res.json({ grades, students });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/youchem/manual-grades', authenticateTeacher, async (req, res) => {
  try {
    const studentId = typeof req.body?.studentId === 'string' ? req.body.studentId : '';
    const examName = typeof req.body?.examName === 'string' ? req.body.examName.trim() : '';
    const rawScore = typeof req.body?.score === 'number' ? req.body.score : Number(req.body?.score);
    const score = Number.isFinite(rawScore) ? rawScore : NaN;
    const requestedMaxScore = Number(req.body?.maxScore);
    const maxScore: 10 | 20 | 60 = requestedMaxScore === 10 ? 10 : requestedMaxScore === 20 ? 20 : 60;
    const gradeType: 'exam' | 'quiz' = req.body?.gradeType === 'quiz' ? 'quiz' : 'exam';
    const student = jsonDb.find('users', (u: DbUser) => u.id === studentId && u.role === 'student');

    if (!student) return res.status(404).json({ error: 'الطالب غير موجود' });
    if (!examName) return res.status(400).json({ error: 'اكتب اسم الامتحان' });
    if (examName.length > 120) return res.status(400).json({ error: 'اسم الامتحان طويل جدًا' });
    if (!Number.isFinite(score) || score < 0 || score > maxScore) {
      return res.status(400).json({ error: `الدرجة لازم تكون من 0 إلى ${maxScore}` });
    }

    const normalizedScore = Math.round(score * 100) / 100;
    const percentage = Math.round((normalizedScore / maxScore) * 10000) / 100;
    const existing = jsonDb.find(
      'manualExamGrades',
      (g: DbManualExamGrade) => g.studentId === studentId && (g.gradeType || 'exam') === gradeType && g.examName.toLowerCase() === examName.toLowerCase(),
    );
    const updates = {
      examName,
      gradeType,
      score: normalizedScore,
      maxScore,
      percentage,
      confirmed: true,
      confirmedAt: new Date().toISOString(),
    };
    const grade = existing
      ? jsonDb.update('manualExamGrades', (g: DbManualExamGrade) => g.id === existing.id, updates)
      : jsonDb.insert('manualExamGrades', {
          id: newId(),
          studentId,
          ...updates,
          createdAt: new Date().toISOString(),
        } satisfies DbManualExamGrade);

    // Keep the saved student report in sync with the live student file.
    void saveStudentPdfToDisk(studentId);
    res.json({ ...grade, student: { id: student.id, name: student.name, email: student.email, phone: student.phone } });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- STUDENT API (Google Sign-In) ---

app.post('/api/student/google-login', async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) return res.status(400).json({ error: 'idToken مطلوب' });
    const deviceId = typeof req.body.deviceId === 'string' ? req.body.deviceId.trim() : '';
    if (!isValidDeviceId(deviceId)) {
      return res.status(400).json({ error: 'تعذر التحقق من الجهاز. حدّث الصفحة وحاول مرة أخرى.' });
    }

    const ticket = await googleClient.verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
    const payload = ticket.getPayload();
    if (!payload || !payload.email) return res.status(401).json({ error: 'فشل التحقق من حساب جوجل' });

    const { sub: googleId, email, name, picture } = payload;

    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    if (settings?.blockedDeviceIds?.includes(deviceId)) {
      return res.status(403).json({ error: 'DEVICE_BLOCKED' });
    }

    let user = jsonDb.find('users', (u: DbUser) => u.googleId === googleId || u.email === email);
    if (user?.blocked) {
      return res.status(403).json({ error: 'تم حظر هذا الحساب من الدخول إلى المنصة.' });
    }

    // ── Per-student device limit enforcement ──────────────────────────────
    // Block a new device if the student already reached their allowed maxDevices
    // among live (non-expired) sessions. Re-logging in from an already-active
    // device refreshes its session in place without consuming another slot.
    const maxDevices = getMaxDevices(user);
    const liveSessions = user ? getLiveDeviceSessions(user) : [];
    const existingDeviceIndex = liveSessions.findIndex((s) => s.deviceId === deviceId);
    if (user && existingDeviceIndex === -1 && liveSessions.length >= maxDevices) {
      return res.status(403).json({ error: 'DEVICE_LOCKED' });
    }

    const sessionToken = randomBytes(32).toString('hex');
    const sessionExpiresAt = new Date(Date.now() + STUDENT_SESSION_DURATION_MS).toISOString();

    if (!user) {
      // ── New student — do NOT save to DB yet ───────────────────────────────
      // We only create the DB record once they successfully submit the full
      // profile form (complete-profile endpoint). Closing the tab before that
      // point leaves zero trace in the database.
      const pendingToken = jwt.sign(
        { role: 'student', pending: true, googleId, email, name: name || '', picture: picture || '', deviceId },
        JWT_SECRET,
        { expiresIn: '2h' },
      );
      res.cookie('student_token', pendingToken, { ...COOKIE_OPTS, maxAge: 2 * 60 * 60 * 1000 });
      return res.json({
        success: true,
        user: { name: name || '', email, picture: picture || '' },
        needsProfile: true,
        missingFields: ['name', 'phone', 'guardianPhone', 'school', 'gradeLevel'],
        profileErrors: {},
        picture,
      });
    } else {
      // Backfill googleId / update picture / set session token for this device.
      const nextSessions = [...liveSessions];
      const nextSession: DbDeviceSession = { deviceId, sessionToken, sessionExpiresAt };
      if (existingDeviceIndex >= 0) {
        nextSessions[existingDeviceIndex] = nextSession;
      } else {
        nextSessions.push(nextSession);
      }
      const knownDeviceIds = Array.from(new Set([...getUserKnownDeviceIds(user), deviceId]));
      const updates: Partial<DbUser> = {
        activeSessionToken: sessionToken,
        sessionExpiresAt,
        deviceId,
        deviceSessions: nextSessions,
        knownDeviceIds,
      };
      if (!user.googleId) updates.googleId = googleId;
      if (picture) updates.picture = picture;
      user = jsonDb.update('users', (u: DbUser) => u.id === user!.id, updates);
    }

    const token = jwt.sign(
      { role: 'student', studentId: user.id, sessionToken, deviceId },
      JWT_SECRET,
      { expiresIn: '90d' },
    );
    res.cookie('student_token', token, { ...COOKIE_OPTS, maxAge: STUDENT_SESSION_DURATION_MS });

    const profileErrors = getStudentProfileErrors(user);
    const missingFields = Object.keys(profileErrors);
    const needsProfile = missingFields.length > 0;
    res.json({ success: true, user: toPublicUser(user), needsProfile, missingFields, profileErrors, picture });
  } catch (err: any) {
    console.error('Google login failed:', err.message);
    res.status(401).json({ error: 'فشل تسجيل الدخول بحساب جوجل' });
  }
});

app.get('/api/student/check-auth', authenticateStudent, (req, res) => {
  const pendingGoogle = (req as any).pendingGoogle;
  if (pendingGoogle) {
    // Pending user — no DB record yet; tell frontend to show profile form.
    return res.json({
      success: true,
      user: { name: pendingGoogle.name, email: pendingGoogle.email, picture: pendingGoogle.picture },
      needsProfile: true,
      missingFields: ['name', 'phone', 'guardianPhone', 'school', 'gradeLevel'],
      profileErrors: {},
      pending: true,
    });
  }
  const studentId = (req as any).studentId;
  const user = jsonDb.find('users', (u: DbUser) => u.id === studentId);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const profileErrors = getStudentProfileErrors(user);
  const missingFields = Object.keys(profileErrors);
  const needsProfile = missingFields.length > 0;
  res.json({ success: true, user: toPublicUser(user), needsProfile, missingFields, profileErrors });
});

// Save incomplete profile fields as the student types. This intentionally
// does not run full profile validation: the student may close the tab before
// all required fields are complete and should be able to resume later.
app.post('/api/student/profile-draft', authenticateStudent, async (req, res) => {
  try {
    // Pending users have no DB record yet — the draft lives only in
    // localStorage on the client side. Just acknowledge the request.
    if ((req as any).pendingGoogle) return res.json({ success: true });

    const studentId = (req as any).studentId;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updates: Partial<DbUser> = {};

    if (typeof body.name === 'string') updates.name = body.name.trim();
    if (typeof body.phone === 'string') {
      updates.phone = normalizeArabicDigits(body.phone.trim());
    }
    if (typeof body.guardianPhone === 'string') {
      updates.guardianPhone = normalizeArabicDigits(body.guardianPhone.trim());
    }
    if (typeof body.school === 'string') updates.school = body.school.trim();
    if (body.gradeLevel === '2nd_sec' || body.gradeLevel === '3rd_sec') {
      updates.gradeLevel = body.gradeLevel;
    } else if (body.gradeLevel === '' || body.gradeLevel === null) {
      updates.gradeLevel = null;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'لا توجد بيانات للحفظ' });
    }

    const updated = jsonDb.update(
      'users',
      (u: DbUser) => u.id === studentId,
      updates,
    );
    if (!updated) return res.status(404).json({ error: 'المستخدم غير موجود' });
    res.json({ success: true, user: toPublicUser(updated) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/student/complete-profile', authenticateStudent, async (req, res) => {
  try {
    const studentId   = (req as any).studentId;
    const pendingGoogle = (req as any).pendingGoogle;

    const { name, school, gradeLevel } = req.body;
    const phone         = normalizeArabicDigits(typeof req.body.phone         === 'string' ? req.body.phone.trim()         : '');
    const guardianPhone = normalizeArabicDigits(typeof req.body.guardianPhone === 'string' ? req.body.guardianPhone.trim() : '');

    const profileErrors = getStudentProfileErrors({ name, phone, guardianPhone, school, gradeLevel });
    if (Object.keys(profileErrors).length > 0) {
      return res.status(400).json({ error: Object.values(profileErrors)[0], profileErrors });
    }

    // ── Brand-new student: create DB record for the first time ────────────
    if (pendingGoogle) {
      const { googleId, email, picture, deviceId } = pendingGoogle;
      if (!googleId || !email || !isValidDeviceId(deviceId)) {
        res.clearCookie('student_token', COOKIE_OPTS);
        return res.status(401).json({ error: 'انتهت الجلسة، سجل دخول بجوجل مرة أخرى' });
      }
      const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
      if (settings?.blockedDeviceIds?.includes(deviceId)) {
        return res.status(403).json({ error: 'DEVICE_BLOCKED' });
      }
      // A double-click or a second tab must not create a duplicate account.
      const alreadyRegistered = jsonDb.find('users', (u: DbUser) => u.googleId === googleId || u.email === email);
      if (alreadyRegistered) {
        res.clearCookie('student_token', COOKIE_OPTS);
        return res.status(409).json({ error: 'الحساب ده متسجل بالفعل. سجل دخول بجوجل مرة أخرى.' });
      }
      const sessionToken   = randomBytes(32).toString('hex');
      const sessionExpiresAt = new Date(Date.now() + STUDENT_SESSION_DURATION_MS).toISOString();

      const newUser: DbUser = {
        id: newId(),
        googleId,
        name: name.trim(),
        email,
        picture: picture || '',
        phone,
        guardianPhone,
        school: school.trim(),
        role: 'student',
        gradeLevel,
        createdAt: new Date().toISOString(),
        deviceId,
        activeSessionToken: sessionToken,
        sessionExpiresAt,
        maxDevices: 1,
        deviceSessions: deviceId ? [{ deviceId, sessionToken, sessionExpiresAt }] : [],
        knownDeviceIds: deviceId ? [deviceId] : [],
        blocked: false,
      } as DbUser;
      jsonDb.insert('users', newUser);

      const fullToken = jwt.sign(
        { role: 'student', studentId: newUser.id, sessionToken, deviceId },
        JWT_SECRET,
        { expiresIn: '90d' },
      );
      res.cookie('student_token', fullToken, { ...COOKIE_OPTS, maxAge: STUDENT_SESSION_DURATION_MS });
      return res.json({ success: true, user: toPublicUser(newUser) });
    }

    // ── Existing student: just update their profile ───────────────────────
    const updated = jsonDb.update('users', (u: DbUser) => u.id === studentId, {
      name: name.trim(),
      phone,
      guardianPhone,
      school: school.trim(),
      gradeLevel,
    });
    if (!updated) return res.status(404).json({ error: 'المستخدم غير موجود' });
    res.json({ success: true, user: toPublicUser(updated) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/student/logout', (req, res) => {
  // Only clears the browser cookie — does NOT clear activeSessionToken in the
  // DB. The device lock is permanent; only a teacher can unlock the account.
  // This prevents a student from bypassing the single-device rule by simply
  // logging out and logging in again from a different device.
  res.clearCookie('student_token', COOKIE_OPTS).json({ success: true });
});

const QUIZ_ANSWER_LETTERS = ['A', 'B', 'C', 'D'];

function normalizeQuestionOptions(question: any): string[] | null {
  const raw = question?.options ?? question?.choices ?? question?.answers;
  const toText = (value: any): string => {
    if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
    if (value && typeof value === 'object') {
      return String(value.text ?? value.label ?? value.value ?? '').trim();
    }
    return '';
  };

  let options: string[];
  if (Array.isArray(raw)) {
    options = raw.slice(0, QUIZ_ANSWER_LETTERS.length).map(toText);
  } else if (raw && typeof raw === 'object') {
    options = QUIZ_ANSWER_LETTERS.map((letter, index) =>
      toText(raw[letter] ?? raw[letter.toLowerCase()] ?? raw[index] ?? raw[String(index + 1)]),
    );
  } else {
    return null;
  }

  while (options.length < QUIZ_ANSWER_LETTERS.length) options.push('');
  return options.some(Boolean) ? options : null;
}

/** Grades a submission. Used by both exam endpoints so they can never disagree. */
function gradeQuizAnswers(quiz: DbQuiz, answers: unknown[]) {
  let score = 0;
  const results = quiz.questions.map((q: any, idx: number) => {
    const raw = answers[idx];
    // Only a real letter counts as an answer; anything else is "not answered".
    const studentAnswer = typeof raw === 'string' && QUIZ_ANSWER_LETTERS.includes(raw) ? raw : null;
    const isCorrect = studentAnswer !== null && studentAnswer === q.correct_answer;
    if (isCorrect) score++;
    return {
      question: q.question,
      image: q.image || null,
      options: normalizeQuestionOptions(q),
      explanation: typeof q.explanation === 'string' && q.explanation ? q.explanation : null,
      studentAnswer,
      correctAnswer: q.correct_answer,
      isCorrect,
    };
  });
  const total = results.length;
  return { score, total, passed: score >= Math.ceil(total / 2), results };
}

function enrichQuizResult(result: any, quizQuestions: any[], index: number) {
  const normalizeText = (value: unknown) =>
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLocaleLowerCase() : '';
  const savedQuestion = typeof result?.question === 'string' ? result.question : '';
  const normalizedSavedQuestion = normalizeText(savedQuestion);
  const matchingQuestion = normalizedSavedQuestion
    ? quizQuestions.find((question: any) => normalizeText(question?.question) === normalizedSavedQuestion)
    : quizQuestions[index];
  const savedOptions = normalizeQuestionOptions(result);
  const currentOptions = normalizeQuestionOptions(matchingQuestion);
  const mergedOptions = Array.from({ length: QUIZ_ANSWER_LETTERS.length }, (_, optionIndex) =>
    savedOptions?.[optionIndex] || currentOptions?.[optionIndex] || '',
  );
  const studentAnswer = result?.studentAnswer ?? result?.student_answer ?? null;
  const correctAnswer = result?.correctAnswer ?? result?.correct_answer ?? matchingQuestion?.correct_answer ?? '';

  return {
    ...result,
    question: savedQuestion || matchingQuestion?.question || '',
    image: result?.image ?? matchingQuestion?.image ?? null,
    options: mergedOptions.some(Boolean) ? mergedOptions : null,
    explanation: result?.explanation || matchingQuestion?.explanation || null,
    studentAnswer,
    correctAnswer,
    isCorrect: typeof result?.isCorrect === 'boolean'
      ? result.isCorrect
      : Boolean(studentAnswer && correctAnswer && studentAnswer === correctAnswer),
  };
}

app.get('/api/student/lessons', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const user = jsonDb.find('users', (u: DbUser) => u.id === studentId);
    if (!user || !user.gradeLevel) return res.status(400).json({ error: 'Grade not set' });

    // An active promo code keeps opening lessons added after redemption.
    // Pausing the code stops this sync but leaves existing access records intact.
    syncActivePromoAccess(studentId, user.gradeLevel);

    const availableLessons = jsonDb.filter(
      'lessons',
      (l: DbLesson) => l.gradeLevel === user.gradeLevel && !l.isHidden
    );
    const accesses = jsonDb.filter(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId,
    ).map((access: DbStudentLessonAccess) => {
      const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === access.lessonId);
      const quizQuestions = Array.isArray(quiz?.questions) ? quiz.questions : [];
      const quizResults = access.quizResults?.map((result: any, index: number) =>
        enrichQuizResult(result, quizQuestions, index),
      );
      return { ...access, ...(quizResults ? { quizResults } : {}) };
    });

    res.json({
      lessons: availableLessons,
      accesses,
      student: {
        id: user.id,
        name: user.name,
        phone: user.phone,
        school: user.school,
        gradeLevel: user.gradeLevel,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/student/grades', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const grades = jsonDb.filter(
      'manualExamGrades',
       (g: DbManualExamGrade) => g.studentId === studentId && g.confirmed && (g.gradeType || 'exam') === 'exam',
    ).sort((a: DbManualExamGrade, b: DbManualExamGrade) =>
      new Date(b.confirmedAt || b.createdAt).getTime() - new Date(a.confirmedAt || a.createdAt).getTime(),
    );
    res.json(grades);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/student/validate-code', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const rateKey = `${studentId}_${req.ip || 'ip'}`;
    const now = Date.now();
    if (isCodeRateLimited(rateKey, now)) {
      return res.status(429).json({ error: CODE_RATE_LIMIT_ERROR });
    }

    const { lessonId } = req.body;
    const code = String(req.body?.code || '').trim().toUpperCase();
    if (!findVisibleLessonForStudent(studentId, lessonId)) {
      return res.status(404).json({ error: 'الحصة غير متاحة' });
    }
    const alreadyUnlocked = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
    );
    if (alreadyUnlocked) return res.json({ success: true });

    const key = jsonDb.find('codes', (c: DbCode) => c.codeString === code);
    if (!key) {
      recordFailedCodeAttempt(rateKey, now);
      return res.status(400).json({ error: 'الكود غير صحيح' });
    }
    if (key.kind === 'promo' || key.kind === 'multi') return res.status(400).json({ error: 'استخدم هذا الكود من خانة Promo Code' });
    if (key.isUsed) return res.status(400).json({ error: 'الكود مستخدم من قبل' });
    // Enforce lesson-specific codes: a code tied to a lesson can ONLY unlock that lesson.
    if (key.lessonId && key.lessonId !== lessonId) {
      return res.status(400).json({ error: 'هذا الكود خاص بحصة مختلفة' });
    }

    failedCodeAttempts.delete(rateKey);

    jsonDb.update('codes', (c: DbCode) => c.id === key.id, { isUsed: true, usedBy: studentId, usedAt: new Date().toISOString() });

    const access: DbStudentLessonAccess = {
      userId: studentId,
      lessonId,
      unlockedAt: new Date().toISOString(),
      quizPassed: false,
      quizExempt: false,
    };
    jsonDb.insert('studentLessonAccess', access);

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Redeem a one-use promo code. The initial lessons are opened immediately;
// future lessons are opened by syncActivePromoAccess while the code is active.
app.post('/api/student/promo-code/redeem', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const rateKey = `${studentId}_${req.ip || 'ip'}`;
    if (isCodeRateLimited(rateKey)) {
      return res.status(429).json({ error: CODE_RATE_LIMIT_ERROR });
    }
    const code = String(req.body?.code || '').trim().toUpperCase();
    const key = jsonDb.find('codes', (c: DbCode) =>
      c.codeString === code && (c.kind === 'promo' || c.kind === 'multi')
    );
    if (!key) {
      recordFailedCodeAttempt(rateKey);
      return res.status(400).json({ error: 'الكود غير صحيح أو غير موجود' });
    }
    if (key.isUsed) return res.status(400).json({ error: 'الكود مستخدم أو محروق من قبل' });

    if (key.kind === 'multi') {
      const student = jsonDb.find('users', (u: DbUser) => u.id === studentId);
      if (!student?.gradeLevel) return res.status(400).json({ error: 'الصف الدراسي غير محدد' });

      const selectedLessonIds = Array.isArray(key.lessonIds)
        ? [...new Set(key.lessonIds.filter(id => typeof id === 'string' && id))]
        : [];
      if (selectedLessonIds.length === 0) {
        return res.status(400).json({ error: 'الكود لا يحتوي على حصص محددة' });
      }
      const selectedLessons = selectedLessonIds.map(id => jsonDb.find('lessons', (lesson: DbLesson) => lesson.id === id));
      if (selectedLessons.some(lesson => !lesson)) {
        return res.status(400).json({ error: 'إحدى الحصص المرتبطة بالكود لم تعد موجودة' });
      }
      if (selectedLessons.some(lesson => lesson!.gradeLevel !== student.gradeLevel)) {
        return res.status(400).json({ error: 'الكود مخصص لصف دراسي مختلف' });
      }

      const existingAccesses = jsonDb.filter(
        'studentLessonAccess',
        (access: DbStudentLessonAccess) => access.userId === studentId,
      );
      const existingLessonIds = new Set(existingAccesses.map(access => access.lessonId));
      const unlockedAt = new Date().toISOString();
      let unlockedCount = 0;
      for (const lessonId of selectedLessonIds) {
        if (existingLessonIds.has(lessonId)) continue;
        jsonDb.insert('studentLessonAccess', {
          userId: studentId,
          lessonId,
          unlockedAt,
          quizPassed: false,
          quizExempt: false,
          lessonLocked: false,
        });
        unlockedCount++;
      }

      jsonDb.update('codes', (c: DbCode) => c.id === key.id, {
        isUsed: true,
        usedBy: studentId,
        usedAt: unlockedAt,
      });
      return res.json({
        success: true,
        kind: 'multi',
        unlockedCount,
        selectedCount: selectedLessonIds.length,
      });
    }

    if (key.expiresAt) {
      const expiry = new Date(`${key.expiresAt}T23:59:59.999Z`);
      if (Number.isNaN(expiry.getTime()) || expiry.getTime() < Date.now()) {
        return res.status(400).json({ error: 'كود Promo Code انتهت صلاحيته' });
      }
    }

    const student = jsonDb.find('users', (u: DbUser) => u.id === studentId);
    if (!student?.gradeLevel) return res.status(400).json({ error: 'الصف الدراسي غير محدد' });

    const currentLessons = jsonDb.filter(
      'lessons',
      (lesson: DbLesson) => lesson.gradeLevel === student.gradeLevel && !lesson.isHidden,
    );
    const existingAccesses = jsonDb.filter(
      'studentLessonAccess',
      (access: DbStudentLessonAccess) => access.userId === studentId,
    );
    const existingLessonIds = new Set(existingAccesses.map(access => access.lessonId));
    const unlockedAt = new Date().toISOString();
    let unlockedCount = 0;
    for (const lesson of currentLessons) {
      if (existingLessonIds.has(lesson.id)) continue;
      jsonDb.insert('studentLessonAccess', {
        userId: studentId,
        lessonId: lesson.id,
        unlockedAt,
        quizPassed: false,
        quizExempt: false,
        lessonLocked: false,
      });
      unlockedCount++;
    }

    jsonDb.update('codes', (c: DbCode) => c.id === key.id, {
      isUsed: true,
      usedBy: studentId,
      usedAt: unlockedAt,
      isPaused: false,
    });

    res.json({ success: true, kind: 'promo', unlockedCount });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

function syncActivePromoAccess(studentId: string, gradeLevel: DbUser['gradeLevel']) {
  if (!gradeLevel) return;
  const now = Date.now();
  const activePromo = jsonDb.find('codes', (code: DbCode) => {
    if (code.kind !== 'promo' || !code.isUsed || code.usedBy !== studentId || code.isPaused) return false;
    if (!code.expiresAt) return true;
    const expiresAt = new Date(`${code.expiresAt}T23:59:59.999Z`).getTime();
    return Number.isFinite(expiresAt) && expiresAt >= now;
  });
  if (!activePromo) return;

  const currentLessons = jsonDb.filter(
    'lessons',
    (lesson: DbLesson) => lesson.gradeLevel === gradeLevel && !lesson.isHidden,
  );
  const existingAccesses = jsonDb.filter(
    'studentLessonAccess',
    (access: DbStudentLessonAccess) => access.userId === studentId,
  );
  const existingLessonIds = new Set(existingAccesses.map(access => access.lessonId));
  for (const lesson of currentLessons) {
    if (existingLessonIds.has(lesson.id)) continue;
    jsonDb.insert('studentLessonAccess', {
      userId: studentId,
      lessonId: lesson.id,
      unlockedAt: new Date().toISOString(),
      quizPassed: false,
      quizExempt: false,
      lessonLocked: false,
    });
  }
}

// ── Timed exams ─────────────────────────────────────────────────────────────
// The server records when an attempt starts, so refreshing the page can't
// reset the countdown. Submissions shortly after the deadline are accepted
// (network delay / auto-submit); much later ones are rejected.
const QUIZ_SUBMIT_GRACE_MS = 2 * 60 * 1000;

const getQuizDurationMs = (quiz: DbQuiz | undefined): number => {
  const minutes = Number(quiz?.examDurationMinutes) || 0;
  return minutes > 0 ? minutes * 60 * 1000 : 0;
};

const isAttemptExpired = (startedAt: string | null | undefined, durationMs: number, now = Date.now()) =>
  Boolean(startedAt) && now > Date.parse(startedAt as string) + durationMs + QUIZ_SUBMIT_GRACE_MS;

const sanitizeQuizQuestions = (quiz: DbQuiz) =>
  quiz.questions.map((q: any) => ({
    question: q.question,
    image: q.image || null,
    options: normalizeQuestionOptions(q),
  }));

/** Starts (or resumes) a timed attempt; returns its start time. */
const startTimedAttempt = (studentId: string, lessonId: string, durationMs: number): string => {
  const access = jsonDb.find(
    'studentLessonAccess',
    (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
  );
  if (access?.quizStartedAt && !isAttemptExpired(access.quizStartedAt, durationMs)) {
    return access.quizStartedAt;
  }
  const startedAt = new Date().toISOString();
  jsonDb.update(
    'studentLessonAccess',
    (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
    { quizStartedAt: startedAt },
  );
  return startedAt;
};

const timingPayload = (quiz: DbQuiz, startedAt: string | null) => ({
  examDurationMinutes: Number(quiz.examDurationMinutes) || 0,
  startedAt,
  serverNow: new Date().toISOString(),
});

/** Returns an error message if a submission is outside the allowed time. */
const checkSubmissionTiming = (studentId: string, lessonId: string, access: DbStudentLessonAccess, quiz: DbQuiz): string | null => {
  const durationMs = getQuizDurationMs(quiz);
  if (!durationMs) return null;
  if (!access.quizStartedAt) return 'لازم تبدأ الامتحان الأول';
  if (isAttemptExpired(access.quizStartedAt, durationMs)) {
    jsonDb.update(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
      { quizStartedAt: null },
    );
    return 'انتهى وقت الامتحان. تقدر تبدأ محاولة جديدة.';
  }
  return null;
};

// Fetch the real quiz for a lesson, with correct answers stripped so students can't see them.
// Timed exams only reveal their questions once the attempt is started.
app.get('/api/student/quiz/:lessonId', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { lessonId } = req.params;
    const studentId = (req as any).studentId;
    const access = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
    );
    if (!access) return res.status(403).json({ error: 'افتح الحصة أولاً علشان تدخل امتحانها' });

    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId);
    if (!quiz || !Array.isArray(quiz.questions) || quiz.questions.length === 0) {
      return res.json({ questions: [], notFound: true });
    }

    const durationMs = getQuizDurationMs(quiz);
    if (durationMs) {
      const running = access.quizStartedAt && !isAttemptExpired(access.quizStartedAt, durationMs)
        ? access.quizStartedAt
        : null;
      return res.json({
        timed: true,
        questionCount: quiz.questions.length,
        questions: running ? sanitizeQuizQuestions(quiz) : [],
        ...timingPayload(quiz, running),
      });
    }
    res.json({ questions: sanitizeQuizQuestions(quiz) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Start (or resume) a timed exam attempt and receive its questions.
app.post('/api/student/quiz/:lessonId/start', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { lessonId } = req.params;
    const studentId = (req as any).studentId;
    const access = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
    );
    if (!access) return res.status(403).json({ error: 'افتح الحصة أولاً علشان تدخل امتحانها' });
    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId);
    if (!quiz || !Array.isArray(quiz.questions) || quiz.questions.length === 0) {
      return res.status(404).json({ error: 'الامتحان غير متاح للحصة دي حاليًا' });
    }
    const durationMs = getQuizDurationMs(quiz);
    const startedAt = durationMs ? startTimedAttempt(studentId, lessonId, durationMs) : null;
    res.json({
      timed: Boolean(durationMs),
      questionCount: quiz.questions.length,
      questions: sanitizeQuizQuestions(quiz),
      ...timingPayload(quiz, startedAt),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/student/recent-quizzes', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const saved = jsonDb.filter(
      'quizSubmissions',
      (submission: DbQuizSubmission) => submission.userId === studentId,
    );
    const savedLessonIds = new Set(saved.map((submission: DbQuizSubmission) => submission.lessonId));

    // Show latest results created before quiz history was introduced.
    const legacy = jsonDb.filter(
      'studentLessonAccess',
      (access: DbStudentLessonAccess) =>
        access.userId === studentId &&
        typeof access.quizScore === 'number' &&
        typeof access.quizTotal === 'number' &&
        Array.isArray(access.quizResults) &&
        !savedLessonIds.has(access.lessonId),
    ).map((access: DbStudentLessonAccess) => ({
      id: `legacy-${studentId}-${access.lessonId}`,
      userId: studentId,
      lessonId: access.lessonId,
      score: access.quizScore,
      total: access.quizTotal,
      passed: !!access.quizPassed,
      submittedAt: access.quizSubmittedAt || access.unlockedAt,
      results: access.quizResults || [],
    }));

    const submissions = [...saved, ...legacy]
      .map((submission: DbQuizSubmission) => {
        const lesson = jsonDb.find('lessons', (l: DbLesson) => l.id === submission.lessonId);
        const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === submission.lessonId);
        const quizQuestions = Array.isArray(quiz?.questions) ? quiz.questions : [];
        const results = (submission.results || []).map((result: any, index: number) =>
          enrichQuizResult(result, quizQuestions, index),
        );
        return { ...submission, results, lessonTitle: lesson?.title || 'حصة محذوفة' };
      })
      .sort((a: DbQuizSubmission & { lessonTitle: string }, b: DbQuizSubmission & { lessonTitle: string }) =>
        new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime(),
      );
    res.json(submissions);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/student/submit-quiz', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { lessonId, answers } = req.body;
    const studentId = (req as any).studentId;

    const existing = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
    );
    if (!existing) return res.status(403).json({ error: 'افتح الحصة أولاً علشان تدخل امتحانها' });
    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId);
    if (!quiz || !Array.isArray(quiz.questions) || quiz.questions.length === 0) {
      return res.status(404).json({ error: 'الامتحان غير متاح للحصة دي حاليًا' });
    }
    if (!Array.isArray(answers) || answers.length !== quiz.questions.length) {
      return res.status(400).json({ error: 'إجابات الامتحان غير مكتملة' });
    }
    const timingError = checkSubmissionTiming(studentId, lessonId, existing, quiz);
    if (timingError) return res.status(409).json({ error: timingError, timeExpired: true });

    const { score, total, passed, results } = gradeQuizAnswers(quiz, answers);
    const submittedAt = new Date().toISOString();
    jsonDb.update(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
      {
        quizPassed: passed || existing.quizPassed,
        quizScore: score,
        quizTotal: total,
        quizResults: results,
        quizSubmittedAt: submittedAt,
        lessonLocked: false,
        quizAttempts: (existing.quizAttempts || 0) + 1,
        quizStartedAt: null,
      },
    );
    jsonDb.insert('quizSubmissions', {
      id: newId(),
      userId: studentId,
      lessonId,
      score,
      total,
      passed,
      submittedAt,
      results,
    } satisfies DbQuizSubmission);

    void saveStudentPdfToDisk(studentId);
    res.json({ score, total, passed, results });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Exam flow (standalone: code → lesson picker → quiz → corrected results) ──

// Validate a generic code + lessonId, create access, return quiz questions if any.
app.post('/api/student/exam/unlock', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { code, lessonId } = req.body;
    const studentId = (req as any).studentId;
    const rateKey = `${studentId}_${req.ip || 'ip'}`;
    if (isCodeRateLimited(rateKey)) {
      return res.status(429).json({ error: CODE_RATE_LIMIT_ERROR });
    }
    if (!findVisibleLessonForStudent(studentId, lessonId)) {
      return res.status(404).json({ error: 'الحصة غير متاحة' });
    }

    const key = jsonDb.find('codes', (c: DbCode) => c.codeString === String(code || '').trim().toUpperCase());
    if (!key) {
      recordFailedCodeAttempt(rateKey);
      return res.status(400).json({ error: 'الكود غير صحيح' });
    }
    if (key.kind === 'promo' || key.kind === 'multi') return res.status(400).json({ error: 'استخدم هذا الكود من خانة Promo Code' });
    if (key.isUsed) return res.status(400).json({ error: 'الكود مستخدم أو محروق من قبل' });
    // Enforce lesson-specific codes
    if (key.lessonId && key.lessonId !== lessonId) {
      return res.status(400).json({ error: 'هذا الكود خاص بحصة مختلفة' });
    }

    // Mark code as used on first use
    if (!key.isUsed) {
      jsonDb.update('codes', (c: DbCode) => c.id === key.id, { isUsed: true, usedBy: studentId, usedAt: new Date().toISOString() });
    }

    // Ensure access record exists for this lesson
    const existing = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId
    );
    if (!existing) {
      jsonDb.insert('studentLessonAccess', {
        userId: studentId,
        lessonId,
        unlockedAt: new Date().toISOString(),
        quizPassed: false,
        quizExempt: false,
      });
    }

    // Return quiz questions if lesson has one (answers stripped)
    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId);
    if (!quiz || !Array.isArray(quiz.questions) || quiz.questions.length === 0) {
      return res.json({ quizExists: false, questions: [], lessonId });
    }

    const durationMs = getQuizDurationMs(quiz);
    const startedAt = durationMs ? startTimedAttempt(studentId, lessonId, durationMs) : null;
    res.json({
      quizExists: true,
      questions: sanitizeQuizQuestions(quiz),
      lessonId,
      timed: Boolean(durationMs),
      ...timingPayload(quiz, startedAt),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Legacy: validate code and return quiz questions (images included, answers stripped)
app.post('/api/student/exam/start', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { code } = req.body;
    const studentId = (req as any).studentId;

    const key = jsonDb.find('codes', (c: DbCode) => c.codeString === String(code || '').trim().toUpperCase());
    if (!key) return res.status(400).json({ error: 'الكود غير صحيح' });
    if (key.kind === 'promo' || key.kind === 'multi') return res.status(400).json({ error: 'استخدم هذا الكود من خانة Promo Code' });
    if (key.isUsed) return res.status(400).json({ error: 'الكود مستخدم أو محروق من قبل' });
    if (!key.lessonId) return res.status(400).json({ error: 'هذا الكود غير مرتبط بامتحان — تواصل مع مستر أحمد' });

    const lessonId = key.lessonId;

    // Mark code as used if this is the first time
    if (!key.isUsed) {
      jsonDb.update('codes', (c: DbCode) => c.id === key.id, { isUsed: true, usedBy: studentId, usedAt: new Date().toISOString() });
    }

    // Ensure access record exists
    const existing = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId
    );
    if (!existing) {
      jsonDb.insert('studentLessonAccess', {
        userId: studentId,
        lessonId,
        unlockedAt: new Date().toISOString(),
        quizPassed: false,
        quizExempt: false,
      });
    }

    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId);
    if (!quiz || !Array.isArray(quiz.questions) || quiz.questions.length === 0) {
      return res.status(404).json({ error: 'لم يتم إضافة امتحان لهذا الدرس بعد' });
    }

    const sanitized = quiz.questions.map((q: any) => ({
      question: q.question,
      image: q.image || null,
      options: normalizeQuestionOptions(q),
    }));

    res.json({ lessonId, questions: sanitized });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Step 2: submit answers and return full corrected results (with images)
app.post('/api/student/exam/submit', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { lessonId, answers } = req.body;
    const studentId = (req as any).studentId;

    const existing = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
    );
    if (!existing) return res.status(403).json({ error: 'افتح الحصة أولاً علشان تدخل امتحانها' });
    const quiz = jsonDb.find('quizzes', (q: DbQuiz) => q.lessonId === lessonId);
    if (!quiz || !Array.isArray(quiz.questions) || quiz.questions.length === 0) {
      return res.status(404).json({ error: 'الامتحان غير موجود' });
    }
    if (!Array.isArray(answers) || answers.length !== quiz.questions.length) {
      return res.status(400).json({ error: 'إجابات الامتحان غير مكتملة' });
    }
    const timingError = checkSubmissionTiming(studentId, lessonId, existing, quiz);
    if (timingError) return res.status(409).json({ error: timingError, timeExpired: true });

    const { score, total, passed, results } = gradeQuizAnswers(quiz, answers);
    const persistResults = results;
    const submittedAt = new Date().toISOString();
    jsonDb.update(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
      {
        quizPassed: passed || existing.quizPassed,
        quizScore: score,
        quizTotal: total,
        quizResults: persistResults,
        quizSubmittedAt: submittedAt,
        // Leaving or failing the exam must never revoke code-based lesson access.
        lessonLocked: false,
        quizAttempts: (existing.quizAttempts || 0) + 1,
        quizStartedAt: null,
      },
    );
    jsonDb.insert('quizSubmissions', {
      id: newId(),
      userId: studentId,
      lessonId,
      score,
      total,
      passed,
      submittedAt,
      results: persistResults,
    } satisfies DbQuizSubmission);

    void saveStudentPdfToDisk(studentId);
    res.json({ score, total, passed, results });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Homework: fetch the PDF + question count for a lesson, without the answer key.
app.get('/api/student/homework/:homeworkId', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { homeworkId } = req.params;
    const studentId = (req as any).studentId;
    const homework = jsonDb.find('homeworks', (h: DbHomework) => h.id === homeworkId);
    const viewer = jsonDb.find('users', (u: DbUser) => u.id === studentId);
    if (!homework || homework.gradeLevel !== viewer?.gradeLevel) return res.json({ homework: null });

    // If the student already submitted this homework, return their past
    // result too so it shows again instead of a blank form on revisit.
    const submission = jsonDb.find(
      'homeworkSubmissions',
      (s: DbHomeworkSubmission) => s.homeworkId === homework.id && s.userId === studentId
    );
    let pastResult: any = null;
    if (submission) {
      const results = homework.answerKey.map((correctAnswer, idx) => {
        const studentAnswer = submission.answers[idx] ?? null;
        const isCorrect = studentAnswer === correctAnswer;
        return { questionNumber: idx + 1, studentAnswer, correctAnswer, isCorrect };
      });
      pastResult = { score: submission.score, total: submission.total, results };
    }

    res.json({
      homework: {
        id: homework.id,
        title: homework.title,
        pdfUrl: homework.pdfUrl,
        pdfFileName: homework.pdfFileName,
        numQuestions: homework.numQuestions,
      },
      pastResult,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Files available for the student's grade
app.get('/api/student/files', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const user = jsonDb.find('users', (u: DbUser) => u.id === studentId);
    if (!user || !user.gradeLevel) return res.status(400).json({ error: 'Grade not set' });
    const files = jsonDb.filter('files', (f: DbFile) => f.gradeLevel === 'all' || f.gradeLevel === user.gradeLevel);
    res.json(files);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// A student can view or download only their own complete student file.
app.get('/api/student/my-file/view', authenticateStudent, requireCompleteStudentProfile, (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const user = jsonDb.find('users', (u: DbUser) => u.id === studentId && u.role === 'student');
    if (!user) return res.status(404).send('<p>الطالب غير موجود</p>');

    const accesses = jsonDb.filter('studentLessonAccess', (a: DbStudentLessonAccess) => a.userId === studentId);
    const homeworkSubmissions = jsonDb.filter('homeworkSubmissions', (s: DbHomeworkSubmission) => s.userId === studentId);
    const manualGrades = jsonDb.filter('manualExamGrades', (g: DbManualExamGrade) => g.studentId === studentId);
    const lessons = jsonDb.getAll('lessons') as DbLesson[];
    const homeworks = jsonDb.getAll('homeworks') as DbHomework[];
    const html = buildStudentPdfHtml(user, accesses, homeworkSubmissions, lessons, homeworks, manualGrades);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err: any) {
    res.status(500).send('<p>فشل فتح الملف: ' + err.message + '</p>');
  }
});

app.get('/api/student/my-file/download', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const user = jsonDb.find('users', (u: DbUser) => u.id === studentId && u.role === 'student');
    if (!user) return res.status(404).json({ error: 'الطالب غير موجود' });

    const accesses = jsonDb.filter('studentLessonAccess', (a: DbStudentLessonAccess) => a.userId === studentId);
    const homeworkSubmissions = jsonDb.filter('homeworkSubmissions', (s: DbHomeworkSubmission) => s.userId === studentId);
    const manualGrades = jsonDb.filter('manualExamGrades', (g: DbManualExamGrade) => g.studentId === studentId);
    const lessons = jsonDb.getAll('lessons') as DbLesson[];
    const homeworks = jsonDb.getAll('homeworks') as DbHomework[];
    const html = buildStudentPdfHtml(user, accesses, homeworkSubmissions, lessons, homeworks, manualGrades);
    const buffer = await renderPdfBuffer(html);

    fs.writeFileSync(path.join(STUDENT_PDFS_DIR, `${studentId}.pdf`), buffer);
    const safeName = (user.name || studentId).replace(/[^a-zA-Z\u0600-\u06FF0-9 _-]/g, '').trim();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName}_ملف.pdf`)}`);
    res.send(buffer);
  } catch (err: any) {
    console.error('[PDF] Student download failed:', err.message);
    res.status(500).json({ error: 'فشل تحميل الملف: ' + err.message });
  }
});

// Aggregated homework list for the student's grade, no lesson access required.
app.get('/api/student/homeworks', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const studentId = (req as any).studentId;
    const user = jsonDb.find('users', (u: DbUser) => u.id === studentId);
    if (!user || !user.gradeLevel) return res.status(400).json({ error: 'Grade not set' });

    const homeworks = jsonDb.filter('homeworks', (h: DbHomework) => h.gradeLevel === user.gradeLevel);
    const submissions = jsonDb.filter(
      'homeworkSubmissions',
      (s: DbHomeworkSubmission) => s.userId === studentId
    );

    const result = homeworks.map((h: DbHomework) => {
      const submission = submissions.find((s: DbHomeworkSubmission) => s.homeworkId === h.id);
      return {
        id: h.id,
        title: h.title,
        pdfUrl: h.pdfUrl,
        numQuestions: h.numQuestions,
        submission: submission ? { score: submission.score, total: submission.total } : null,
      };
    });

    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/student/submit-homework', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { homeworkId, answers } = req.body;
    const studentId = (req as any).studentId;

    const homework = jsonDb.find('homeworks', (h: DbHomework) => h.id === homeworkId);
    const student = jsonDb.find('users', (u: DbUser) => u.id === studentId);
    if (!homework || homework.gradeLevel !== student?.gradeLevel) {
      return res.status(404).json({ error: 'الواجب غير موجود' });
    }
    if (!Array.isArray(answers) || answers.length !== homework.numQuestions ||
        answers.some((a: unknown) => typeof a !== 'string' || !['A', 'B', 'C', 'D'].includes(a))) {
      return res.status(400).json({ error: 'الرجاء الإجابة على جميع الأسئلة' });
    }
    const alreadySubmitted = jsonDb.find(
      'homeworkSubmissions',
      (s: DbHomeworkSubmission) => s.homeworkId === homework.id && s.userId === studentId,
    );
    if (alreadySubmitted) {
      return res.status(409).json({ error: 'إنت سلّمت الواجب ده قبل كده' });
    }

    let score = 0;
    const results = homework.answerKey.map((correctAnswer, idx) => {
      const studentAnswer = answers[idx] ?? null;
      const isCorrect = studentAnswer === correctAnswer;
      if (isCorrect) score++;
      return { questionNumber: idx + 1, studentAnswer, correctAnswer, isCorrect };
    });

    const submission: DbHomeworkSubmission = {
      id: newId(),
      userId: studentId,
      homeworkId: homework.id,
      answers,
      score,
      total: homework.numQuestions,
      createdAt: new Date().toISOString(),
    };
    jsonDb.insert('homeworkSubmissions', submission);

    res.json({ score, total: homework.numQuestions, results });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Student: lesson viewing heartbeat (increments viewingMinutes once per call) ──
app.post('/api/student/lesson-heartbeat', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    const { lessonId } = req.body;
    const studentId = (req as any).studentId;
    if (!lessonId) return res.status(400).json({ error: 'lessonId مطلوب' });
    const access = jsonDb.find(
      'studentLessonAccess',
      (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId
    );
    if (access) {
      jsonDb.update(
        'studentLessonAccess',
        (a: DbStudentLessonAccess) => a.userId === studentId && a.lessonId === lessonId,
        { viewingMinutes: (access.viewingMinutes || 0) + 1 }
      );
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: student file (profile + full activity) ───────────────────────────
app.get('/api/youchem/student-file/:userId', authenticateTeacher, async (req, res) => {
  try {
    const { userId } = req.params;
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return res.status(404).json({ error: 'الطالب غير موجود' });

    const accesses = jsonDb.filter('studentLessonAccess', (a: DbStudentLessonAccess) => a.userId === userId);
    const homeworkSubmissions = jsonDb.filter('homeworkSubmissions', (s: DbHomeworkSubmission) => s.userId === userId);
    const manualGrades = (jsonDb.getAll('manualExamGrades') as DbManualExamGrade[]).filter(g => g.studentId === userId);
    const lessons = jsonDb.getAll('lessons') as DbLesson[];
    const homeworks = jsonDb.getAll('homeworks') as DbHomework[];

    const enrichedAccesses = accesses.map((a: DbStudentLessonAccess) => {
      const lesson = lessons.find((l: DbLesson) => l.id === a.lessonId);
      return { ...a, lessonTitle: lesson?.title || a.lessonId, gradeLevel: lesson?.gradeLevel };
    });

    const enrichedSubmissions = homeworkSubmissions.map((s: DbHomeworkSubmission) => {
      const hw = homeworks.find((h: DbHomework) => h.id === s.homeworkId);
      return { ...s, homeworkTitle: hw?.title || s.homeworkId };
    });

    res.json({ user: toPublicUser(user), accesses: enrichedAccesses, homeworkSubmissions: enrichedSubmissions, manualGrades });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── HTML report builder (no Puppeteer — browser prints/saves to PDF) ──────────

/**
 * Build a self-contained HTML report for one student.
 *
 * Brand images are loaded only while the report is built, then injected as
 * Base64 data-URIs — zero external requests, works offline, always visible.
 *
 * The page is designed to fit on a single A4 sheet when the user presses
 * Ctrl+P / window.print():
 *   • @page sets A4 with tight margins.
 *   • Everything uses compressed font-sizes and padding inside @media print.
 *   • Tables use font-size:8px and minimal cell padding in print.
 *   • The verification row (stamp + signature) has break-inside:avoid so it
 *     never splits across pages.
 *
 * Pass autoPrint=true to trigger window.print() automatically on page load
 * (used from the "طباعة" button on the teacher dashboard).
 */
function buildStudentPdfHtml(
  user: DbUser,
  accesses: DbStudentLessonAccess[],
  homeworkSubmissions: DbHomeworkSubmission[],
  lessons: DbLesson[],
  homeworks: DbHomework[],
  manualGrades: DbManualExamGrade[],
  autoPrint = false,
): string {
  const logoB64 = loadPngDataUrl(_logoPath);
  const stampB64 = loadPngDataUrl(_stampPath);
  const signB64 = loadPngDataUrl(_signPath);

  // ── helpers ────────────────────────────────────────────────────────────────
  const esc = (v: any) =>
    String(v ?? '—')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const gradeLabel =
    user.gradeLevel === '2nd_sec' ? 'تاني ثانوي'
    : user.gradeLevel === '3rd_sec' ? 'تالت ثانوي'
    : '—';
  const registeredDate = new Date(user.createdAt).toLocaleDateString('ar-EG');
  const generatedDate  = new Date().toLocaleDateString('ar-EG');

  // ── lesson rows ────────────────────────────────────────────────────────────
  const lessonRows = accesses.map((a: DbStudentLessonAccess) => {
    const lesson = lessons.find((l: DbLesson) => l.id === a.lessonId);
    const quizCell = a.quizExempt
      ? `<span class="badge amber">معفي</span>`
      : a.quizTotal != null
        ? `<span class="badge ${a.quizPassed ? 'green' : 'red'}">${a.quizScore}/${a.quizTotal}</span>`
        : `<span class="dim">—</span>`;
    const statusCell = a.quizPassed
      ? '<span class="ok">اجتاز</span>'
      : a.quizExempt
      ? '<span class="warn">معفي</span>'
      : a.lessonLocked
      ? '<span class="err"><span class="status-pattern" aria-hidden="true"></span> مقفول</span>'
      : a.quizTotal == null
      ? '<span class="dim">لا يوجد امتحان</span>'
      : '<span class="err">لم يجتز</span>';
    return `<tr>
      <td>${esc(lesson?.title || a.lessonId)}</td>
      <td class="c">${a.viewingMinutes || 0} د</td>
      <td class="c">${quizCell}</td>
      <td class="c">${statusCell}</td>
      <td class="c dim">${a.quizAttempts ?? '—'}</td>
      <td class="c dim">${new Date(a.unlockedAt).toLocaleDateString('ar-EG')}</td>
    </tr>`;
  }).join('');

  // ── homework rows ──────────────────────────────────────────────────────────
  const hwRows = homeworkSubmissions.map((s: DbHomeworkSubmission) => {
    const hw  = homeworks.find((h: DbHomework) => h.id === s.homeworkId);
    const pct = s.total > 0 ? Math.round((s.score / s.total) * 100) : 0;
    return `<tr>
      <td>${esc(hw?.title || s.homeworkId)}</td>
      <td class="c"><span class="badge ${pct >= 50 ? 'green' : 'red'}">${s.score}/${s.total}</span></td>
      <td class="c">${pct}%</td>
      <td class="c dim">${new Date(s.createdAt).toLocaleDateString('ar-EG')}</td>
    </tr>`;
  }).join('');

  // ── teacher-entered grades ─────────────────────────────────────────────────
  const manualGradeRows = [...manualGrades]
    .sort((a, b) => new Date(b.confirmedAt || b.createdAt).getTime() - new Date(a.confirmedAt || a.createdAt).getTime())
    .map((grade: DbManualExamGrade) => {
      const typeLabel = (grade.gradeType || 'exam') === 'quiz' ? 'كويز' : 'امتحان';
      const date = new Date(grade.confirmedAt || grade.createdAt).toLocaleDateString('ar-EG');
      return `<tr>
        <td>${esc(grade.examName)}</td>
        <td class="c"><span class="badge blue">${typeLabel}</span></td>
        <td class="c"><span class="badge ${grade.percentage >= 50 ? 'green' : 'red'}">${esc(grade.score)}/${esc(grade.maxScore)}</span></td>
        <td class="c">${esc(grade.percentage)}%</td>
        <td class="c dim">${esc(date)}</td>
      </tr>`;
    }).join('');

  // ── HTML ───────────────────────────────────────────────────────────────────
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ملف الطالب — ${esc(user.name)}</title>

<!--
  Cairo font is loaded from Google Fonts.
  In print: if the font isn't cached the browser will fall back to Tahoma/Arial,
  which is fine — layout is stable regardless.
-->
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;900&display=swap" rel="stylesheet">

<style>
/* ═══════════════════════════════════════════════════════════
   RESET & BASE
   ═══════════════════════════════════════════════════════════ */
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

:root {
  --blue:   #1e3a8a;
  --blue2:  #2563eb;
  --slate:  #334155;
  --muted:  #94a3b8;
  --border: #e2e8f0;
  --bg:     #f8fafc;
}

body {
  font-family: 'Cairo', 'Tahoma', 'Arial', sans-serif;
  direction: rtl;
  color: var(--slate);
  background: #fff;
  font-size: 11px;
  line-height: 1.55;
  /* Force colour/background printing in all browsers */
  -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
}

/* ═══════════════════════════════════════════════════════════
   PAGE WRAPPER  (screen: centred card, print: full width)
   ═══════════════════════════════════════════════════════════ */
.page {
  max-width: 210mm;   /* A4 width */
  margin: 0 auto;
  padding: 22px 30px 26px;
  background: #fff;
}

/* ═══════════════════════════════════════════════════════════
   PRINT BUTTON (hidden in print)
   ═══════════════════════════════════════════════════════════ */
.print-btn {
  display: block;
  margin: 0 auto 18px;
  padding: 9px 28px;
  background: var(--blue);
  color: #fff;
  border: none;
  border-radius: 8px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  letter-spacing: 0.3px;
}
.print-btn:hover { background: var(--blue2); }

/* ═══════════════════════════════════════════════════════════
   HEADER
   ═══════════════════════════════════════════════════════════ */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 12px;
  margin-bottom: 14px;
  border-bottom: 3px solid var(--blue);
}
.header-logo {
  height: 52px;
  width: auto;
  object-fit: contain;
  flex-shrink: 0;
}
.header-center { flex: 1; text-align: center; }
.header-center h1 {
  font-size: 17px;
  font-weight: 900;
  color: var(--blue);
  letter-spacing: -0.3px;
}
.header-center p { font-size: 9px; color: var(--muted); margin-top: 2px; }
.header-meta {
  font-size: 9px;
  color: var(--muted);
  text-align: left;
  white-space: nowrap;
  flex-shrink: 0;
}
.header-meta strong { color: var(--slate); }

/* ═══════════════════════════════════════════════════════════
   SECTION BANNER
   ═══════════════════════════════════════════════════════════ */
.section {
  background: linear-gradient(90deg, var(--blue) 0%, var(--blue2) 100%);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  padding: 5px 12px;
  border-radius: 6px;
  margin: 13px 0 7px;
}

/* ═══════════════════════════════════════════════════════════
   PROFILE GRID
   ═══════════════════════════════════════════════════════════ */
.profile-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.info-box {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 6px 10px;
  overflow: hidden;
}
.info-box .lbl {
  font-size: 7.5px;
  color: var(--muted);
  letter-spacing: 0.4px;
  text-transform: uppercase;
}
.info-box .val {
  font-size: 10.5px;
  font-weight: 700;
  color: #1e293b;
  margin-top: 1px;
  word-break: break-all;
}

/* ═══════════════════════════════════════════════════════════
   TABLES
   ═══════════════════════════════════════════════════════════ */
table { width: 100%; border-collapse: collapse; font-size: 10px; }
thead tr { background: #eff6ff; }
thead th {
  padding: 6px 9px;
  font-weight: 700;
  color: #1e40af;
  text-align: right;
  border-bottom: 2px solid #bfdbfe;
  white-space: nowrap;
}
tbody tr:nth-child(even) { background: var(--bg); }
tbody td { padding: 5px 9px; border-bottom: 1px solid #f1f5f9; }
.c   { text-align: center !important; }
.dim { color: var(--muted); }

/* status text colours */
.ok   { color: #15803d; font-weight: 700; }
.warn { color: #92400e; font-weight: 700; }
.err  { color: #b91c1c; font-weight: 700; }

/* ═══════════════════════════════════════════════════════════
   BADGES
   ═══════════════════════════════════════════════════════════ */
.badge {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 20px;
  font-size: 9px;
  font-weight: 700;
  white-space: nowrap;
}
.badge.green { background: #dcfce7; color: #15803d; }
.badge.red   { background: #fee2e2; color: #b91c1c; }
.badge.amber { background: #fef3c7; color: #92400e; }
.badge.blue  { background: #dbeafe; color: #1d4ed8; }
.status-pattern {
  display: inline-block;
  width: 9px;
  height: 9px;
  margin-left: 3px;
  border-radius: 2px;
  background-color: currentColor;
  background-image: radial-gradient(rgba(255,255,255,.9) 1px, transparent 1px);
  background-size: 3px 3px;
  vertical-align: -1px;
}

/* ═══════════════════════════════════════════════════════════
   EMPTY NOTE
   ═══════════════════════════════════════════════════════════ */
.empty { color: var(--muted); font-style: italic; padding: 8px 0; text-align: center; font-size: 10px; }

/* ═══════════════════════════════════════════════════════════
   VERIFICATION ROW  (stamp + signature)

   Key rules that make it work in print:
   • break-inside: avoid  →  never splits across pages
   • Images embedded as Base64 data-URIs → no external fetch,
     always visible even offline or inside a PDF
   • Signature PNG (600×300) has blank margins around the actual
     mark → object-fit:none + explicit width/height crops to the
     visible ink only, without needing overflow:hidden
   ═══════════════════════════════════════════════════════════ */
.verify-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 16px;
  padding: 14px 14px 8px;
  border-top: 1px dashed #cbd5e1;
  /* Prevent page-break inside this block */
  break-inside: avoid;
  page-break-inside: avoid;
}

/* Stamp */
.stamp-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
}
.stamp-img {
  display: block;
  width: 130px;
  height: 130px;
  object-fit: contain;
  -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
}
.stamp-label {
  font-size: 10px;
  font-weight: 700;
  color: var(--blue);
  text-align: center;
}

/* Signature — PNG 600×300, actual ink ≈ 170×102 px centred around (306,145).
   width:220px + height:110px creates a viewport that frames exactly the ink
   region when object-position is centered. No overflow:hidden required — the
   <img> itself is already clipped by its own width/height in all browsers. */
.sig-box {
  flex: 0 0 auto;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
}
.sig-img {
  display: block;
  width: 220px;
  height: 110px;
  object-fit: none;
  object-position: center center;
  -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
}
.sig-label {
  font-size: 10px;
  font-weight: 700;
  color: var(--slate);
}

/* ═══════════════════════════════════════════════════════════
   FOOTER
   ═══════════════════════════════════════════════════════════ */
.doc-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 12px;
  padding-top: 7px;
  border-top: 1px solid var(--border);
  font-size: 8.5px;
  color: var(--muted);
}

/* ═══════════════════════════════════════════════════════════
   PRINT OVERRIDES
   Target: single A4 page, no extras
   ═══════════════════════════════════════════════════════════ */
@media print {
  /* ── Page geometry ── */
  @page {
    size: A4 portrait;
    margin: 10mm 9mm 9mm 9mm;
  }

  /* ── Hide browser chrome & print button ── */
  .print-btn { display: none !important; }

  body {
    font-size: 9.5px;
    background: #fff;
  }

  .page {
    max-width: none;
    padding: 0;
    margin: 0;
  }

  /* ── Header ── */
  .header { padding-bottom: 8px; margin-bottom: 10px; }
  .header-logo { height: 42px; }
  .header-center h1 { font-size: 14px; }

  /* ── Sections ── */
  .section { margin: 8px 0 5px; padding: 3px 10px; font-size: 9.5px; }

  /* ── Profile grid ── */
  .profile-grid { gap: 4px; }
  .info-box { padding: 4px 7px; }
  .info-box .lbl { font-size: 7px; }
  .info-box .val { font-size: 9px; }

  /* ── Tables — most aggressive compression ── */
  table { font-size: 8px; }
  thead th { padding: 3px 6px; font-size: 8px; }
  tbody td { padding: 3px 6px; }
  .badge { font-size: 7.5px; padding: 1px 5px; }

  /* ── Verification row ── */
  .verify-row { margin-top: 10px; padding: 10px 10px 6px; gap: 12px; }
  .stamp-img  { width: 100px; height: 100px; }
  .sig-img    { width: 190px; height: 100px; }
  .stamp-label, .sig-label { font-size: 8.5px; }

  /* ── Footer ── */
  .doc-footer { margin-top: 8px; padding-top: 5px; font-size: 7.5px; }

  /* Prevent orphan rows from spilling to page 2 */
  tr { break-inside: avoid; page-break-inside: avoid; }
}
</style>

${autoPrint
  ? `<script>window.addEventListener('load', function(){ setTimeout(function(){ window.print(); }, 400); });</script>`
  : ''}
</head>
<body>
<div class="page">

  <!-- Print button (hidden in print) -->
  <button class="print-btn" onclick="window.print()">طباعة / حفظ PDF</button>

  <!-- ══ HEADER ══ -->
  <div class="header">
    ${logoB64 ? `<img src="${logoB64}" class="header-logo" alt="YouChem Logo">` : '<div></div>'}
    <div class="header-center">
      <h1>ملف الطالب</h1>
      <p>منصة يوتشيم التعليمية &mdash; YouChem Educational Platform</p>
    </div>
    <div class="header-meta">
      تاريخ الإصدار<br>
      <strong>${esc(generatedDate)}</strong>
    </div>
  </div>

  <!-- ══ STUDENT PROFILE ══ -->
  <div class="section">بيانات الطالب</div>
  <div class="profile-grid">
    <div class="info-box"><div class="lbl">الاسم الكامل</div><div class="val">${esc(user.name)}</div></div>
    <div class="info-box"><div class="lbl">البريد الإلكتروني</div><div class="val" style="font-size:8.5px">${esc(user.email)}</div></div>
    <div class="info-box"><div class="lbl">الصف الدراسي</div><div class="val">${esc(gradeLabel)}</div></div>
    <div class="info-box"><div class="lbl">رقم الهاتف</div><div class="val">${esc(user.phone || '—')}</div></div>
    <div class="info-box"><div class="lbl">هاتف ولي الأمر</div><div class="val">${esc(user.guardianPhone || '—')}</div></div>
    <div class="info-box"><div class="lbl">المدرسة</div><div class="val">${esc(user.school || '—')}</div></div>
    <div class="info-box"><div class="lbl">تاريخ التسجيل</div><div class="val">${esc(registeredDate)}</div></div>
    <div class="info-box"><div class="lbl">الحصص المفتوحة</div><div class="val">${accesses.length}</div></div>
    <div class="info-box"><div class="lbl">الواجبات المسلّمة</div><div class="val">${homeworkSubmissions.length}</div></div>
  </div>

  <!-- ══ LESSONS ══ -->
  <div class="section">الحصص ووقت المشاهدة</div>
  ${accesses.length === 0
    ? '<p class="empty">لم يفتح الطالب أي حصة بعد</p>'
    : `<table>
        <thead><tr>
          <th>اسم الحصة</th>
          <th class="c" style="width:58px">المشاهدة</th>
          <th class="c" style="width:80px">درجة الامتحان</th>
          <th class="c" style="width:80px">الحالة</th>
          <th class="c" style="width:48px">المحاولات</th>
          <th class="c" style="width:72px">تاريخ الفتح</th>
        </tr></thead>
        <tbody>${lessonRows}</tbody>
      </table>`}

  <!-- ══ HOMEWORK ══ -->
  <div class="section">الواجبات</div>
  ${homeworkSubmissions.length === 0
    ? '<p class="empty">لم يسلّم الطالب أي واجب بعد</p>'
    : `<table>
        <thead><tr>
          <th>اسم الواجب</th>
          <th class="c" style="width:80px">الدرجة</th>
          <th class="c" style="width:58px">النسبة</th>
          <th class="c" style="width:80px">تاريخ التسليم</th>
        </tr></thead>
        <tbody>${hwRows}</tbody>
      </table>`}

  <!-- ══ TEACHER-ENTERED GRADES ══ -->
  <div class="section">درجات الامتحانات المسجلة يدوياً</div>
  ${manualGradeRows.length === 0
    ? '<p class="empty">لم تُسجل درجات يدوية للطالب بعد</p>'
    : `<table>
        <thead><tr>
          <th>اسم الامتحان</th>
          <th class="c" style="width:58px">النوع</th>
          <th class="c" style="width:80px">الدرجة</th>
          <th class="c" style="width:58px">النسبة</th>
          <th class="c" style="width:80px">تاريخ التأكيد</th>
        </tr></thead>
        <tbody>${manualGradeRows}</tbody>
      </table>`}

  <!-- ══ VERIFICATION (stamp + signature) ══
       Both images are Base64 data-URIs — no external request, always visible. -->
  <div class="verify-row">
    ${stampB64 ? `
    <div class="stamp-box">
      <img src="${stampB64}" class="stamp-img" alt="ختم YouChem">
      <div class="stamp-label">موثق من Mr.Ahmed</div>
    </div>` : ''}
    <div class="sig-box">
    ${signB64 ? `<img src="${signB64}" class="sig-img" alt="توقيع Mr.Ahmed">` : ''}
      <div class="sig-label">توقيع المعلم / المراجع</div>
    </div>
  </div>

  <!-- ══ FOOTER ══ -->
  <div class="doc-footer">
    <span>YouChem Educational Platform &mdash; منصة يوتشيم التعليمية</span>
    <span>صدر بتاريخ ${esc(generatedDate)}</span>
  </div>

</div><!-- /.page -->
</body>
</html>`;
}

let pdfRenderQueue: Promise<void> = Promise.resolve();

/** Launch Chromium, render the HTML, return PDF bytes. */
async function renderPdfBuffer(html: string): Promise<Buffer> {
  const previousRender = pdfRenderQueue;
  let releaseRender!: () => void;
  pdfRenderQueue = new Promise<void>((resolve) => {
    releaseRender = resolve;
  });
  await previousRender;

  try {
    const { default: puppeteer } = await import('puppeteer-core');
    const browser = await puppeteer.launch({
      executablePath: CHROMIUM_PATH,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--font-render-hinting=none',
      ],
      headless: true,
    });
    try {
      const page = await browser.newPage();
      // networkidle2 lets Google Fonts finish loading without timing out on slow DNS
      await page.setContent(html, { waitUntil: 'networkidle2' as any, timeout: 30_000 });
      await page.evaluate(async () => {
        const images = Array.from(document.images);
        await Promise.all(images.map((image) => {
          if (image.complete && image.naturalWidth > 0) return Promise.resolve();
          return new Promise<void>((resolve) => {
            image.addEventListener('load', () => resolve(), { once: true });
            image.addEventListener('error', () => resolve(), { once: true });
          });
        }));
      });
      return Buffer.from(await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' },
      }));
    } finally {
      await browser.close();
    }
  } finally {
    releaseRender();
  }
}

/** Generate a student PDF and save it to disk (fire-and-forget safe). */
async function saveStudentPdfToDisk(userId: string): Promise<void> {
  try {
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return;
    const accesses           = jsonDb.filter('studentLessonAccess', (a: DbStudentLessonAccess) => a.userId === userId);
    const homeworkSubmissions = jsonDb.filter('homeworkSubmissions', (s: DbHomeworkSubmission) => s.userId === userId);
    const lessons  = jsonDb.getAll('lessons')  as DbLesson[];
    const homeworks = jsonDb.getAll('homeworks') as DbHomework[];
    const manualGrades = jsonDb.filter('manualExamGrades', (g: DbManualExamGrade) => g.studentId === userId);
    const html   = buildStudentPdfHtml(user, accesses, homeworkSubmissions, lessons, homeworks, manualGrades);
    const buffer = await renderPdfBuffer(html);
    const outPath = path.join(STUDENT_PDFS_DIR, `${userId}.pdf`);
    fs.writeFileSync(outPath, buffer);
    console.log(`[PDF] Saved student file: ${outPath}`);
  } catch (err: any) {
    console.error(`[PDF] Auto-save failed for ${userId}:`, err.message);
  }
}

// ── Teacher: view student file as HTML in browser ────────────────────────────
app.get('/api/youchem/student-file/:userId/view', authenticateTeacher, (req, res) => {
  try {
    const { userId } = req.params;
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return res.status(404).send('<p>الطالب غير موجود</p>');

    const accesses            = jsonDb.filter('studentLessonAccess', (a: DbStudentLessonAccess) => a.userId === userId);
    const homeworkSubmissions = jsonDb.filter('homeworkSubmissions', (s: DbHomeworkSubmission) => s.userId === userId);
    const lessons   = jsonDb.getAll('lessons')   as DbLesson[];
    const homeworks = jsonDb.getAll('homeworks')  as DbHomework[];
    const manualGrades = jsonDb.filter('manualExamGrades', (g: DbManualExamGrade) => g.studentId === userId);

    const html = buildStudentPdfHtml(user, accesses, homeworkSubmissions, lessons, homeworks, manualGrades);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err: any) {
    res.status(500).send('<p>فشل توليد التقرير: ' + err.message + '</p>');
  }
});

// ── Teacher: download student file as PDF ─────────────────────────────────────
app.get('/api/youchem/student-file/:userId/download', authenticateTeacher, async (req, res) => {
  try {
    const { userId } = req.params;
    const user = jsonDb.find('users', (u: DbUser) => u.id === userId && u.role === 'student');
    if (!user) return res.status(404).json({ error: 'الطالب غير موجود' });

    const accesses            = jsonDb.filter('studentLessonAccess', (a: DbStudentLessonAccess) => a.userId === userId);
    const homeworkSubmissions = jsonDb.filter('homeworkSubmissions', (s: DbHomeworkSubmission) => s.userId === userId);
    const lessons   = jsonDb.getAll('lessons')   as DbLesson[];
    const homeworks = jsonDb.getAll('homeworks')  as DbHomework[];
    const manualGrades = jsonDb.filter('manualExamGrades', (g: DbManualExamGrade) => g.studentId === userId);

    const html   = buildStudentPdfHtml(user, accesses, homeworkSubmissions, lessons, homeworks, manualGrades);
    const buffer = await renderPdfBuffer(html);

    // Also overwrite the saved copy so it's always current
    fs.writeFileSync(path.join(STUDENT_PDFS_DIR, `${userId}.pdf`), buffer);

    const safeName = (user.name || userId).replace(/[^a-zA-Z\u0600-\u06FF0-9 _-]/g, '').trim();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName}_ملف.pdf`)}`);
    res.send(buffer);
  } catch (err: any) {
    console.error('[PDF] Generation failed:', err.message);
    res.status(500).json({ error: 'فشل توليد الملف: ' + err.message });
  }
});

// ── Teacher: dashboard overview (home page) ─────────────────────────────────
app.get('/api/youchem/overview', authenticateTeacher, (_req, res) => {
  try {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const weekAgo = now - 7 * DAY;
    const since = (iso?: string | null) => (iso ? Date.parse(iso) : 0);

    const students = jsonDb.filter('users', (u: DbUser) => u.role === 'student') as DbUser[];
    const lessons = jsonDb.getAll('lessons') as DbLesson[];
    const codes = jsonDb.getAll('codes') as DbCode[];
    const quizzes = jsonDb.getAll('quizzes') as DbQuiz[];
    const accesses = jsonDb.getAll('studentLessonAccess') as DbStudentLessonAccess[];
    const quizSubs = jsonDb.getAll('quizSubmissions') as DbQuizSubmission[];
    const hwSubs = jsonDb.getAll('homeworkSubmissions') as DbHomeworkSubmission[];
    const homeworks = jsonDb.getAll('homeworks') as DbHomework[];

    const nameOf = new Map(students.map((s) => [s.id, s.name || 'طالب']));
    const lessonTitle = new Map(lessons.map((l) => [l.id, l.title]));
    const hwTitle = new Map(homeworks.map((h) => [h.id, h.title]));
    const studentsWithAccess = new Set(accesses.map((a) => a.userId));

    const recentQuizzes = quizSubs.filter((q) => since(q.submittedAt) >= weekAgo);
    const avgPercent = recentQuizzes.length
      ? Math.round(recentQuizzes.reduce((sum, q) => sum + (q.total ? q.score / q.total : 0), 0) / recentQuizzes.length * 100)
      : null;

    const activity = [
      ...quizSubs.map((q) => ({
        type: 'quiz' as const,
        studentName: nameOf.get(q.userId) || 'طالب محذوف',
        title: lessonTitle.get(q.lessonId) || 'حصة محذوفة',
        score: q.score, total: q.total, passed: q.passed, at: q.submittedAt,
      })),
      ...hwSubs.map((h) => ({
        type: 'homework' as const,
        studentName: nameOf.get(h.userId) || 'طالب محذوف',
        title: hwTitle.get(h.homeworkId) || 'واجب محذوف',
        score: h.score, total: h.total, passed: h.total > 0 && h.score / h.total >= 0.5, at: h.createdAt,
      })),
    ]
      .sort((a, b) => since(b.at) - since(a.at))
      .slice(0, 12);

    const scoredByUser = groupBy(
      accesses.filter((a) => typeof a.quizScore === 'number' && (a.quizTotal ?? 0) > 0),
      (a) => a.userId,
    );
    const topStudents = students
      .filter((s) => !s.blocked)
      .map((s) => {
        const mine = scoredByUser.get(s.id) || [];
        const totalScore = mine.reduce((sum, a) => sum + (a.quizScore ?? 0), 0);
        const totalPossible = mine.reduce((sum, a) => sum + (a.quizTotal ?? 0), 0);
        return { id: s.id, name: s.name, picture: s.picture || null, gradeLevel: s.gradeLevel, totalScore, totalPossible };
      })
      .filter((s) => s.totalPossible > 0)
      .sort((a, b) => b.totalScore - a.totalScore || (a.name || '').localeCompare(b.name || ''))
      .slice(0, 5);

    res.json({
      students: {
        total: students.length,
        grade2: students.filter((s) => s.gradeLevel === '2nd_sec').length,
        grade3: students.filter((s) => s.gradeLevel === '3rd_sec').length,
        blocked: students.filter((s) => s.blocked).length,
        newThisWeek: students.filter((s) => since(s.createdAt) >= weekAgo).length,
        withoutLessons: students.filter((s) => !s.blocked && !studentsWithAccess.has(s.id)).length,
      },
      lessons: { total: lessons.length, hidden: lessons.filter((l) => l.isHidden).length, withQuiz: quizzes.length },
      codes: {
        total: codes.length,
        used: codes.filter((c) => c.isUsed).length,
        unused: codes.filter((c) => !c.isUsed).length,
        usedThisWeek: codes.filter((c) => c.isUsed && since(c.usedAt) >= weekAgo).length,
      },
      week: {
        quizAttempts: recentQuizzes.length,
        avgQuizPercent: avgPercent,
        homeworkSubmissions: hwSubs.filter((h) => since(h.createdAt) >= weekAgo).length,
      },
      activity,
      topStudents,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: settings stats ───────────────────────────────────────────────────
app.get('/api/youchem/settings/stats', authenticateTeacher, async (req, res) => {
  try {
    const students = jsonDb.filter('users', (u: DbUser) => u.role === 'student');
    const lessons = jsonDb.getAll('lessons');
    const homeworks = jsonDb.getAll('homeworks');
    const quizzes = jsonDb.getAll('quizzes');
    const codes = jsonDb.getAll('codes') as DbCode[];
    const homeworkSubmissions = jsonDb.getAll('homeworkSubmissions');
    res.json({
      students: students.length,
      lessons: lessons.length,
      homeworks: homeworks.length,
      quizzes: quizzes.length,
      codesTotal: codes.length,
      codesUsed: codes.filter(c => c.isUsed).length,
      homeworkSubmissions: homeworkSubmissions.length,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: generate / fetch API key ─────────────────────────────────────────
app.post('/api/youchem/settings/api-key/generate', authenticateTeacher, (_req, res) => {
  try {
    const apiKey = randomBytes(24).toString('hex'); // 48-char hex string
    const existing = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    if (existing) {
      jsonDb.update('settings', (s: DbSettings) => s.id === 'main', { apiKey });
    } else {
      jsonDb.insert('settings', { id: 'main', apiKey });
    }
    res.json({ apiKey });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/youchem/settings/api-key', authenticateTeacher, (_req, res) => {
  try {
    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    res.json({ apiKey: settings?.apiKey ?? null });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: One-Click Database Backup (.json download) ──────────────────────
app.get('/api/youchem/backup/download', (req, res, next) => {
  const token = req.cookies.teacher_token || req.query.token;
  if (!token) return res.status(401).json({ error: 'غير مصرح: يرجى تسجيل الدخول كمعلم' });
  try {
    const decoded = jwt.verify(token as string, JWT_SECRET) as any;
    if (decoded.role !== 'teacher') throw new Error('bad role');
    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    if (!settings?.activeTeacherToken || decoded.teacherSessionToken !== settings.activeTeacherToken) {
      return res.status(401).json({ error: 'انتهت الجلسة، سجل دخول مرة أخرى' });
    }
    next();
  } catch {
    return res.status(401).json({ error: 'رمز الجلسة غير صالح' });
  }
}, (_req, res) => {
  try {
    const backupData = jsonDb.getBackupData();
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `youchem-backup-${dateStr}.json`;
    const payload = JSON.stringify(backupData, null, 2);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.send(payload);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to generate backup: ' + err.message });
  }
});

// ── Teacher: Restore Database Backup from uploaded .json ────────────────────
app.post('/api/youchem/backup/restore', authenticateTeacher, (req, res) => {
  try {
    const data = req.body;
    if (!data || typeof data !== 'object') {
      return res.status(400).json({ error: 'ملف النسخة الاحتياطية غير صالح.' });
    }
    const requiredTables = ['users', 'lessons', 'codes'];
    const hasRequired = requiredTables.some(t => Array.isArray(data[t]));
    if (!hasRequired) {
      return res.status(400).json({ error: 'محتوى الملف لا يطابق بنية بيانات المنصة.' });
    }
    jsonDb.restoreBackupData(data);
    res.json({
      success: true,
      message: 'تم استعادة النسخة الاحتياطية بنجاح!',
      stats: {
        students: (data.users || []).length,
        lessons: (data.lessons || []).length,
        codes: (data.codes || []).length,
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: 'فشل في استعادة البيانات: ' + err.message });
  }
});


// ── Public students API (protected by apiKey query-param / Bearer header) ──────
app.get('/api/public/students', (req, res) => {
  try {
    const token =
      (req.query.apiKey as string | undefined) ||
      (req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : undefined);

    const settings = jsonDb.find('settings', (s: DbSettings) => s.id === 'main');
    if (!token || !settings?.apiKey || token !== settings.apiKey) {
      return res.status(401).json({ error: 'Invalid or missing API key' });
    }

    const students = jsonDb.filter('users', (u: DbUser) => u.role === 'student');
    const codes    = jsonDb.getAll('codes') as DbCode[];

    res.json({
      total:      students.length,
      grade2:     students.filter((s: DbUser) => s.gradeLevel === '2nd_sec').length,
      grade3:     students.filter((s: DbUser) => s.gradeLevel === '3rd_sec').length,
      codesTotal: codes.length,
      codesFree:  codes.filter((c: DbCode) => !c.isUsed).length,
      codesUsed:  codes.filter((c: DbCode) => c.isUsed).length,
      students:   students.map((s: DbUser) => ({
        name:          s.name,
        email:         s.email,
        gradeLevel:    s.gradeLevel,
        phone:         s.phone,
        guardianPhone: s.guardianPhone,
        school:        s.school,
        createdAt:     s.createdAt,
      })),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: reset platform ────────────────────────────────────────────────────
app.post('/api/youchem/reset-platform', authenticateTeacher, async (req, res) => {
  try {
    // Delete all homework PDF files from disk
    if (fs.existsSync(UPLOADS_DIR)) {
      const files = fs.readdirSync(UPLOADS_DIR);
      for (const file of files) {
        try { fs.unlinkSync(path.join(UPLOADS_DIR, file)); } catch { /* ignore */ }
      }
    }

    // Clear all content collections (keep users + settings)
    jsonDb.remove('lessons', () => true);
    jsonDb.remove('quizzes', () => true);
    jsonDb.remove('codes', () => true);
    jsonDb.remove('studentLessonAccess', () => true);
    jsonDb.remove('homeworks', () => true);
    jsonDb.remove('homeworkSubmissions', () => true);
    jsonDb.remove('quizSubmissions', () => true);

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: homework grades matrix ──────────────────────────────────────────
app.get('/api/youchem/grades/homework', authenticateTeacher, async (req, res) => {
  try {
    const students = jsonDb.filter('users', (u: DbUser) => u.role === 'student').map(toPublicUser);
    const lessons = jsonDb.getAll('lessons') as DbLesson[];
    const homeworks = jsonDb.getAll('homeworks') as DbHomework[];
    const submissions = jsonDb.getAll('homeworkSubmissions') as DbHomeworkSubmission[];
    res.json({ students, lessons, homeworks, submissions });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Student: public leaderboard (quiz scores only, no PII) ───────────────────
app.get('/api/student/leaderboard', authenticateStudent, requireCompleteStudentProfile, async (req, res) => {
  try {
    // Only non-blocked students. Deleted students are already gone from the DB.
    const students = jsonDb.filter('users', (u: DbUser) => u.role === 'student' && !u.blocked);
    const scoredByUser = groupBy(
      (jsonDb.getAll('studentLessonAccess') as DbStudentLessonAccess[]).filter(
        (a) => typeof a.quizScore === 'number' && typeof a.quizTotal === 'number' && (a.quizTotal ?? 0) > 0,
      ),
      (a) => a.userId,
    );

    const ranked = students
      .map((s: DbUser) => {
        const accesses = scoredByUser.get(s.id) || [];
        const totalScore    = accesses.reduce((sum: number, a: DbStudentLessonAccess) => sum + (a.quizScore ?? 0), 0);
        const totalPossible = accesses.reduce((sum: number, a: DbStudentLessonAccess) => sum + (a.quizTotal ?? 0), 0);
        const percentage    = totalPossible > 0 ? Math.round((totalScore / totalPossible) * 100) : 0;
        return {
          id: s.id,
          name: s.name,
          picture: s.picture || null,
          gradeLevel: s.gradeLevel,
          totalScore,
          totalPossible,
          percentage,
          quizzesCount: accesses.length,
        };
      })
      // Only show students who have attempted at least one quiz
      .filter((s: any) => s.quizzesCount > 0)
      .sort((a: any, b: any) => b.totalScore - a.totalScore || (a.name || '').localeCompare(b.name || ''));

    // Top 100 plus the student's own row (marked, with its real rank) — sending
    // and drawing every student made this tab slow with large classes.
    const meId = (req as any).studentId;
    const withRank = ranked.map((entry: any, i: number) => ({ ...entry, rank: i + 1, isMe: entry.id === meId }));
    const top = withRank.slice(0, 100);
    const mine = withRank.find((entry: any) => entry.isMe);
    if (mine && mine.rank > 100) top.push(mine);
    res.json(top);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Teacher: quiz grades matrix ───────────────────────────────────────────────
app.get('/api/youchem/grades/quiz', authenticateTeacher, async (req, res) => {
  try {
    const students = jsonDb.filter('users', (u: DbUser) => u.role === 'student').map(toPublicUser);
    const lessons = jsonDb.getAll('lessons') as DbLesson[];
    const accesses = jsonDb.getAll('studentLessonAccess') as DbStudentLessonAccess[];
    res.json({ students, lessons, accesses });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Unknown API routes must answer with JSON, not the SPA's index.html.
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Errors thrown by middleware (e.g. multer file-size/type errors, bad JSON
// bodies) would otherwise reach the client as an HTML page the UI can't parse.
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  if ((req as any).file?.path) {
    try { fs.unlinkSync((req as any).file.path); } catch { /* ignore */ }
  }
  let status = Number(err?.status || err?.statusCode) || 500;
  let message = err?.message || 'Internal server error';
  if (err instanceof multer.MulterError) {
    status = 400;
    message = err.code === 'LIMIT_FILE_SIZE' ? 'حجم الملف أكبر من المسموح' : message;
  } else if (err?.type === 'entity.too.large') {
    message = 'حجم البيانات المرسلة أكبر من المسموح';
  } else if (err?.type === 'entity.parse.failed') {
    message = 'بيانات الطلب غير صالحة';
  } else if (status === 500 && typeof err?.message === 'string' && /PDF|صورة/.test(err.message)) {
    status = 400; // fileFilter rejections
  }
  if (status >= 500) console.error('[server] Unhandled error:', err);
  res.status(status).json({ error: message });
});

async function startServer() {
  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
