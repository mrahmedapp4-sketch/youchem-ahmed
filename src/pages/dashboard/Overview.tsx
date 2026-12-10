import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Users, BookOpen, Key, ClipboardCheck, FileText, Trophy, UserPlus, UserX, RefreshCw,
  Upload, Sparkles, ClipboardList, Mail, TrendingUp, Activity,
} from 'lucide-react';

interface OverviewData {
  students: { total: number; grade2: number; grade3: number; blocked: number; newThisWeek: number; withoutLessons: number };
  lessons: { total: number; hidden: number; withQuiz: number };
  codes: { total: number; used: number; unused: number; usedThisWeek: number };
  week: { quizAttempts: number; avgQuizPercent: number | null; homeworkSubmissions: number };
  activity: Array<{ type: 'quiz' | 'homework'; studentName: string; title: string; score: number; total: number; passed: boolean; at: string }>;
  topStudents: Array<{ id: string; name: string; picture: string | null; gradeLevel: string; totalScore: number; totalPossible: number }>;
}

const GRADE_LABEL: Record<string, string> = { '2nd_sec': 'تاني ثانوي', '3rd_sec': 'تالت ثانوي' };

function timeAgo(iso: string): string {
  const diff = Math.max(0, Date.now() - Date.parse(iso));
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'دلوقتي';
  if (min < 60) return `من ${min} دقيقة`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `من ${hours} ساعة`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `من ${days} يوم`;
  return new Date(iso).toLocaleDateString('ar-EG');
}

function StatCard({ icon: Icon, label, value, hint, tone }: {
  icon: typeof Users; label: string; value: string | number; hint?: string; tone: string;
}) {
  return (
    <div className="neon-card rounded-2xl p-5 flex items-start gap-4">
      <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${tone}`}>
        <Icon className="w-5 h-5" />
      </div>
      <div className="min-w-0">
        <p className="text-sm text-slate-500">{label}</p>
        <p className="text-2xl font-black text-slate-900 mt-0.5 tabular-nums">{value}</p>
        {hint && <p className="text-xs text-slate-400 mt-1">{hint}</p>}
      </div>
    </div>
  );
}

const QUICK_ACTIONS = [
  { to: '/youchem/upload', label: 'ضيف حصة', icon: Upload },
  { to: '/youchem/codes', label: 'ولّد أكواد', icon: Key },
  { to: '/youchem/promo-code', label: 'Promo Code', icon: Sparkles },
  { to: '/youchem/quizzes', label: 'اعمل امتحان', icon: ClipboardCheck },
  { to: '/youchem/homework', label: 'ارفع واجب', icon: ClipboardList },
  { to: '/youchem/emails', label: 'راسل الطلاب', icon: Mail },
];

export function Overview() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = async () => {
    setRefreshing(true);
    setError('');
    try {
      const res = await fetch('/api/youchem/overview');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'تعذر تحميل البيانات');
      setData(json);
    } catch (err: any) {
      setError(err.message || 'تعذر تحميل البيانات');
    }
    setRefreshing(false);
  };

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">أهلاً مستر أحمد 👋</h1>
          <p className="text-slate-500 text-sm mt-0.5">ملخص اللي بيحصل على المنصة</p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={refreshing}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-semibold text-slate-600 border border-slate-200 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          تحديث
        </button>
      </div>

      {error && !data && (
        <div className="neon-card rounded-2xl p-6 text-center space-y-3">
          <p className="text-red-600 font-semibold text-sm">{error}</p>
          <button type="button" onClick={() => void load()} className="neon-btn px-5 py-2 rounded-xl font-bold text-sm">حاول تاني</button>
        </div>
      )}

      {!data && !error && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4" aria-busy="true">
          {Array.from({ length: 8 }).map((_, i) => <div key={i} className="skeleton h-28 rounded-2xl" />)}
        </div>
      )}

      {data && (
        <>
          {/* Stats */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 motion-stagger">
            <StatCard icon={Users} label="الطلاب" value={data.students.total}
              hint={`تاني: ${data.students.grade2} · تالت: ${data.students.grade3}`} tone="bg-indigo-100 text-indigo-600" />
            <StatCard icon={UserPlus} label="طلاب جدد الأسبوع ده" value={data.students.newThisWeek}
              hint={data.students.blocked ? `${data.students.blocked} محظور` : 'مفيش محظورين'} tone="bg-indigo-100 text-indigo-600" />
            <StatCard icon={BookOpen} label="الحصص" value={data.lessons.total}
              hint={`${data.lessons.withQuiz} عليها امتحان${data.lessons.hidden ? ` · ${data.lessons.hidden} مخفية` : ''}`} tone="bg-indigo-100 text-indigo-600" />
            <StatCard icon={Key} label="أكواد متاحة" value={data.codes.unused}
              hint={`اتستخدم ${data.codes.used} من ${data.codes.total}`} tone="bg-indigo-100 text-indigo-600" />
            <StatCard icon={ClipboardCheck} label="امتحانات اتحلّت الأسبوع ده" value={data.week.quizAttempts} tone="bg-indigo-100 text-indigo-600" />
            <StatCard icon={TrendingUp} label="متوسط الدرجات الأسبوع ده"
              value={data.week.avgQuizPercent === null ? '—' : `${data.week.avgQuizPercent}%`} tone="bg-indigo-100 text-indigo-600" />
            <StatCard icon={FileText} label="واجبات اتسلّمت الأسبوع ده" value={data.week.homeworkSubmissions} tone="bg-indigo-100 text-indigo-600" />
            <StatCard icon={UserX} label="طلاب لسه ما فتحوش حصص" value={data.students.withoutLessons}
              hint="ممكن تتابع معاهم" tone="bg-amber-100 text-amber-600" />
          </div>

          {/* Quick actions */}
          <div className="neon-card rounded-2xl p-5">
            <h2 className="font-bold text-slate-900 text-sm mb-3">اختصارات</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {QUICK_ACTIONS.map(({ to, label, icon: Icon }) => (
                <Link
                  key={to}
                  to={to}
                  className="press flex flex-col items-center gap-2 p-3 rounded-xl border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50 text-center"
                >
                  <Icon className="w-5 h-5 text-indigo-600" />
                  <span className="text-xs font-bold text-slate-700">{label}</span>
                </Link>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 motion-stagger">
            {/* Recent activity */}
            <section className="neon-card rounded-2xl overflow-hidden lg:col-span-2">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
                <Activity className="w-4 h-4 text-indigo-600" />
                <h2 className="font-bold text-slate-900 text-sm">آخر النشاط</h2>
              </div>
              {data.activity.length === 0 ? (
                <p className="p-10 text-center text-sm text-slate-400">لسه مفيش امتحانات أو واجبات اتحلّت</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {data.activity.map((item, i) => {
                    const pct = item.total ? Math.round((item.score / item.total) * 100) : 0;
                    return (
                      <li key={i} className="px-5 py-3 flex items-center gap-3">
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${item.type === 'quiz' ? 'bg-indigo-100 text-indigo-600' : 'bg-indigo-100 text-indigo-600'}`}>
                          {item.type === 'quiz' ? <ClipboardCheck className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-slate-800 truncate">
                            <span className="font-bold">{item.studentName}</span>
                            <span className="text-slate-500"> {item.type === 'quiz' ? 'حل امتحان' : 'سلّم واجب'} </span>
                            <span className="font-semibold">{item.title}</span>
                          </p>
                          <p className="text-xs text-slate-400">{timeAgo(item.at)}</p>
                        </div>
                        <span
                          className={`text-xs font-bold px-2.5 py-1 rounded-lg shrink-0 ${pct >= 50 ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}
                          dir="ltr"
                        >
                          {item.score}/{item.total}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Top students */}
            <section className="neon-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
                <Trophy className="w-4 h-4 text-amber-500" />
                <h2 className="font-bold text-slate-900 text-sm">أوائل الطلاب</h2>
              </div>
              {data.topStudents.length === 0 ? (
                <p className="p-10 text-center text-sm text-slate-400">لسه مفيش درجات</p>
              ) : (
                <ol className="divide-y divide-slate-100">
                  {data.topStudents.map((s, i) => (
                    <li key={s.id} className="px-5 py-3 flex items-center gap-3">
                      <span className={`w-7 h-7 rounded-full text-xs font-black flex items-center justify-center shrink-0 ${i === 0 ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                        {i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-slate-900 truncate">{s.name}</p>
                        <p className="text-xs text-slate-400">{GRADE_LABEL[s.gradeLevel] || ''}</p>
                      </div>
                      <span className="text-xs font-bold text-indigo-600 shrink-0" dir="ltr">{s.totalScore}/{s.totalPossible}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
