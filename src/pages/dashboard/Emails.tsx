import { useEffect, useMemo, useState } from 'react';
import { Mail, Copy, FileDown, Search, Send, Users } from 'lucide-react';
import { toast } from '../../components/Feedback';
import { useShowMore, ShowMoreButton } from '../../components/ShowMore';

type GradeFilter = 'all' | '2nd_sec' | '3rd_sec';

const GRADE_LABEL: Record<string, string> = { '2nd_sec': 'تاني ثانوي', '3rd_sec': 'تالت ثانوي' };

export function Emails() {
  const [students, setStudents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [grade, setGrade] = useState<GradeFilter>('all');
  const [includeBlocked, setIncludeBlocked] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/youchem/students');
        if (res.ok) setStudents(await res.json());
        else toast.error('تعذر تحميل قائمة الطلاب');
      } catch {
        toast.error('تعذر الاتصال بالسيرفر');
      }
      setLoading(false);
    })();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) =>
      (includeBlocked || !s.blocked) &&
      (grade === 'all' || s.gradeLevel === grade) &&
      (!q || (s.name || '').toLowerCase().includes(q) || (s.email || '').toLowerCase().includes(q)),
    );
  }, [students, search, grade, includeBlocked]);
  const page = useShowMore<any>(filtered, 100, `${search.trim()}|${grade}|${includeBlocked}`);

  const emails = useMemo(
    () => Array.from(new Set(filtered.map((s) => (s.email || '').trim()).filter(Boolean))),
    [filtered],
  );

  const copyEmails = async () => {
    if (!emails.length) return toast.error('مفيش إيميلات في القائمة');
    try {
      await navigator.clipboard.writeText(emails.join(', '));
      toast.success(`اتنسخ ${emails.length} إيميل`);
    } catch {
      toast.error('المتصفح منع النسخ — جرّب تحميل ملف Excel');
    }
  };

  const exportExcel = async () => {
    if (!filtered.length) return toast.error('مفيش طلاب في القائمة');
    const XLSX = await import('xlsx');
    const rows = [
      ['الاسم', 'الإيميل', 'الصف', 'رقم الطالب', 'رقم ولي الأمر', 'المدرسة'],
      ...filtered.map((s) => [s.name || '', s.email || '', GRADE_LABEL[s.gradeLevel] || '', s.phone || '', s.guardianPhone || '', s.school || '']),
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 28 }, { wch: 32 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 24 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Emails');
    XLSX.writeFile(wb, `youchem-emails-${new Date().toLocaleDateString('en-CA')}.xlsx`);
  };

  // Recipients go in BCC so students don't see each other's addresses.
  const mailtoHref = emails.length ? `mailto:?bcc=${encodeURIComponent(emails.join(','))}` : undefined;

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">قائمة الإيميلات</h1>
        <p className="text-slate-500 text-sm mt-0.5">إيميلات الطلاب للتواصل معاهم — انسخها أو حمّلها أو ابعت لهم رسالة مرة واحدة</p>
      </div>

      {/* Controls */}
      <div className="neon-card p-5 rounded-2xl space-y-4">
        <div className="flex flex-col md:flex-row gap-3 md:items-center">
          <div className="relative flex-1">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث بالاسم أو الإيميل..."
              className="neon-input w-full pr-9 pl-4 py-2.5 rounded-xl text-sm"
            />
          </div>
          <div className="flex rounded-xl border border-slate-200 overflow-hidden text-sm font-semibold shrink-0" role="group" aria-label="فلترة بالصف">
            {([['all', 'الكل'], ['2nd_sec', 'تاني ثانوي'], ['3rd_sec', 'تالت ثانوي']] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setGrade(value)}
                aria-pressed={grade === value}
                className={`px-4 py-2 transition-colors ${grade === value ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer w-fit">
          <input type="checkbox" checked={includeBlocked} onChange={(e) => setIncludeBlocked(e.target.checked)} className="w-4 h-4 accent-indigo-600" />
          اعرض الطلاب المحظورين كمان
        </label>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-700 ml-auto">
            <Users className="w-4 h-4 text-indigo-600" />
            {emails.length} إيميل
          </span>
          <button type="button" onClick={copyEmails} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors">
            <Copy className="w-4 h-4" /> نسخ الكل
          </button>
          <button type="button" onClick={() => void exportExcel()} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold border border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition-colors">
            <FileDown className="w-4 h-4" /> تحميل Excel
          </button>
          <a
            href={mailtoHref}
            aria-disabled={!mailtoHref}
            onClick={(e) => { if (!mailtoHref) { e.preventDefault(); toast.error('مفيش إيميلات في القائمة'); } }}
            className="neon-btn inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold"
          >
            <Send className="w-4 h-4" /> ابعت رسالة للكل
          </a>
        </div>
      </div>

      {/* List */}
      <div className="neon-card rounded-2xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="px-5 py-4 flex items-center gap-3">
                <div className="skeleton w-9 h-9 rounded-full" />
                <div className="flex-1 space-y-2">
                  <div className="skeleton h-3 w-40 rounded" />
                  <div className="skeleton h-3 w-56 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center">
            <Mail className="w-10 h-10 mx-auto text-slate-300 mb-3" />
            <p className="text-slate-500 text-sm">{students.length ? 'مفيش نتائج للبحث ده' : 'مفيش طلاب مسجلين لحد دلوقتي'}</p>
          </div>
        ) : (
          <>
          <ul className="divide-y divide-slate-100">
            {page.visible.map((s) => (
              <li key={s.id} className={`px-5 py-3.5 flex items-center gap-3 ${s.blocked ? 'opacity-60' : ''}`}>
                <div className="w-9 h-9 rounded-full bg-indigo-100 text-indigo-700 font-bold text-sm flex items-center justify-center shrink-0">
                  {(s.name || '؟').trim()[0]}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-slate-900 text-sm truncate">
                    {s.name || 'مش معروف'}
                    {s.blocked && <span className="mr-2 text-xs font-medium text-red-600">محظور</span>}
                  </p>
                  <a href={`mailto:${s.email}`} className="text-xs text-slate-500 hover:text-indigo-600 truncate block" dir="ltr">{s.email}</a>
                </div>
                <span className="text-xs text-slate-400 shrink-0">{GRADE_LABEL[s.gradeLevel] || '—'}</span>
                <button
                  type="button"
                  onClick={async () => {
                    try { await navigator.clipboard.writeText(s.email); toast.success('اتنسخ الإيميل'); }
                    catch { toast.error('المتصفح منع النسخ'); }
                  }}
                  className="p-2 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors shrink-0"
                  aria-label={`نسخ إيميل ${s.name || ''}`}
                  title="نسخ الإيميل"
                >
                  <Copy className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
          <ShowMoreButton shown={page.shown} total={page.total} onMore={page.showMore} />
          </>
        )}
      </div>
    </div>
  );
}
