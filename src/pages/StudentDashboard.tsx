import { Fragment, useState, useEffect, type FormEvent, type MouseEvent, useRef } from 'react';
import { RichText, renderRichText } from '../components/RichText';
import {
  Video, CheckCircle, Lock, PlayCircle, FileText, ClipboardList,
  Key, X, XCircle, Maximize2, Sun, Moon, Trophy, Medal, Award, Languages,
  Menu, Folder, Download, LogOut,
  Sparkles, ClipboardCheck, CalendarClock,
} from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import { useLang } from '../context/LanguageContext';
import { tr } from '../lib/translations';
import { startPageTransition } from '../lib/viewTransitions';
import { getLessonThumbnailUrl, getYouTubeThumbnailUrl } from '../lib/videoThumbnail';
import { QuizAnswerReview } from '../components/QuizAnswerReview';
import { toast } from '../components/Feedback';
import {
  type ExamTiming, getLocalDeadline, useExamCountdown, ExamTimerBadge,
  answersStorageKey, loadSavedAnswers, saveAnswers, clearSavedAnswers,
} from '../components/ExamTimer';
import { BrandLogo } from '../components/BrandLogo';

const ANSWER_LETTERS = ['A', 'B', 'C', 'D'];

interface Question { question: string; image: string | null; options?: string[] | null; }
interface Result {
  question: string; image: string | null; options?: string[] | null;
  studentAnswer: string | null; correctAnswer: string; isCorrect: boolean;
}

type ModalStep = 'code' | 'exam' | 'results' | 'access';
type Section = 'lessons' | 'promo-code' | 'recent-quizzes' | 'homework' | 'files' | 'leaderboard';

export function StudentDashboard() {
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const { lang, toggleLang } = useLang();
  const [section, setSection] = useState<Section>('lessons');
  const [lessons, setLessons] = useState<any[]>([]);
  const [accesses, setAccesses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [homeworks, setHomeworks] = useState<any[]>([]);
  const [homeworksLoading, setHomeworksLoading] = useState(true);

  const [leaderboard, setLeaderboard] = useState<any[]>([]);
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);
  const [recentQuizzes, setRecentQuizzes] = useState<any[]>([]);
  const [recentQuizzesLoading, setRecentQuizzesLoading] = useState(false);
  const [recentQuizzesError, setRecentQuizzesError] = useState('');
  const [expandedQuizId, setExpandedQuizId] = useState<string | null>(null);

  const [manualGrades, setManualGrades] = useState<any[]>([]);
  const [showGradeNotice, setShowGradeNotice] = useState(false);
  const [revealedGradeIds, setRevealedGradeIds] = useState<string[]>([]);

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  /* ── Modal / flow state ── */
  const [modalLesson, setModalLesson] = useState<any>(null);
  const [modalStep, setModalStep] = useState<ModalStep>('code');

  /* code entry */
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [promoCode, setPromoCode] = useState('');
  const [promoCodeError, setPromoCodeError] = useState('');
  const [promoCodeMessage, setPromoCodeMessage] = useState('');
  const [redeemingPromo, setRedeemingPromo] = useState(false);

  /* exam */
  const [questions, setQuestions] = useState<Question[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const [examTiming, setExamTiming] = useState<ExamTiming | null>(null);

  /* results */
  const [results, setResults] = useState<Result[]>([]);
  const [score, setScore] = useState(0);
  const [total, setTotal] = useState(0);

  /* fullscreen image (inside modal) */
  const [fullscreenImg, setFullscreenImg] = useState<string | null>(null);

  /* ── Keyboard nav refs ── */
  const navBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const sectionTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSectionRef = useRef<Section | null>(null);

  const handleSectionChange = (nextSection: Section) => {
    setIsSidebarOpen(false);
    if (nextSection === section) return;
    setSection(nextSection);
  };

  const handleLessonNavigation = (event: MouseEvent<HTMLAnchorElement>, to: string) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    startPageTransition(() => navigate(to));
  };

  useEffect(() => () => {
    if (sectionTransitionTimerRef.current) clearTimeout(sectionTransitionTimerRef.current);
  }, []);

  /* ── Data fetching ── */
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/student/lessons');
        if (res.ok) {
          const data = await res.json();
          setLessons(data.lessons);
          setAccesses(data.accesses);
        } else {
          navigate('/');
        }
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    })();
  }, [navigate]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/student/grades');
        if (res.ok) {
          const data = await res.json();
          setManualGrades(data);
          if (data.length > 0) setShowGradeNotice(true);
        }
      } catch (err) {
        console.error(err);
      }
    })();
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/student/homeworks');
        if (res.ok) setHomeworks(await res.json());
      } catch (err) {
        console.error(err);
      } finally {
        setHomeworksLoading(false);
      }
    })();
  }, []);

  const refreshAccesses = async () => {
    try {
      const r = await fetch('/api/student/lessons');
      if (r.ok) { const d = await r.json(); setAccesses(d.accesses); }
    } catch { /* ignore */ }
  };

  const fetchLeaderboard = async () => {
    setLeaderboardLoading(true);
    try {
      const r = await fetch('/api/student/leaderboard');
      if (r.ok) setLeaderboard(await r.json());
    } catch { /* ignore */ }
    setLeaderboardLoading(false);
  };

  const fetchRecentQuizzes = async () => {
    setRecentQuizzesLoading(true);
    setRecentQuizzesError('');
    try {
      const response = await fetch('/api/student/recent-quizzes');
      if (!response.ok) throw new Error('Failed to load recent quizzes');
      setRecentQuizzes(await response.json());
    } catch (error) {
      console.error(error);
      setRecentQuizzesError(tr('recentQuizzesLoadError', lang));
    } finally {
      setRecentQuizzesLoading(false);
    }
  };

  const handlePromoRedeem = async (e: FormEvent) => {
    e.preventDefault();
    setPromoCodeError('');
    setPromoCodeMessage('');
    setRedeemingPromo(true);
    try {
      const res = await fetch('/api/student/promo-code/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoCode.trim().toUpperCase() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPromoCodeError(data.error || tr('errGeneric', lang));
      } else {
        setPromoCodeMessage(data.kind === 'multi'
          ? tr('multiCodeSuccess', lang)
          : tr('promoCodeSuccess', lang).replace('{count}', String(data.unlockedCount)));
        setPromoCode('');
        await refreshAccesses();
      }
    } catch {
      setPromoCodeError(tr('errGenericNet', lang));
    }
    setRedeemingPromo(false);
  };

  useEffect(() => {
    if (section === 'leaderboard' && leaderboard.length === 0) fetchLeaderboard();
    if (section === 'recent-quizzes') fetchRecentQuizzes();
  }, [section]);

  /* ── Modal helpers ── */
  const openModal = (lesson: any) => {
    setModalLesson(lesson);
    setModalStep('code');
    setCode(''); setCodeError('');
    setQuestions([]); setAnswers([]);
    setResults([]); setScore(0); setTotal(0);
    setUnanswered(false); setFullscreenImg(null);
  };

  const closeModal = () => {
    // Activating a code grants access even if the exam is skipped or failed,
    // so refresh the cards; otherwise the lesson stays shown as locked and
    // the (now used) code can't be entered again.
    if (modalStep !== 'code') void refreshAccesses();
    setModalLesson(null);
    setFullscreenImg(null);
  };

  /* ── Step 2 → 3 / access: submit code ── */
  const handleCodeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setCodeError(''); setUnlocking(true);
    try {
      const res = await fetch('/api/student/exam/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim().toUpperCase(), lessonId: modalLesson.id }),
      });
      const data = await res.json();
      if (!res.ok) { setCodeError(data.error || tr('errGeneric', lang)); setUnlocking(false); return; }

      if (data.quizExists) {
        const timing: ExamTiming | null = data.timed
          ? { examDurationMinutes: data.examDurationMinutes, startedAt: data.startedAt, serverNow: data.serverNow }
          : null;
        setExamTiming(timing);
        setQuestions(data.questions);
        setAnswers(loadSavedAnswers(answersStorageKey(modalLesson.id, timing?.startedAt), data.questions.length));
        setModalStep('exam');
      } else {
        await refreshAccesses();
        setModalStep('access');
      }
    } catch {
      setCodeError(tr('errGenericNet', lang));
    }
    setUnlocking(false);
  };

  /* ── Step 3 → 4: submit exam ── */
  const examAnswersKey = modalLesson ? answersStorageKey(modalLesson.id, examTiming?.startedAt) : null;
  useEffect(() => {
    if (examAnswersKey && modalStep === 'exam') saveAnswers(examAnswersKey, answers);
  }, [examAnswersKey, answers, modalStep]);

  const submittingExamRef = useRef(false);
  const handleSubmitExam = async (auto = false) => {
    if (submittingExamRef.current) return;
    if (!auto && answers.includes('')) {
      setUnanswered(true);
      const idx = answers.indexOf('');
      document.getElementById(`mq-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (auto) toast.info(lang === 'ar' ? 'الوقت خلص — الامتحان اتسلّم بالإجابات اللي جاوبتها' : "Time's up — your exam was submitted with your answers so far");
    submittingExamRef.current = true;
    setUnanswered(false); setSubmitting(true);
    try {
      const res = await fetch('/api/student/exam/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lessonId: modalLesson.id, answers }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        clearSavedAnswers(examAnswersKey);
        setExamTiming(null);
        setResults(data.results);
        setScore(data.score);
        setTotal(data.total);
        setModalStep('results');
        await refreshAccesses();
      } else {
        toast.error(data.error || tr('errGeneric', lang));
        if (data.timeExpired) {
          // Attempt expired: the lesson is open, so continue from the lesson page.
          clearSavedAnswers(examAnswersKey);
          setExamTiming(null);
          await refreshAccesses();
          setModalStep('access');
        }
      }
    } catch {
      toast.error(tr('errGenericNet', lang));
    }
    submittingExamRef.current = false;
    setSubmitting(false);
  };

  const examDeadline = modalLesson && modalStep === 'exam' ? getLocalDeadline(examTiming) : null;
  const examSecondsLeft = useExamCountdown(examDeadline, () => { void handleSubmitExam(true); });

  const passed = total > 0 ? score >= Math.ceil(total / 2) : false;
  const pct    = total > 0 ? Math.round((score / total) * 100) : 0;

  /* ════════════════════════════════════════════════════ */

  return (
    <div className="min-h-screen flex" dir={lang === 'ar' ? 'rtl' : 'ltr'}>

      {/* Mobile sidebar overlay */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 dim-overlay z-40 lg:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {/* ── Sidebar ── */}
      <aside
        className={`fixed inset-y-0 right-0 z-50 w-64 neon-panel drawer drawer-motion border-l border-slate-200 flex flex-col lg:relative lg:translate-x-0 ${
          isSidebarOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* Brand */}
        <div className="h-20 flex items-center justify-between px-4 border-b border-slate-200 shrink-0">
          <BrandLogo
            alt={tr('logoAlt', lang)}
            className="h-14 w-auto object-contain"
            onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }}
          />
          <button
            onClick={() => setIsSidebarOpen(false)}
            className="lg:hidden text-slate-400 hover:text-slate-700 p-1 rounded-lg shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Nav items */}
        <nav
          className="flex-1 p-3 space-y-0.5 overflow-y-auto"
          onKeyDown={e => {
            const sections: Section[] = ['lessons', 'promo-code', 'recent-quizzes', 'homework', 'files', 'leaderboard'];
            const cur = sections.indexOf(section);
            if (e.key === 'ArrowDown') { e.preventDefault(); const next = sections[Math.min(cur + 1, sections.length - 1)]; handleSectionChange(next); navBtnRefs.current[Math.min(cur + 1, sections.length - 1)]?.focus(); }
            if (e.key === 'ArrowUp')   { e.preventDefault(); const next = sections[Math.max(cur - 1, 0)]; handleSectionChange(next); navBtnRefs.current[Math.max(cur - 1, 0)]?.focus(); }
          }}
        >
          {([
            { id: 'lessons',     label: tr('tabLessons', lang),     Icon: Video },
            { id: 'promo-code',  label: tr('tabPromoCode', lang),   Icon: Sparkles },
            { id: 'recent-quizzes', label: tr('tabRecentQuizzes', lang), Icon: ClipboardCheck },
            { id: 'homework',    label: tr('tabHomework', lang),    Icon: ClipboardList },
            { id: 'files',       label: tr('tabFiles', lang),       Icon: Folder },
            { id: 'leaderboard', label: tr('tabLeaderboard', lang), Icon: Trophy },
          ] as const).map(({ id, label, Icon }, idx) => (
            <button
              key={id}
              ref={el => { navBtnRefs.current[idx] = el; }}
              onClick={() => handleSectionChange(id)}
              className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl font-medium text-sm transition-colors ${
                section === id
                  ? 'nav-active'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/70 dark:hover:bg-white/5 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {label}
            </button>
          ))}
        </nav>

        {/* Bottom: theme + lang toggles */}
        <div className="p-3 border-t border-slate-200 shrink-0 space-y-0.5">
          <button
            onClick={toggleTheme}
            className="w-full flex items-center gap-3 px-4 py-2.5 text-slate-500 hover:bg-slate-50 hover:text-slate-900 rounded-xl transition-colors font-medium text-sm"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            {theme === 'dark' ? tr('dayMode', lang) : tr('nightMode', lang)}
          </button>
          <button
            onClick={toggleLang}
            className="w-full flex items-center gap-3 px-4 py-2.5 text-slate-500 hover:bg-slate-50 hover:text-slate-900 rounded-xl transition-colors font-medium text-sm"
          >
            <Languages className="w-4 h-4 shrink-0" />
            {lang === 'ar' ? 'English' : 'العربية'}
          </button>
        </div>
      </aside>

      {/* ── Main content ── */}
      <main className="flex-1 flex flex-col min-w-0">

        <header className="h-20 neon-panel border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between px-6 lg:px-8 shrink-0">
          <div className="flex items-center gap-3">
            <button onClick={() => setIsSidebarOpen(true)} aria-label={lang === 'ar' ? 'فتح القائمة' : 'Open menu'} className="lg:hidden text-slate-500 hover:text-slate-700 dark:hover:text-white p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-white/5">
              <Menu className="w-6 h-6" />
            </button>
            <BrandLogo alt={tr('logoAlt', lang)} className="h-8 w-auto object-contain lg:hidden" />
          </div>
          <div className="flex items-center gap-3">
            <button onClick={toggleTheme} title={theme === 'dark' ? tr('dayMode', lang) : tr('nightMode', lang)} className="theme-toggle">
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>
            <button onClick={toggleLang} className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors border border-slate-200/80 dark:border-white/10 rounded-xl px-3 py-2 bg-white/50 dark:bg-white/5">
              <Languages className="w-3.5 h-3.5" />
              {lang === 'ar' ? 'EN' : 'عربي'}
            </button>
          </div>
        </header>

        <div className="flex-1 p-4 lg:p-8 overflow-auto">
        <div id="student-dashboard-section" key={section} className="dashboard-section-enter">

        {/* Welcome Banner */}
        <div className="mb-8 p-6 sm:p-8 neon-card rounded-3xl relative overflow-hidden flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="relative z-10">
            <h2 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tracking-tight">{tr('welcomeHeading', lang)}</h2>
            <p className="text-slate-500 dark:text-slate-400 mt-1.5 text-sm sm:text-base leading-relaxed">{tr('welcomeSub', lang)}</p>
          </div>
        </div>

        {section === 'promo-code' && (
          <div className="neon-card rounded-2xl p-5 sm:p-6 mb-6 border border-indigo-100 bg-indigo-50/40" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
            <div className="flex items-start gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-indigo-100 flex items-center justify-center shrink-0">
                <Key className="w-5 h-5 text-indigo-600" />
              </div>
              <div>
                <h2 className="font-bold text-slate-900">{tr('promoCodeTitle', lang)}</h2>
                <p className="text-sm text-slate-500 mt-1">{tr('promoCodeSub', lang)}</p>
              </div>
            </div>
            <form onSubmit={handlePromoRedeem} className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                required
                value={promoCode}
                onChange={e => { setPromoCode(e.target.value.toUpperCase()); setPromoCodeError(''); }}
                placeholder={tr('promoCodePlaceholder', lang)}
                className="neon-input flex-1 px-4 py-3 rounded-xl font-mono uppercase tracking-widest"
                dir="ltr"
                autoComplete="off"
              />
              <button
                type="submit"
                disabled={redeemingPromo || !promoCode.trim()}
                className="neon-btn px-5 py-3 rounded-xl font-bold disabled:opacity-50"
              >
                {redeemingPromo ? tr('verifying', lang) : tr('promoCodeRedeem', lang)}
              </button>
            </form>
            {promoCodeError && <p className="text-red-500 text-sm font-semibold mt-3">{promoCodeError}</p>}
            {promoCodeMessage && <p className="text-emerald-600 text-sm font-semibold mt-3">{promoCodeMessage}</p>}
          </div>
        )}

        {/* ── Lessons Grid ── */}
        {section === 'lessons' && (loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5" aria-busy="true" aria-label={tr('loading', lang)}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="neon-card rounded-3xl overflow-hidden">
                <div className="skeleton aspect-video" />
                <div className="p-5 space-y-3">
                  <div className="skeleton h-4 w-3/4 rounded" />
                  <div className="skeleton h-3 w-1/3 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 motion-stagger">
            {lessons.map((lesson) => {
              const access     = accesses.find(a => a.lessonId === lesson.id);
              const isUnlocked = !!access;
              const thumbnailUrl = getLessonThumbnailUrl(lesson);

              const cardInner = (
                <div className="neon-card rounded-3xl overflow-hidden h-full flex flex-col group/card ">
                  {/* Thumbnail */}
                  <div className="relative aspect-video bg-slate-100">
                    <div className="absolute inset-0 flex items-center justify-center">
                      <Video className="w-10 h-10 text-slate-300" />
                    </div>
                    {thumbnailUrl && (
                      <img
                        src={thumbnailUrl}
                        alt=""
                        loading="lazy"
                        className="absolute inset-0 h-full w-full object-cover"
                        onError={event => { event.currentTarget.style.display = 'none'; }}
                      />
                    )}
                    {/* Lock / check badge */}
                    <div className={`absolute top-3.5 right-3.5 p-2 rounded-xl shadow-sm ${isUnlocked ? 'bg-emerald-500 text-white' : 'bg-white/90 dark:bg-slate-900/85 border border-slate-200/50 dark:border-white/10 text-slate-500'}` }>
                      {isUnlocked
                        ? <CheckCircle className="w-4 h-4 text-white" />
                        : <Lock className="w-4 h-4 text-slate-400" />}
                    </div>
                  </div>
                  {/* Info */}
                  <div className="p-5 flex-1 flex flex-col">
                    <h3 className="font-bold text-slate-900 group-hover:text-indigo-700 mb-3 leading-snug">
                      {lesson.title}
                    </h3>
                    <div className="mt-auto flex items-center justify-between pt-3 border-t border-slate-100">
                      <span className={`text-xs font-semibold ${isUnlocked ? 'text-emerald-600' : 'text-slate-400'}`}>
                        {isUnlocked ? tr('lessonUnlocked', lang) : tr('lessonLocked', lang)}
                      </span>
                      <div className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${isUnlocked ? 'bg-indigo-50' : 'bg-slate-100'}`}>
                        {isUnlocked
                          ? <PlayCircle className="w-4 h-4 text-indigo-600" />
                          : <Key className="w-4 h-4 text-slate-400" />}
                      </div>
                    </div>
                  </div>
                </div>
              );

              return isUnlocked ? (
                <Link to={`/lessons/${lesson.id}`} key={lesson.id} onClick={event => handleLessonNavigation(event, `/lessons/${lesson.id}`)} className="block group">
                  {cardInner}
                </Link>
              ) : (
                <button key={lesson.id} onClick={() => openModal(lesson)} className="block group text-start w-full">
                  {cardInner}
                </button>
              );
            })}

            {lessons.length === 0 && (
              <div className="col-span-full p-12 text-center text-slate-400 neon-card rounded-2xl">
                {tr('noLessons', lang)}
              </div>
            )}
          </div>
        ))}

        {section === 'recent-quizzes' && (
          <section className="max-w-4xl mx-auto space-y-5">
            <div>
              <h2 className="text-xl font-bold text-slate-900">{tr('tabRecentQuizzes', lang)}</h2>
              <p className="text-sm text-slate-500 mt-1">{tr('recentQuizzesSubtitle', lang)}</p>
            </div>
            {recentQuizzesLoading ? (
              <div className="neon-card rounded-2xl p-10 text-center text-slate-400">{tr('loading', lang)}</div>
            ) : recentQuizzesError ? (
              <div className="neon-card rounded-2xl p-8 text-center space-y-3">
                <p className="text-red-600 font-semibold">{recentQuizzesError}</p>
                <button onClick={() => void fetchRecentQuizzes()} className="text-indigo-600 hover:underline font-bold text-sm">
                  {tr('retryLoad', lang)}
                </button>
              </div>
            ) : recentQuizzes.length === 0 ? (
              <div className="neon-card rounded-2xl p-10 text-center">
                <ClipboardCheck className="w-10 h-10 mx-auto text-slate-300 mb-3" />
                <p className="font-semibold text-slate-600">{tr('noRecentQuizzes', lang)}</p>
              </div>
            ) : (
              <div className="space-y-4 motion-stagger">
                {recentQuizzes.map((attempt: any) => {
                  const isExpanded = expandedQuizId === attempt.id;
                  const percentage = attempt.total > 0 ? Math.round((attempt.score / attempt.total) * 100) : 0;
                  return (
                    <article key={attempt.id} className="neon-card rounded-2xl overflow-hidden">
                      <div className="p-5 flex flex-col sm:flex-row sm:items-center gap-4">
                        <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${attempt.passed ? 'bg-emerald-50' : 'bg-amber-50'}`}>
                          <ClipboardCheck className={`w-5 h-5 ${attempt.passed ? 'text-emerald-600' : 'text-amber-600'}`} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <h3 className="font-bold text-slate-900 truncate">{attempt.lessonTitle}</h3>
                          <p className="flex items-center gap-1.5 text-xs text-slate-400 mt-1">
                            <CalendarClock className="w-3.5 h-3.5" />
                            {attempt.submittedAt ? new Date(attempt.submittedAt).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US') : ''}
                          </p>
                        </div>
                        <div className="sm:text-center shrink-0">
                          <p className={`text-lg font-extrabold ${attempt.passed ? 'text-emerald-600' : 'text-amber-600'}`}>
                            <span dir="ltr">{attempt.score} / {attempt.total}</span>
                          </p>
                          <p className="text-xs text-slate-400">{percentage}%</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setExpandedQuizId(isExpanded ? null : attempt.id)}
                          className="neon-btn px-4 py-2 rounded-xl text-sm font-bold shrink-0"
                          aria-expanded={isExpanded}
                        >
                          {isExpanded ? tr('hideCorrection', lang) : tr('viewCorrection', lang)}
                        </button>
                        {lessons.some((lesson: any) => lesson.id === attempt.lessonId) && (
                          <Link to={`/lessons/${attempt.lessonId}`} onClick={event => handleLessonNavigation(event, `/lessons/${attempt.lessonId}`)} className="text-indigo-600 hover:text-indigo-800 text-sm font-semibold shrink-0">
                            {tr('openLesson', lang)}
                          </Link>
                        )}
                      </div>
                      {isExpanded && (
                        <div className="border-t border-slate-100 p-4 sm:p-5 space-y-3">
                          {(attempt.results || []).map((result: any, index: number) => (
                            <div key={`${attempt.id}-${index}`} className={`rounded-xl border p-4 ${result.isCorrect ? 'border-emerald-200 bg-emerald-50/60' : 'border-red-200 bg-red-50/50'}`}>
                              <div className="flex items-start gap-3">
                                <span className="w-7 h-7 rounded-full bg-white text-slate-600 border border-slate-200 font-bold text-xs flex items-center justify-center shrink-0">
                                  {index + 1}
                                </span>
                                <div className="min-w-0 flex-1 space-y-2">
                                  <p dir="auto" className="font-semibold text-slate-800 text-sm whitespace-pre-wrap text-start">{renderRichText(result.question)}</p>
                                  {result.image && <img src={result.image} alt="" className="max-h-56 max-w-full object-contain rounded-lg bg-white" />}
                                  <QuizAnswerReview
                                    options={result.options}
                                    studentAnswer={result.studentAnswer}
                                    correctAnswer={result.correctAnswer}
                                    studentLabel={tr('yourAnswer', lang)}
                                    correctLabel={tr('correctAnswer', lang)}
                                    explanation={result.explanation}
                                    explanationLabel={tr('explanation', lang)}
                                  />
                                </div>
                              </div>
                            </div>
                          ))}
                          {(!attempt.results || attempt.results.length === 0) && (
                            <p className="text-sm text-slate-400 text-center">{tr('noCorrectionSaved', lang)}</p>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* ── Homework Grid ── */}
        {section === 'homework' && (homeworksLoading ? (
          <div className="text-center p-12 text-slate-400">{tr('loading', lang)}</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 motion-stagger">
            {homeworks.map((hw) => (
              <div key={hw.id} className="neon-card rounded-2xl p-5 h-full flex flex-col">
                <div className="flex items-start gap-3 mb-4">
                  <div className="w-10 h-10 rounded-xl bg-indigo-50 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5 text-indigo-600" />
                  </div>
                  <h3 className="font-bold text-slate-900 leading-snug pt-1">{hw.title}</h3>
                </div>
                <div className="mt-auto pt-4 flex items-center justify-between border-t border-slate-100">
                  {hw.submission ? (
                    <span className="text-sm font-bold text-emerald-600">
                      {tr('yourScore', lang)} <span dir="ltr">{hw.submission.score} / {hw.submission.total}</span>
                    </span>
                  ) : (
                    <span className="text-sm text-slate-400">{tr('notAnswered', lang)}</span>
                  )}
                  <Link to={`/homework/${hw.id}`} className="neon-btn px-4 py-2 rounded-lg text-sm font-bold">
                    {hw.submission ? tr('viewHw', lang) : tr('solveHw', lang)}
                  </Link>
                </div>
              </div>
            ))}
            {homeworks.length === 0 && (
              <div className="col-span-full p-12 text-center text-slate-400 neon-card rounded-2xl">
                {tr('noHomework', lang)}
              </div>
            )}
          </div>
        ))}

        {/* ── Leaderboard ── */}
        {section === 'leaderboard' && (leaderboardLoading ? (
          <div className="text-center p-12 text-slate-400">{tr('loadingLeaderboard', lang)}</div>
        ) : (
          <div className="max-w-2xl mx-auto">
            <div className="neon-card rounded-2xl overflow-hidden">
              {leaderboard.length === 0 ? (
                <div className="p-12 text-center text-slate-400">{tr('noResults', lang)}</div>
              ) : (
                  <div className="divide-y divide-slate-100 motion-stagger">
                  {leaderboard.map((entry: any, i: number) => {
                    const rank = entry.rank ?? i + 1;
                    const prevRank = i > 0 ? (leaderboard[i - 1].rank ?? i) : 0;
                    const medals = [
                      <Trophy key="1" className="w-5 h-5 text-amber-400" />,
                      <Medal  key="2" className="w-5 h-5 text-slate-400" />,
                      <Award  key="3" className="w-5 h-5 text-amber-600" />,
                    ];
                    const bgClass = rank === 1
                      ? 'bg-amber-50'
                      : rank === 2
                        ? 'bg-slate-50'
                        : rank === 3
                          ? 'bg-amber-50'
                          : '';
                    return (
                      <Fragment key={entry.id}>
                      {rank - prevRank > 1 && (
                        <div className="px-5 py-1.5 text-center text-slate-400 text-sm tracking-widest" aria-hidden="true">⋯</div>
                      )}
                      <div className={`flex items-center gap-4 px-5 py-4 ${entry.isMe ? 'bg-indigo-50 shadow-[inset_3px_0_0_var(--brand)]' : bgClass}`}>
                        <div className="w-8 shrink-0 flex items-center justify-center">
                          {rank <= 3
                            ? medals[rank - 1]
                            : <span className="text-sm font-bold text-slate-400">{rank}</span>}
                        </div>
                        <div className="w-10 h-10 rounded-full bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0 overflow-hidden">
                          {entry.picture
                            ? <img src={entry.picture} alt="" referrerPolicy="no-referrer" className="w-10 h-10 rounded-full object-cover" />
                            : <span className="text-sm font-bold text-indigo-700">{(entry.name || '؟')[0]}</span>}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-slate-900 truncate text-sm">{entry.name}{entry.isMe && <span className="ms-2 text-[11px] font-semibold text-indigo-600">({lang === 'ar' ? 'إنت' : 'You'})</span>}</p>
                          <p className="text-xs text-slate-400">
                            {entry.gradeLevel === '2nd_sec' ? tr('gradeLabel2', lang) : entry.gradeLevel === '3rd_sec' ? tr('gradeLabel3', lang) : ''}
                          </p>
                        </div>
                        <div className="text-left shrink-0">
                          <p className="font-bold text-indigo-700 text-sm">{entry.percentage}%</p>
                          <p className="text-xs text-slate-400"><span dir="ltr">{entry.totalScore}/{entry.totalPossible}</span> {tr('scoreUnit', lang)}</p>
                        </div>
                      </div>
                      </Fragment>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ))}

        {/* ── My student file ── */}
        {section === 'files' && (
          <div className="max-w-2xl mx-auto space-y-4">
            <div>
              <h2 className="text-xl font-bold text-slate-900">{tr('tabFiles', lang)}</h2>
              <p className="text-slate-500 text-sm mt-1">{tr('filesSubtitle', lang)}</p>
            </div>
            <div className="neon-card rounded-2xl p-6 sm:p-8 text-center">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center mb-4">
                <FileText className="w-8 h-8 text-indigo-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">ملف الطالب</h3>
              <p className="text-sm text-slate-500 mt-1 mb-6">
                يحتوي على بياناتك ودرجاتك ونشاطك في الحصص والواجبات.
              </p>
              <div className="flex flex-col sm:flex-row justify-center gap-3">
                <a
                  href="/api/student/my-file/view"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-indigo-200 text-indigo-700 hover:bg-indigo-50 text-sm font-bold transition-colors"
                >
                  <FileText className="w-4 h-4" />
                  {tr('viewStudentFile', lang)}
                </a>
                <a
                  href="/api/student/my-file/download"
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl neon-btn text-sm font-bold"
                >
                  <Download className="w-4 h-4" />
                  {tr('downloadStudentFile', lang)}
                </a>
              </div>
            </div>
          </div>
        )}

        </div>{/* end .dashboard-section-enter */}
        </div>{/* end .flex-1.p-4 */}
      </main>

      {/* ════════════════════════════════════════════════════
          Modal: Code → Exam → Results / Access
      ════════════════════════════════════════════════════ */}
      {modalLesson && (
        <div className="fixed inset-0 z-50 glass-overlay flex items-end sm:items-center justify-center p-0 sm:p-4 lesson-modal-enter"
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
          onClick={e => { if (e.target === e.currentTarget) closeModal(); }}
        >
          {/* Fullscreen image overlay */}
          {fullscreenImg && (
            <div
              className="absolute inset-0 z-10 bg-black/95 flex items-center justify-center p-4"
              onClick={() => setFullscreenImg(null)}
            >
              <button
                className="absolute top-4 left-4 text-white bg-white/10 hover:bg-white/20 rounded-full p-2 transition-colors"
                onClick={() => setFullscreenImg(null)}
              >
                <X className="w-6 h-6" />
              </button>
              <img
                src={fullscreenImg} alt={tr('questionImg', lang)}
                className="max-w-full max-h-full object-contain rounded-xl"
                onClick={e => e.stopPropagation()}
              />
            </div>
          )}

          <div className="neon-card w-full sm:max-w-2xl sm:rounded-3xl rounded-t-3xl max-h-[92vh] overflow-y-auto shadow-2xl lesson-modal-panel-enter border border-white/20 dark:border-white/10">

            {/* Modal header */}
            <div className="sticky top-0 neon-panel border-b border-slate-200/80 dark:border-white/10 px-6 py-4 flex items-center justify-between z-10">
              <div>
                <p className="font-bold text-slate-900 text-sm leading-snug">{modalLesson.title}</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  {modalStep === 'code'    ? tr('modalCodeStep', lang)
                  : modalStep === 'exam'   ? tr('modalExamStep', lang)
                  : modalStep === 'results'? tr('modalResultsStep', lang)
                  :                          tr('modalAccessStep', lang)}
                </p>
              </div>
              <button
                onClick={closeModal}
                className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center transition-colors shrink-0"
              >
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="p-5">

              {/* ── STEP: code ── */}
              {modalStep === 'code' && (
                <div className="space-y-5 py-4 lesson-step-enter">
                  <div className="flex justify-center">
                    <div className="w-14 h-14 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center">
                      <Key className="w-7 h-7 text-indigo-600" />
                    </div>
                  </div>
                  <div className="text-center">
                    <h2 className="text-xl font-bold text-slate-900 mb-1">{tr('accessCodeTitle', lang)}</h2>
                    <p className="text-sm text-slate-500">{tr('accessCodeSub', lang)}</p>
                  </div>
                  <form onSubmit={handleCodeSubmit} className="space-y-4">
                    <input
                      type="text" required
                      placeholder="YCH-XXXXXX"
                      value={code}
                      onChange={e => { setCode(e.target.value.toUpperCase()); setCodeError(''); }}
                      className="neon-input w-full px-4 py-4 rounded-xl text-center font-mono text-xl uppercase tracking-widest"
                      dir="ltr" autoComplete="off" autoFocus
                    />
                    {codeError && <p className="text-red-500 text-sm font-semibold text-center">{codeError}</p>}
                    <button
                      type="submit" disabled={unlocking || !code.trim()}
                      className="neon-btn w-full py-4 rounded-xl font-bold text-base disabled:opacity-50"
                    >
                      {unlocking
                        ? <span className="flex items-center justify-center gap-2">
                            <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin inline-block" />
                            {tr('verifying', lang)}
                          </span>
                        : tr('activateCode', lang)}
                    </button>
                  </form>
                </div>
              )}

              {/* ── STEP: exam ── */}
              {modalStep === 'exam' && (
                <div className="space-y-5 lesson-step-enter">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-sm text-slate-500">{tr('examInstructions', lang)}</p>
                    <div className="flex items-center gap-2 shrink-0">
                      <ExamTimerBadge secondsLeft={examSecondsLeft} />
                      <span className="text-xs font-semibold text-slate-400 bg-slate-100 px-3 py-1 rounded-full">
                        {questions.length} {tr('questionWord', lang)}
                      </span>
                    </div>
                  </div>

                  {questions.map((q, idx) => {
                    const isAnswered = answers[idx] !== '';
                    const isMissing  = unanswered && !isAnswered;
                    return (
                      <div
                        id={`mq-${idx}`} key={idx}
                        className={`rounded-2xl p-5 space-y-4 border transition ${isMissing ? 'border-red-400 bg-red-50/30' : 'border-slate-200 bg-slate-50'}`}
                      >
                        <div className="flex items-start gap-3">
                          <span className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 font-bold text-sm flex items-center justify-center shrink-0 mt-0.5">
                            {idx + 1}
                          </span>
                          <p dir="auto" className="text-slate-800 font-semibold leading-relaxed pt-1 text-start">{renderRichText(q.question)}</p>
                        </div>

                        {q.image && (
                          <div className="relative group cursor-pointer" onClick={() => setFullscreenImg(q.image)}>
                            <img
                              src={q.image} alt={`${tr('questionImg', lang)} ${idx + 1}`}
                              className="w-full max-h-72 object-contain rounded-xl border border-slate-200 bg-white"
                            />
                            <button className="absolute top-2 left-2 bg-black/40 hover:bg-black/60 text-white rounded-lg p-1.5 opacity-0 group-hover:opacity-100 sm:opacity-100 transition-opacity">
                              <Maximize2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}

                        <div className={q.options?.some(Boolean) ? 'grid grid-cols-1 sm:grid-cols-2 gap-2' : 'grid grid-cols-4 gap-2'}>
                          {ANSWER_LETTERS.map(letter => (
                            <button
                              key={letter} type="button"
                              onClick={() => {
                                const a = [...answers]; a[idx] = letter; setAnswers(a);
                                if (unanswered) setUnanswered(false);
                              }}
                              className={`py-3 px-3 rounded-xl border-2 font-bold text-base transition min-h-[52px] active:scale-95 ${
                                answers[idx] === letter
                                  ? 'bg-indigo-600 border-indigo-600 text-white shadow-md shadow-indigo-200'
                                  : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50'
                              } ${q.options?.some(Boolean) ? 'flex items-center gap-3 text-start' : ''}`}
                            >
                              <span className="w-8 h-8 rounded-lg bg-black/5 flex items-center justify-center shrink-0">{letter}</span>
                              {q.options?.[ANSWER_LETTERS.indexOf(letter)] && <RichText className="text-sm font-medium leading-relaxed" text={q.options[ANSWER_LETTERS.indexOf(letter)]} />}
                            </button>
                          ))}
                        </div>

                        {isMissing && (
                          <p className="text-red-500 text-xs font-semibold">{tr('answerRequired', lang)}</p>
                        )}
                      </div>
                    );
                  })}

                  <button
                    onClick={() => void handleSubmitExam()} disabled={submitting}
                    className="neon-btn w-full py-4 rounded-xl font-bold text-base disabled:opacity-50 mt-2"
                  >
                    {submitting ? tr('submitting', lang) : tr('submitExam', lang)}
                  </button>
                </div>
              )}

              {/* ── STEP: results ── */}
              {modalStep === 'results' && (
                <div className="space-y-5 lesson-step-enter">
                  {/* Score card */}
                  <div className={`rounded-2xl p-6 text-center border-2 ${passed ? 'border-emerald-200 bg-emerald-50/50' : 'border-red-200 bg-red-50/50'}`}>
                    <p className={`text-6xl font-extrabold mb-1 ${passed ? 'text-emerald-600' : 'text-red-500'}`}>
                      <span dir="ltr">{score}<span className="text-3xl font-bold text-slate-400">/{total}</span></span>
                    </p>
                    <p className="text-slate-500 text-sm mb-3">{pct}%</p>
                    <p className={`font-bold text-base ${passed ? 'text-emerald-700' : 'text-red-600'}`}>
                      {passed ? tr('passed', lang) : score < 5 ? tr('failedLow', lang) : tr('failed', lang)}
                    </p>
                    {/* The lesson stays open after a failed attempt too. */}
                    <Link
                      to={`/lessons/${modalLesson.id}`}
                      onClick={event => handleLessonNavigation(event, `/lessons/${modalLesson.id}`)}
                      className="neon-btn inline-block mt-4 px-8 py-3 rounded-xl font-bold text-base"
                    >
                      {tr('enterLesson', lang)}
                    </Link>
                  </div>

                  {/* Per-question results */}
                  {results.map((r, idx) => (
                    <div
                      key={idx}
                      className={`rounded-2xl p-5 space-y-4 border border-slate-200 border-r-4 ${r.isCorrect ? 'border-r-emerald-400' : 'border-r-red-400'}`}
                    >
                      <div className="flex items-start gap-3">
                        <span className={`w-8 h-8 rounded-full font-bold text-sm flex items-center justify-center shrink-0 mt-0.5 ${r.isCorrect ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-600'}`}>
                          {idx + 1}
                        </span>
                        <p dir="auto" className="text-slate-800 font-semibold leading-relaxed pt-1 flex-1 text-start">{renderRichText(r.question)}</p>
                        <div className="shrink-0 mt-0.5">
                          {r.isCorrect
                            ? <CheckCircle className="w-6 h-6 text-emerald-500" />
                            : <XCircle className="w-6 h-6 text-red-500" />}
                        </div>
                      </div>

                      {r.image && (
                        <div className="relative group cursor-pointer" onClick={() => setFullscreenImg(r.image)}>
                          <img
                            src={r.image} alt={`${tr('questionImg', lang)} ${idx + 1}`}
                            className="w-full max-h-80 object-contain rounded-xl border border-slate-200 bg-white"
                          />
                          <button className="absolute top-2 left-2 bg-black/40 hover:bg-black/60 text-white rounded-lg p-1.5 sm:opacity-100 opacity-0 group-hover:opacity-100 transition-opacity">
                            <Maximize2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}

                      <QuizAnswerReview
                        options={r.options}
                        studentAnswer={r.studentAnswer}
                        correctAnswer={r.correctAnswer}
                        studentLabel={tr('yourAnswer', lang)}
                        correctLabel={tr('correctAnswer', lang)}
                        explanation={r.explanation}
                        explanationLabel={tr('explanation', lang)}
                      />
                    </div>
                  ))}

                  <button
                    onClick={closeModal}
                    className="w-full py-3 rounded-xl font-bold text-sm text-slate-500 border border-slate-200 hover:bg-slate-50 transition-colors"
                  >
                    {tr('backToDash', lang)}
                  </button>
                </div>
              )}

              {/* ── STEP: access (no exam) ── */}
              {modalStep === 'access' && (
                <div className="py-8 text-center space-y-5 lesson-step-enter">
                  <div className="w-16 h-16 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center mx-auto">
                    <CheckCircle className="w-8 h-8 text-emerald-500" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">{tr('lessonOpenedTitle', lang)}</h2>
                    <p className="text-slate-500 text-sm mt-1">{modalLesson.title}</p>
                  </div>
                  <Link
                    to={`/lessons/${modalLesson.id}`}
                    onClick={event => handleLessonNavigation(event, `/lessons/${modalLesson.id}`)}
                    className="neon-btn w-full py-4 rounded-xl font-bold text-base block"
                  >
                    {tr('enterLesson', lang)}
                  </Link>
                  <button onClick={closeModal} className="w-full text-slate-400 hover:text-indigo-600 text-sm transition-colors">
                    {tr('backToDash', lang)}
                  </button>
                </div>
              )}

            </div>
          </div>
        </div>
      )}

      {/* Teacher-entered grades are intentionally hidden until the student
          chooses to reveal them, and this notice opens automatically on entry. */}
      {showGradeNotice && manualGrades.length > 0 && (
        <div className="fixed inset-0 z-[60] bg-slate-950/60 flex items-center justify-center p-4" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
          <div className="bg-white w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden">
            <div className="bg-indigo-600 px-6 py-7 text-white text-center">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-white/15 flex items-center justify-center mb-4">
                <Trophy className="w-8 h-8" />
              </div>
              <h2 className="text-xl font-bold">نتيجة امتحانك</h2>
              <p className="text-indigo-100 text-sm mt-1">مستر أحمد صحّح لك الامتحان</p>
            </div>
            <div className="p-6 space-y-3">
              {manualGrades.map((grade: any) => {
                const revealed = revealedGradeIds.includes(grade.id);
                return (
                  <div key={grade.id} className="rounded-2xl border border-slate-200 overflow-hidden">
                    <div className="px-4 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <span className="font-bold text-slate-800">تم تصحيح امتحان «{grade.examName}»</span>
                      {!revealed && (
                        <button
                          onClick={() => setRevealedGradeIds(current => [...current, grade.id])}
                          className="neon-btn px-4 py-2 rounded-xl text-sm font-bold shrink-0"
                        >
                          إظهار النتيجة
                        </button>
                      )}
                    </div>
                    {revealed && (
                      <div className="px-4 pb-5 pt-1 text-center border-t border-slate-100">
                        <p className="text-5xl font-black text-indigo-600 mt-4">
                           <span dir="ltr">{grade.score}<span className="text-2xl text-slate-400">/{grade.maxScore ?? 60}</span></span>
                        </p>
                        <p className="text-slate-500 mt-2 font-semibold">النسبة المئوية: {grade.percentage}%</p>
                      </div>
                    )}
                  </div>
                );
              })}
              <button
                onClick={() => setShowGradeNotice(false)}
                className="w-full py-3 rounded-xl border border-slate-200 text-slate-600 font-bold hover:bg-slate-50 transition-colors mt-2"
              >
                الرجوع للمنصة
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
