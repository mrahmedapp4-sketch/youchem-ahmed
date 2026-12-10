import { useState, useEffect, useRef, type FormEvent } from 'react';
import { RichText, renderRichText } from '../components/RichText';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Lock,
  Key,
  CheckCircle,
  XCircle,
  RefreshCw,
  X,
  Maximize,
  Minimize,
  FileQuestion,
  FileText,
  CheckCircle2,
  BookOpen,
  ChevronDown,
} from 'lucide-react';
import { BunnyVideo } from '../components/BunnyVideo';
import { VideoWatermark } from '../components/VideoWatermark';
import { QuizAnswerReview } from '../components/QuizAnswerReview';
import { startPageTransition } from '../lib/viewTransitions';
import { toast } from '../components/Feedback';
import {
  type ExamTiming, getLocalDeadline, useExamCountdown, ExamTimerBadge,
  answersStorageKey, loadSavedAnswers, saveAnswers, clearSavedAnswers,
} from '../components/ExamTimer';
import { Clock } from 'lucide-react';

const ANSWER_LETTERS = ['A', 'B', 'C', 'D'];

export function LessonView() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [lesson, setLesson] = useState<any>(null);
  const [access, setAccess] = useState<any>(null);
  const [studentInfo, setStudentInfo] = useState<{ id?: string; name?: string; phone?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const quizFetchGeneration = useRef(0);

  const [code, setCode] = useState('');
  const [validatingCode, setValidatingCode] = useState(false);
  const [codeError, setCodeError] = useState('');

  const [quizQuestions, setQuizQuestions] = useState<any[]>([]);
  // 'needs-start' = timed exam whose questions are revealed only after "Start".
  const [quizLoadState, setQuizLoadState] = useState<'idle' | 'loading' | 'ready' | 'missing' | 'error' | 'needs-start'>('idle');
  const [quizTiming, setQuizTiming] = useState<ExamTiming | null>(null);
  const [quizQuestionCount, setQuizQuestionCount] = useState(0);
  const [startingQuiz, setStartingQuiz] = useState(false);
  const [quizLoadError, setQuizLoadError] = useState('');
  const [answers, setAnswers] = useState<string[]>([]);
  const [submittingQuiz, setSubmittingQuiz] = useState(false);
  const [quizResult, setQuizResult] = useState<any>(null);

  // When true, student dismissed the quiz with X — video stays accessible (unless locked)
  const [quizDismissed, setQuizDismissed] = useState(false);
  const [isExamModalOpen, setIsExamModalOpen] = useState(false);

  const handleOpenQuiz = () => {
    setIsExamModalOpen(true);
    // Exempt students never trigger the automatic quiz fetch, so load it here
    // instead of leaving the modal stuck on "loading".
    if (!quizResult && (quizLoadState === 'idle' || quizLoadState === 'error')) void fetchQuiz();
  };

  /* ── Keyboard navigation for Quiz ── */
  const [focusedQIdx, setFocusedQIdx] = useState(0);

  /* ── Fullscreen Support (persists watermark across fullscreen) ── */
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const toggleFullscreen = async () => {
    try {
      const elem = videoContainerRef.current;
      if (!elem) return;

      if (!document.fullscreenElement && !(document as any).webkitFullscreenElement) {
        if (elem.requestFullscreen) {
          await elem.requestFullscreen();
        } else if ((elem as any).webkitRequestFullscreen) {
          await (elem as any).webkitRequestFullscreen();
        } else if ((elem as any).mozRequestFullScreen) {
          await (elem as any).mozRequestFullScreen();
        } else if ((elem as any).msRequestFullscreen) {
          await (elem as any).msRequestFullscreen();
        }
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if ((document as any).webkitExitFullscreen) {
          await (document as any).webkitExitFullscreen();
        } else if ((document as any).mozCancelFullScreen) {
          await (document as any).mozCancelFullScreen();
        } else if ((document as any).msExitFullscreen) {
          await (document as any).msExitFullscreen();
        }
      }
    } catch (err) {
      console.error('Fullscreen toggle failed:', err);
    }
  };

  useEffect(() => {
    const handleFsChange = () => {
      const fsElem = document.fullscreenElement || (document as any).webkitFullscreenElement;
      setIsFullscreen(Boolean(fsElem));
    };

    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    document.addEventListener('mozfullscreenchange', handleFsChange);
    document.addEventListener('MSFullscreenChange', handleFsChange);

    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
      document.removeEventListener('mozfullscreenchange', handleFsChange);
      document.removeEventListener('MSFullscreenChange', handleFsChange);
    };
  }, []);

  // Listen for 'F' key to toggle fullscreen
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // Leave browser shortcuts such as Ctrl+F (find) alone.
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  // Listen for Bunny player postMessage fullscreen triggers
  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      try {
        const data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (data && (data.event === 'fullscreen' || data.event === 'requestFullscreen' || data.method === 'fullscreen')) {
          toggleFullscreen();
        }
      } catch {
        // Not a JSON message, ignore
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  // ── Viewing-time heartbeat ────────────────────────────────────────────────
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const accessRef = useRef<any>(null);
  accessRef.current = access;

  useEffect(() => {
    if (!id) return;
    heartbeatRef.current = setInterval(() => {
      const currentAccess = accessRef.current;
      if (!currentAccess) return;
      // Don't count minutes while the tab is in the background.
      if (document.visibilityState !== 'visible') return;
      fetch('/api/student/lesson-heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lessonId: id }),
      }).catch(() => {/* ignore network errors */});
    }, 60_000);
    return () => {
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    };
  }, [id]);

  // ── Keyboard Shortcuts Security Blocking ───────────────────────────────────
  useEffect(() => {
    const handleSecurityKeyDown = (e: KeyboardEvent) => {
      // Block F12
      if (e.key === 'F12') {
        e.preventDefault();
        return false;
      }
      // Block Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+Shift+C (Inspect/Console)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && ['i', 'j', 'c', 'I', 'J', 'C'].includes(e.key)) {
        e.preventDefault();
        return false;
      }
      // Block Ctrl+U (View Source)
      if ((e.ctrlKey || e.metaKey) && (e.key === 'u' || e.key === 'U')) {
        e.preventDefault();
        return false;
      }
      // Block Ctrl+S (Save Page)
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        return false;
      }
    };

    window.addEventListener('keydown', handleSecurityKeyDown);
    return () => {
      window.removeEventListener('keydown', handleSecurityKeyDown);
    };
  }, []);

  useEffect(() => {
    fetchLessonData();
  }, [id]);

  useEffect(() => {
    // Also load when a timed attempt is in progress (e.g. a retake after a refresh).
    if (lesson && access && ((!access.quizPassed && !access.quizExempt) || access.quizStartedAt)) void fetchQuiz();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lesson?.id, access?.quizPassed, access?.quizExempt]);

  // The last saved result, kept aside while a new timed attempt might be running.
  const savedResultRef = useRef<any>(null);

  const fetchQuiz = async () => {
    const requestGeneration = ++quizFetchGeneration.current;
    setQuizLoadState('loading');
    setQuizLoadError('');
    try {
      const res = await fetch(`/api/student/quiz/${lesson.id}`);
      const data = await res.json();
      if (requestGeneration !== quizFetchGeneration.current) return;
      if (!res.ok) throw new Error(data.error || 'تعذر تحميل الامتحان');
      applyQuizPayload(data);
    } catch (err: any) {
      if (requestGeneration !== quizFetchGeneration.current) return;
      console.error('Failed to load lesson quiz:', err);
      setQuizLoadError(err.message || 'تعذر تحميل الامتحان. حاول مرة أخرى.');
      setQuizLoadState('error');
    }
  };

  // Shared by the initial fetch and the "start timed exam" call.
  const applyQuizPayload = (data: any) => {
    const qs = Array.isArray(data.questions) ? data.questions : [];
    const timing: ExamTiming | null = data.timed
      ? { examDurationMinutes: data.examDurationMinutes, startedAt: data.startedAt, serverNow: data.serverNow }
      : null;
    setQuizTiming(timing);
    setQuizQuestionCount(data.questionCount || qs.length);
    setQuizQuestions(qs);
    setAnswers(loadSavedAnswers(answersStorageKey(id || '', timing?.startedAt), qs.length));
    setFocusedQIdx(0);
    // On page load: no attempt running after all → show the last result again.
    if (savedResultRef.current && !(data.timed && data.startedAt)) setQuizResult(savedResultRef.current);
    savedResultRef.current = null;
    if (data.timed && qs.length === 0) setQuizLoadState('needs-start');
    else setQuizLoadState(qs.length ? 'ready' : 'missing');
  };

  const startTimedQuiz = async () => {
    if (!lesson) return;
    setStartingQuiz(true);
    try {
      const res = await fetch(`/api/student/quiz/${lesson.id}/start`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'تعذر بدء الامتحان');
      applyQuizPayload(data);
    } catch (err: any) {
      toast.error(err.message || 'تعذر بدء الامتحان');
    }
    setStartingQuiz(false);
  };

  const fetchLessonData = async () => {
    quizFetchGeneration.current++;
    setLoading(true);
    setLesson(null);
    setAccess(null);
    setQuizResult(null);
    savedResultRef.current = null;
    setQuizQuestions([]);
    setQuizLoadState('idle');
    setQuizDismissed(false);
    try {
      const res = await fetch('/api/student/lessons');
      if (res.ok) {
        const data = await res.json();
        if (data.student) {
          setStudentInfo(data.student);
        }
        const foundLesson = data.lessons?.find((l: any) => l.id === id);
        if (!foundLesson) { navigate('/student-dashboard'); return; }
        setLesson(foundLesson);
        const foundAccess = data.accesses?.find((a: any) => a.lessonId === id);
        setAccess(foundAccess);
        if (foundAccess?.quizScore !== undefined) {
          const lastResult = { score: foundAccess.quizScore, total: foundAccess.quizTotal, passed: foundAccess.quizPassed, results: foundAccess.quizResults || [] };
          // A timed retake may be running: hold the old result until the quiz
          // fetch confirms whether the attempt is still live.
          if (foundAccess.quizStartedAt) savedResultRef.current = lastResult;
          else setQuizResult(lastResult);
        }
      } else {
        navigate('/student-dashboard');
      }
    } catch (err) {
      console.error('Failed to load lesson:', err);
      navigate('/student-dashboard');
    } finally {
      setLoading(false);
    }
  };

  const handleValidateCode = async (e: FormEvent) => {
    e.preventDefault();
    setValidatingCode(true);
    setCodeError('');
    try {
      const res = await fetch('/api/student/validate-code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lessonId: lesson.id, code: code.trim().toUpperCase() }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) { fetchLessonData(); }
      else { setCodeError(data.error || 'الكود غلط'); }
    } catch { setCodeError('في مشكلة'); }
    setValidatingCode(false);
  };

  const answersKey = answersStorageKey(id || '', quizTiming?.startedAt);

  // Keep a timed attempt's answers on this device while it runs.
  useEffect(() => {
    if (answersKey && quizLoadState === 'ready' && !quizResult) saveAnswers(answersKey, answers);
  }, [answersKey, answers, quizLoadState, quizResult]);

  const submittingRef = useRef(false);
  const handleSubmitQuiz = async (auto = false) => {
    if (submittingRef.current) return;
    const firstMissing = answers.indexOf('');
    if (!auto && firstMissing !== -1) {
      setFocusedQIdx(firstMissing);
      document.getElementById(`lq-${firstMissing}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast.error(`لسه ما جاوبتش على السؤال رقم ${firstMissing + 1}`);
      return;
    }
    if (auto) toast.info('الوقت خلص — الامتحان اتسلّم بالإجابات اللي جاوبتها');
    submittingRef.current = true;
    setSubmittingQuiz(true);
    try {
      const res = await fetch('/api/student/submit-quiz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lessonId: lesson.id, answers }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        clearSavedAnswers(answersKey);
        setQuizTiming(null);
        setQuizResult(data);
        setAccess((current: any) => current ? {
          ...current,
          quizPassed: data.passed || current.quizPassed,
          quizScore: data.score,
          quizTotal: data.total,
          quizResults: data.results,
          quizSubmittedAt: data.submittedAt || new Date().toISOString(),
          quizAttempts: (current.quizAttempts || 0) + 1,
        } : current);
      } else {
        toast.error(data.error || 'تعذر تصحيح الامتحان');
        if (data.timeExpired) {
          clearSavedAnswers(answersKey);
          void fetchQuiz();
        }
      }
    } catch { toast.error('في مشكلة في الاتصال، حاول تاني'); }
    submittingRef.current = false;
    setSubmittingQuiz(false);
  };

  const examDeadline = quizLoadState === 'ready' && !quizResult ? getLocalDeadline(quizTiming) : null;
  const secondsLeft = useExamCountdown(examDeadline, () => { void handleSubmitQuiz(true); });

  const handleRetakeQuiz = () => {
    savedResultRef.current = null;
    setQuizResult(null);
    setAnswers([]);
    setQuizDismissed(false);
    setIsExamModalOpen(true);
    fetchQuiz();
  };

  const handleDismissQuiz = () => {
    setQuizDismissed(true);
  };

  /* ── Quiz keyboard navigation ── */
  useEffect(() => {
    if (!isExamModalOpen || quizQuestions.length === 0 || quizResult) return;
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const LETTERS = ['A', 'B', 'C', 'D'];
        setAnswers(prev => {
          const cur = LETTERS.indexOf(prev[focusedQIdx] ?? '');
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          const next = cur === -1 ? 0 : Math.max(0, Math.min(LETTERS.length - 1, cur + dir));
          const a = [...prev]; a[focusedQIdx] = LETTERS[next]; return a;
        });
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedQIdx(prev => Math.max(0, Math.min(quizQuestions.length - 1, prev + (e.key === 'ArrowDown' ? 1 : -1))));
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isExamModalOpen, quizResult, quizQuestions.length, focusedQIdx]);

  if (loading || !lesson) return (
      <div className="min-h-screen flex items-center justify-center"><span className="w-8 h-8 rounded-full border-[3px] border-indigo-500/25 border-t-indigo-500 animate-spin" role="status" aria-label="بيتحمل" /></div>
  );

  // ── Derived state ──
  const isLessonLocked = false;
  const isVideoUnlocked = access && !isLessonLocked;
  const needsCode = !access;

  const showQuizSection = access && !access.quizExempt &&
    (quizResult || !access.quizPassed) &&
    (isLessonLocked || !quizDismissed);

  const extractYoutubeId = (url: string) => {
    const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([^&]{11})/);
    return m ? m[1] : url;
  };

  return (
    <div className="min-h-screen overflow-x-clip" dir="rtl">

      {/* ── Navbar ── */}
      <header className="neon-panel border-b border-slate-200/80 dark:border-white/10 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center gap-3">
          <button
            onClick={() => startPageTransition(() => navigate('/student-dashboard'))}
            className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 bg-white/50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 transition border border-slate-200/80 dark:border-white/10 shrink-0"
            title="رجوع للرئيسية"
          >
            <ArrowRight className="w-5 h-5" />
          </button>
          <div>
            <h1 className="font-bold text-slate-900 dark:text-white line-clamp-1 text-sm leading-tight">{lesson.title}</h1>
            <p className="text-xs text-slate-400 uppercase tracking-wider">{lesson.platform}</p>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-6 space-y-6 motion-blocks">

        {/* ── Video Player & Exam Companion Card ── */}
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-5 sm:gap-6 items-start motion-stagger">

          {/* Right Side: Exam Card (In RTL: Start side = Right) */}
          <div className="order-2 lg:order-1 space-y-4">
            <div className="neon-card p-5 sm:p-6 rounded-2xl sm:rounded-3xl border border-slate-200/80 dark:border-white/10 shadow-xl space-y-4">
              {/* Card Header */}
              <div className="flex items-center gap-3 border-b border-slate-100 dark:border-white/10 pb-3.5">
                <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0 border border-indigo-100 dark:border-indigo-900/50 shadow-sm">
                  <FileQuestion className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-bold text-slate-900 dark:text-white text-sm sm:text-base">
                      امتحان الدرس
                    </h3>
                    {quizQuestions.length > 0 && !quizResult && (
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 px-2.5 py-0.5 rounded-full border border-indigo-100 dark:border-indigo-900/40">
                        {quizQuestions.length} أسئلة
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Card Body by State */}
              {!access ? (
                <div className="space-y-3 py-1">
                  <div className="flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400">
                    <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>فعّل كود الحصة لفتح مشاهدة الفيديو والامتحان</span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200/60 dark:border-white/5 text-xs text-slate-600 dark:text-slate-400">
                    الامتحان متاح تلقائياً بمجرد إدخال الكود.
                  </div>
                </div>
              ) : quizLoadState === 'loading' ? (
                <div className="py-6 text-center space-y-2">
                  <RefreshCw className="w-5 h-5 text-indigo-500 animate-spin mx-auto" />
                  <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">جاري تجهيز الامتحان...</p>
                </div>
              ) : quizLoadState === 'missing' ? (
                <div className="space-y-2.5 py-2 text-center">
                  <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-white/5 text-slate-400 flex items-center justify-center mx-auto">
                    <BookOpen className="w-5 h-5" />
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 font-medium leading-relaxed">
                    لا يوجد امتحان مضاف لهذه الحصة حالياً.
                  </p>
                  <p className="text-[11px] text-slate-400">
                    تابع مشاهدة الشرح واستمتع بالدرس.
                  </p>
                </div>
              ) : quizResult ? (
                <div className="space-y-3.5">
                  <div className={`p-4 rounded-2xl border text-center ${
                    quizResult.passed
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800'
                      : 'bg-red-50/70 dark:bg-red-950/20 border-red-200 dark:border-red-800'
                  }`}>
                    <div className="flex items-center justify-center gap-1.5 mb-1">
                      {quizResult.passed ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                          تم الاجتياز بنجاح
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-red-600 dark:text-red-400">
                          <XCircle className="w-4 h-4 text-red-500" />
                          لم تجتز الامتحان
                        </span>
                      )}
                    </div>
                    <p className={`text-3xl font-extrabold ${quizResult.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
                      <span dir="ltr">{quizResult.score} / {quizResult.total}</span>
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      ({quizResult.total > 0 ? Math.round((quizResult.score / quizResult.total) * 100) : 0}%)
                    </p>
                  </div>

                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={handleOpenQuiz}
                      className="neon-btn w-full py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-md active:scale-95 transition"
                    >
                      <ChevronDown className="w-4 h-4" />
                      <span>مراجعة الإجابات والتصحيح</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRetakeQuiz}
                      className="w-full py-2 px-4 rounded-xl text-xs font-bold bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 text-slate-700 dark:text-slate-300 transition-colors flex items-center justify-center gap-2"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>إعادة الامتحان</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" />
                      <span>اختبر فهمك لمحتوى الحصة</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" />
                      <span>تصحيح فوري ومراجعة لكل سؤال</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" />
                      <span>
                        {quizTiming?.examDurationMinutes
                          ? `مدة الامتحان ${quizTiming.examDurationMinutes} دقيقة`
                          : 'يمكنك حل الامتحان في أي وقت'}
                      </span>
                    </div>
                  </div>

                  {secondsLeft !== null && (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2">
                      <span className="text-xs font-bold text-amber-700">امتحانك شغال</span>
                      <ExamTimerBadge secondsLeft={secondsLeft} />
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={handleOpenQuiz}
                    className="neon-btn w-full py-3 px-4 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-md active:scale-95 transition"
                  >
                    <FileText className="w-4 h-4" />
                    <span>{secondsLeft !== null ? 'كمّل الامتحان' : 'افتح الامتحان الآن'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Left Side: Video Player (In RTL: End side = Left) */}
          <div className="order-1 lg:order-2">
            <div
              ref={videoContainerRef}
              className="lesson-video-wrapper rounded-2xl sm:rounded-3xl overflow-hidden shadow-2xl relative select-none bg-black border border-slate-800 transition"
              onContextMenu={(e) => e.preventDefault()}
            >
              <div className="aspect-video bg-black relative overflow-hidden flex items-center justify-center">

            {/* Dynamic Floating Watermark - Persists in Fullscreen */}
            {isVideoUnlocked && (
              <VideoWatermark
                studentName={studentInfo?.name}
                studentPhone={studentInfo?.phone}
                studentId={studentInfo?.id}
              />
            )}

            {/* Video Iframe Stream */}
            {isVideoUnlocked ? (
              lesson.platform === 'youtube' ? (
                <iframe
                  src={`https://www.youtube.com/embed/${extractYoutubeId(lesson.videoUrl)}?rel=0`}
                  className="absolute inset-0 w-full h-full border-0"
                  title={lesson.title}
                />
              ) : lesson.platform === 'bunny' ? (
                <BunnyVideo
                  videoUrl={lesson.videoUrl}
                  title={lesson.title}
                  skipFromSeconds={lesson.skipFromSeconds}
                  skipToSeconds={lesson.skipToSeconds}
                  className="absolute inset-0 w-full h-full border-0"
                />
              ) : (
                <iframe
                  src={`https://player.vimeo.com/video/${lesson.videoUrl}?dnt=1`}
                  className="absolute inset-0 w-full h-full border-0"
                  title={lesson.title}
                />
              )
            ) : quizLoadState === 'loading' && access ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 bg-gradient-to-b from-slate-900 to-slate-950 text-white">
                <div className="w-16 h-16 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center mb-4">
                  <CheckCircle className="w-8 h-8 text-emerald-400" />
                </div>
                <h3 className="text-lg font-bold text-white mb-1">الدرس اتفتح</h3>
                <p className="text-slate-400 max-w-sm text-sm">بيتجهز...</p>
              </div>
            ) : isLessonLocked ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 bg-gradient-to-b from-slate-900 to-slate-950 text-white">
                <div className="w-16 h-16 rounded-full bg-red-500/20 border border-red-500/40 flex items-center justify-center mb-4">
                  <Lock className="w-8 h-8 text-red-400" />
                </div>
                <h3 className="text-lg font-bold text-white mb-1">الحصة مقفولة</h3>
                <p className="text-slate-400 max-w-sm text-sm">
                  جبت {access.quizScore}/{access.quizTotal} في الامتحان. اعمل إعادة الامتحان من تحت أو كلم مستر أحمد علشان يفتحهالك.
                </p>
              </div>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 bg-gradient-to-b from-slate-900 to-slate-950 text-white">
                <div className="w-16 h-16 rounded-full bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center mb-4">
                  <Lock className="w-8 h-8 text-indigo-400" />
                </div>
                <h3 className="text-lg font-bold text-white mb-1">المحتوى مقفول</h3>
                <p className="text-slate-400 max-w-sm text-sm">حط الكود اللي معاك علشان تشوف الدرس.</p>
              </div>
            )}

            {/* Custom Fullscreen Control Button - Top Right */}
            {isVideoUnlocked && (
              <button
                type="button"
                onClick={toggleFullscreen}
                className="absolute top-3 right-3 z-40 px-3 py-1.5 rounded-xl bg-slate-950/80 hover:bg-black text-white text-xs font-semibold flex items-center gap-1.5 transition shadow-xl border border-white/20 active:scale-95"
                title={isFullscreen ? 'الخروج من الشاشة الكاملة (F)' : 'ملء الشاشة (F)'}
              >
                {isFullscreen ? (
                  <>
                    <Minimize className="w-4 h-4 text-indigo-400" />
                    <span>شاشة عادية</span>
                  </>
                ) : (
                  <>
                    <Maximize className="w-4 h-4 text-indigo-400" />
                    <span>شاشة كاملة</span>
                  </>
                )}
              </button>
            )}

              </div>
            </div>
          </div>
        </div>

        {/* ── Code entry ── */}
        {needsCode && (
          <div className="neon-card p-8 rounded-2xl max-w-md mx-auto text-center">
            <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/60 flex items-center justify-center mx-auto mb-5">
              <Key className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            </div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-1">كود الوصول</h2>
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-6">حط الكود اللي أخدته من مستر أحمد علشان تفتح الدرس.</p>
            <form onSubmit={handleValidateCode} className="space-y-3">
              <input
                type="text" required placeholder="YCH-XXXXXX"
                value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
                className="neon-input w-full px-4 py-3 rounded-xl text-center font-mono text-xl uppercase tracking-widest"
                dir="ltr"
              />
              {codeError && <p className="text-red-500 text-sm font-semibold">{codeError}</p>}
              <button type="submit" disabled={validatingCode} className="neon-btn w-full px-4 py-3 rounded-xl font-bold disabled:opacity-50">
                {validatingCode ? 'بيتحقق...' : 'فعّل الكود'}
              </button>
            </form>
          </div>
        )}

        {/* ── Exam Modal (Distraction-Free Dialog) ── */}
        {isExamModalOpen && (
          <div
            className="fixed inset-0 z-50 glass-overlay glass-overlay-strong flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
            onClick={() => setIsExamModalOpen(false)}
          >
            <div
              className="neon-card w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-3xl p-5 sm:p-8 space-y-6 shadow-2xl relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 my-auto"
              onClick={(e) => e.stopPropagation()}
              dir="rtl"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-white/10 pb-4 sticky top-0 bg-white dark:bg-slate-900 -mt-2 pt-2 z-10">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0 border border-indigo-100 dark:border-indigo-900/50 shadow-sm">
                    <FileQuestion className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                      امتحان: {lesson.title}
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {quizResult
                        ? 'مراجعة النتيجة وتصحيح الإجابات'
                        : quizLoadState === 'ready'
                          ? `جاوبت ${answers.filter(Boolean).length} من ${quizQuestions.length} — اضغط تسليم لما تخلص`
                          : 'امتحان الحصة'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <ExamTimerBadge secondsLeft={secondsLeft} />
                  <button
                    type="button"
                    onClick={() => setIsExamModalOpen(false)}
                    className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-xl transition-colors shrink-0"
                    title={secondsLeft !== null ? 'إغلاق (الوقت هيفضل شغال)' : 'إغلاق الامتحان'}
                    aria-label="إغلاق الامتحان"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Modal Body */}
              {quizResult ? (
                <div className="space-y-6">
                  <div className={`p-6 rounded-2xl border text-center ${
                    quizResult.passed
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800'
                      : 'bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-800'
                  }`}>
                    <p className="text-slate-600 dark:text-slate-400 text-sm mb-1">درجتك في الامتحان</p>
                    <p className={`text-5xl font-extrabold ${quizResult.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
                      <span dir="ltr">{quizResult.score} / {quizResult.total}</span>
                    </p>
                    <p className="text-slate-500 dark:text-slate-400 mt-1">({quizResult.total > 0 ? Math.round((quizResult.score / quizResult.total) * 100) : 0}%)</p>
                    <p className={`mt-3 font-bold ${quizResult.passed ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-600 dark:text-red-400'}`}>
                      {quizResult.passed ? 'مبروك! عدّيت الامتحان بنجاح.' : 'لم تجتز الامتحان — الحصة تظل مفتوحة، وتقدر تعيد الامتحان.'}
                    </p>

                    <div className="mt-6 flex flex-wrap justify-center gap-3">
                      <button
                        onClick={handleRetakeQuiz}
                        className="neon-btn px-6 py-2.5 rounded-xl font-bold flex items-center gap-2"
                      >
                        <RefreshCw className="w-4 h-4" />
                        إعادة الامتحان
                      </button>
                      <button
                        onClick={() => setIsExamModalOpen(false)}
                        className="px-6 py-2.5 rounded-xl font-bold bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 text-slate-700 dark:text-slate-300 transition-colors"
                      >
                        إغلاق ومتابعة الحصة
                      </button>
                    </div>
                  </div>

                  <div className="space-y-4 pt-2">
                    <h3 className="font-bold text-slate-900 dark:text-white text-base">مراجعة الإجابات والتصحيح</h3>
                    {quizResult.results?.map((r: any, idx: number) => (
                      <div key={idx} className={`p-4 rounded-xl border-2 space-y-3 ${r.isCorrect ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800' : 'bg-red-50/50 dark:bg-red-950/20 border-red-200 dark:border-red-800'}`}>
                        <div className="flex items-start gap-2">
                          {r.isCorrect ? <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" /> : <XCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />}
                          <p dir="auto" className="text-slate-800 dark:text-slate-200 font-semibold text-sm text-start">{renderRichText(r.question)}</p>
                        </div>
                        {r.image && (
                          <div className="w-full max-w-md mx-auto aspect-video bg-white dark:bg-slate-900 rounded-lg overflow-hidden border border-slate-200 dark:border-white/10">
                            <img src={r.image} alt={`صورة السؤال ${idx + 1}`} className="w-full h-full object-contain" />
                          </div>
                        )}
                        <QuizAnswerReview
                          options={r.options}
                          studentAnswer={r.studentAnswer}
                          correctAnswer={r.correctAnswer}
                          studentLabel="إجابة الطالب"
                          correctLabel="الإجابة الصحيحة"
                          explanation={r.explanation}
                          explanationLabel="الشرح:"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ) : quizLoadState === 'loading' || quizLoadState === 'idle' ? (
                <div className="text-center p-8 text-slate-400">بيتحمل الامتحان...</div>
              ) : quizLoadState === 'error' ? (
                <div className="text-center p-8 space-y-4">
                  <p className="text-red-600 text-sm font-semibold">{quizLoadError}</p>
                  <button onClick={() => void fetchQuiz()} className="neon-btn px-5 py-2.5 rounded-xl font-bold">
                    حاول تحميل الامتحان تاني
                  </button>
                </div>
              ) : quizLoadState === 'needs-start' ? (
                <div className="text-center py-8 px-4 space-y-5">
                  <div className="w-16 h-16 mx-auto rounded-2xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-center">
                    <Clock className="w-8 h-8 text-indigo-600" />
                  </div>
                  <div className="space-y-2">
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                      الامتحان ده متوقّت: {quizTiming?.examDurationMinutes} دقيقة
                    </h3>
                    <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed max-w-md mx-auto">
                      فيه {quizQuestionCount} سؤال. أول ما تضغط "ابدأ" العداد هيشتغل ومش هيقف حتى لو قفلت الصفحة،
                      ولما الوقت يخلص الامتحان هيتسلّم لوحده بالإجابات اللي جاوبتها.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void startTimedQuiz()}
                    disabled={startingQuiz}
                    className="neon-btn px-8 py-3 rounded-xl font-bold disabled:opacity-50"
                  >
                    {startingQuiz ? 'بيجهز...' : 'ابدأ الامتحان'}
                  </button>
                </div>
              ) : quizLoadState === 'missing' ? (
                <div className="text-center p-8 text-slate-400">مفيش امتحان للدرس ده لسه.</div>
              ) : (
                <>
                  <div className="space-y-6">
                    {quizQuestions.map((q, idx) => (
                      <div
                        key={idx}
                        id={`lq-${idx}`}
                        onClick={() => setFocusedQIdx(idx)}
                        className={`p-5 bg-slate-50 dark:bg-white/5 rounded-xl border-2 space-y-4 cursor-default transition ${focusedQIdx === idx ? 'border-indigo-400' : 'border-slate-200 dark:border-white/10'}`}
                      >
                        <div className="flex items-start gap-3">
                          <span className="w-7 h-7 rounded-full bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-bold text-sm flex items-center justify-center shrink-0 mt-0.5">{idx + 1}</span>
                          <p dir="auto" className="text-slate-800 dark:text-slate-200 font-semibold text-start">{renderRichText(q.question)}</p>
                        </div>
                        {q.image && (
                          <div className="w-full max-w-xl mx-auto aspect-video bg-white dark:bg-slate-900 rounded-xl overflow-hidden border border-slate-200 dark:border-white/10">
                            <img src={q.image} alt={`صورة السؤال ${idx + 1}`} className="w-full h-full object-contain" />
                          </div>
                        )}
                        <div className={q.options?.some(Boolean) ? 'grid grid-cols-1 sm:grid-cols-2 gap-2' : 'grid grid-cols-4 gap-2'}>
                          {ANSWER_LETTERS.map((letter) => (
                            <button
                              key={letter}
                              type="button"
                              onClick={() => { const a = [...answers]; a[idx] = letter; setAnswers(a); }}
                              aria-pressed={answers[idx] === letter}
                              className={`py-3 px-3 rounded-xl border-2 font-bold text-base transition min-h-[52px] active:scale-95 ${
                                answers[idx] === letter
                                  ? 'bg-indigo-600 border-indigo-600 text-white shadow-md'
                                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300 hover:border-indigo-300 active:bg-indigo-50'
                              } ${q.options?.some(Boolean) ? 'flex items-center gap-3 text-start' : ''}`}
                            >
                              <span className="w-8 h-8 rounded-lg bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">{letter}</span>
                              {q.options?.[ANSWER_LETTERS.indexOf(letter)] && <RichText className="text-sm font-medium leading-relaxed" text={q.options[ANSWER_LETTERS.indexOf(letter)]} />}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-6 pt-6 border-t border-slate-200 dark:border-white/10 space-y-3">
                    {/* Progress */}
                    <div className="flex items-center gap-3 text-xs font-semibold text-slate-500 dark:text-slate-400">
                      <div className="flex-1 h-2 rounded-full bg-slate-200 dark:bg-white/10 overflow-hidden" aria-hidden="true">
                        <div
                          className="h-full bg-indigo-500 transition-[width]"
                          style={{ width: `${quizQuestions.length ? (answers.filter(Boolean).length / quizQuestions.length) * 100 : 0}%` }}
                        />
                      </div>
                      <span dir="ltr">{answers.filter(Boolean).length} / {quizQuestions.length}</span>
                    </div>
                    <button
                      onClick={() => void handleSubmitQuiz()}
                      disabled={submittingQuiz}
                      className="neon-btn w-full py-4 rounded-xl font-bold text-base disabled:opacity-50"
                    >
                      {submittingQuiz ? 'بيتبعت...' : 'سلّم الامتحان'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

      </main>
    </div>
  );
}
