import { useState, useEffect } from 'react';
import { Key, Plus, Trash2, CheckCircle, BookOpen, Copy, Globe, FileDown, CalendarDays, PauseCircle, PlayCircle, Search, X } from 'lucide-react';
import { toast, confirmDialog } from '../../components/Feedback';

export function Codes({ mode = 'regular' }: { mode?: 'regular' | 'promo' }) {
  const isPromoPage = mode === 'promo';
  const [count, setCount] = useState(50);
  const [lessonId, setLessonId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedMessage, setGeneratedMessage] = useState('');
  const [codesList, setCodesList] = useState<any[]>([]);
  const [lessons, setLessons] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  // Track which code was just copied to show confirmation feedback.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exportDate, setExportDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    Promise.all([fetchCodes(), fetchLessons()]);
  }, []);

  const fetchCodes = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/youchem/codes');
      if (res.ok) {
        const data = await res.json();
        data.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setCodesList(data);
      }
    } catch (err) { console.error(err); }
    setLoading(false);
  };

  const fetchLessons = async () => {
    try {
      const res = await fetch('/api/youchem/lessons');
      if (res.ok) {
        const data = await res.json();
        setLessons(data.lessons || data || []);
      }
    } catch (err) { console.error(err); }
  };

  const handleGenerate = async () => {
    setIsGenerating(true); setGeneratedMessage('');
    try {
      const res = await fetch('/api/youchem/codes/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          count,
          lessonId: isPromoPage ? undefined : lessonId || undefined,
          kind: isPromoPage ? 'promo' : 'lesson',
          expiresAt: isPromoPage ? expiresAt : undefined,
        }),
      });
      const data = await res.json();
      if (data.success) {
        const label = isPromoPage
          ? `كل الحصص الحالية حتى ${new Date(`${expiresAt}T00:00:00`).toLocaleDateString('ar-EG')}`
          : lessonId ? `"${getLessonTitle(lessonId)}"` : 'كل الحصص (عام)';
        setGeneratedMessage(`اتعمل ${data.generated} كود بنجاح لـ ${label}.`);
        fetchCodes();
      }
      else setGeneratedMessage(data.error || 'في مشكلة في إنشاء الأكواد');
    } catch { toast.error('في مشكلة في الإنشاء'); }
    setIsGenerating(false);
  };

  const handleBurnCode = async (id: string) => {
    if (!(await confirmDialog({ message: 'متأكد إنك تمسح الكود ده نهائياً؟', danger: true }))) return;
    try {
      const res = await fetch(`/api/youchem/codes/${id}`, { method: 'DELETE' });
      if (res.ok) setCodesList(codesList.filter(c => c.id !== id));
    } catch { toast.error('فشل مسح الكود'); }
  };

  const handleTogglePause = async (code: any) => {
    const action = code.isPaused ? 'تشغيل' : 'إيقاف';
    if (!(await confirmDialog({ message: `متأكد إنك عاوز ${action} الفتح التلقائي للكود ده؟`, danger: false }))) return;
    try {
      const res = await fetch(`/api/youchem/codes/${code.id}/toggle-pause`, { method: 'PATCH' });
      const data = await res.json();
      if (res.ok) fetchCodes();
      else toast.error(data.error || 'فشل تغيير حالة الكود');
    } catch { toast.error('فشل تغيير حالة الكود'); }
  };

  const handleCopy = (codeString: string, id: string) => {
    navigator.clipboard.writeText(codeString).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    }).catch(() => {
      // Fallback for older browsers
      const el = document.createElement('textarea');
      el.value = codeString;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    });
  };

  const getLessonTitle = (lId?: string) => {
    if (!lId) return null;
    const l = lessons.find((x: any) => x.id === lId);
    return l?.title || lId;
  };

  const handleExportTxt = async () => {
    const unusedCodes = codesList.filter(c => !c.isUsed && matchesCodeMode(c));
    if (unusedCodes.length === 0) {
      toast.error('مفيش أكواد غير مستخدمة لتصديرها');
      return;
    }
    const rows = [
      ['الكود', isPromoPage ? 'ينتهي في' : 'الحصة'],
      ...unusedCodes.map(c => [c.codeString, isPromoPage ? c.expiresAt : c.lessonId ? getLessonTitle(c.lessonId) : 'عام']),
    ];
    const XLSX = await import('xlsx'); // loaded only when exporting
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 20 }, { wch: 32 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Codes');
    XLSX.writeFile(wb, `youchem-codes-${new Date().toLocaleDateString('en-CA')}.xlsx`);
  };

  const handleExportByDate = async () => {
    if (!exportDate) { toast.error('اختار تاريخ الأول'); return; }
    const filtered = codesList.filter(c => {
      if (c.isUsed) return false;
      if (!matchesCodeMode(c)) return false;
      const created = new Date(c.createdAt).toLocaleDateString('en-CA'); // YYYY-MM-DD
      return created === exportDate;
    });
    if (filtered.length === 0) {
      toast.error(`مفيش أكواد غير مستخدمة اتولدت في ${new Date(exportDate + 'T00:00:00').toLocaleDateString('ar-EG')}`);
      return;
    }
    const rows = [
      ['الكود', isPromoPage ? 'ينتهي في' : 'الحصة'],
      ...filtered.map(c => [c.codeString, isPromoPage ? c.expiresAt : c.lessonId ? getLessonTitle(c.lessonId) : 'عام']),
    ];
    const XLSX = await import('xlsx'); // loaded only when exporting
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 20 }, { wch: 32 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Codes');
    XLSX.writeFile(wb, `youchem-codes-${exportDate}.xlsx`);
  };

  const matchesCodeMode = (code: any) => isPromoPage
    ? code.kind === 'promo'
    : code.kind !== 'promo' && code.kind !== 'multi';

  const normalizedSearch = searchQuery.trim().toUpperCase();
  const visibleCodes = codesList.filter(c =>
    matchesCodeMode(c) &&
    (!normalizedSearch || String(c.codeString || '').toUpperCase().includes(normalizedSearch))
  );

  return (
    <div className="max-w-5xl mx-auto space-y-6">

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{isPromoPage ? 'Promo Code' : 'أكواد الوصول'}</h1>
          <p className="text-slate-500 text-sm mt-0.5">
            {isPromoPage ? 'الكود يفتح الحصص الجديدة تلقائيًا حتى تضغط Pause' : 'توليد وإدارة الأكواد للطلاب'}
          </p>
          {visibleCodes.some(c => !c.isUsed) && (
            <button
              onClick={handleExportTxt}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 px-3 py-1.5 rounded-lg transition-colors border border-indigo-200"
            >
              <FileDown className="w-3.5 h-3.5" />
              تصدير كل الأكواد الغير مستخدمة (.xlsx)
            </button>
          )}
          {/* Export by date */}
          <div className="mt-3 flex items-center gap-2 flex-wrap">
            <input
              type="date"
              value={exportDate}
              onChange={e => setExportDate(e.target.value)}
              className="neon-input px-3 py-1.5 rounded-xl text-sm"
            />
            <button
              onClick={handleExportByDate}
              disabled={!exportDate}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:text-emerald-900 hover:bg-emerald-50 px-3 py-1.5 rounded-lg transition-colors border border-emerald-200 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <FileDown className="w-3.5 h-3.5" />
              تصدير أكواد التاريخ ده (.xlsx)
            </button>
          </div>
        </div>

        {/* Generate controls */}
        <div className="neon-card rounded-2xl p-4 flex flex-col gap-3 min-w-[260px]" dir="rtl">
          {/* Lesson picker */}
          <div>
            {isPromoPage ? (
              <>
                <label className="block text-xs font-semibold text-slate-500 mb-1.5">تاريخ انتهاء Promo Code</label>
                <div className="relative">
                  <CalendarDays className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                  <input
                    type="date"
                    value={expiresAt}
                    min={new Date().toISOString().slice(0, 10)}
                    onChange={e => setExpiresAt(e.target.value)}
                    className="neon-input w-full pr-9 pl-3 py-2.5 rounded-xl text-sm"
                    required
                  />
                </div>
                <p className="text-xs text-slate-400 mt-1">بعد استخدامه، يفتح حصص الصف الحالية والجديدة تلقائيًا حتى يتم إيقافه.</p>
              </>
            ) : (
              <>
                <label className="block text-xs font-semibold text-slate-500 mb-1.5">الحصة المرتبطة (اختياري)</label>
                <div className="relative">
                  <BookOpen className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                  <select
                    value={lessonId}
                    onChange={e => setLessonId(e.target.value)}
                    className="neon-input w-full pr-9 pl-3 py-2.5 rounded-xl text-sm appearance-none"
                  >
                    <option value="">— عام (يشتغل على كل الحصص) —</option>
                    {lessons.map((l: any) => (
                      <option key={l.id} value={l.id}>{l.title}</option>
                    ))}
                  </select>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  {lessonId ? 'الكود ده هيشتغل بس على الحصة دي.' : 'الكود العام يشتغل على أي حصة.'}
                </p>
              </>
            )}
          </div>

          {/* Count + generate button */}
          <div className="flex items-center gap-2">
            <input
              type="number" value={count} onChange={e => setCount(Number(e.target.value))}
              min="1" max="500"
              className="neon-input w-24 px-3 py-2 rounded-xl text-sm text-center"
            />
            <button
              onClick={handleGenerate}
              disabled={isGenerating}
              className="neon-btn flex-1 py-2.5 rounded-xl font-semibold flex items-center justify-center gap-2 text-sm disabled:opacity-50"
            >
              {isGenerating
                ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                : <Plus className="w-4 h-4" />
              }
              توليد
            </button>
          </div>
        </div>
      </div>

      {generatedMessage && (
        <div className="p-4 bg-emerald-50 text-emerald-700 rounded-xl flex items-center gap-2 border border-emerald-200">
          <CheckCircle className="w-4 h-4 shrink-0" />
          <span className="font-semibold text-sm">{generatedMessage}</span>
        </div>
      )}

      {/* Table */}
      <div className="neon-card rounded-2xl overflow-hidden">
        <div className="border-b border-slate-100 px-4 py-4 sm:px-5" dir="rtl">
          <label htmlFor="code-search" className="block text-sm font-semibold text-slate-700 mb-2">
            ابحث في الأكواد
          </label>
          <div className="relative max-w-xl">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" aria-hidden="true" />
            <input
              id="code-search"
              type="search"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="اكتب الكود للبحث..."
              autoComplete="off"
              dir="ltr"
              className="neon-input w-full rounded-xl py-2.5 pr-10 pl-10 text-left font-mono uppercase tracking-wide"
              aria-label="ابحث عن كود وصول"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute left-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="مسح البحث"
                title="مسح البحث"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        {loading ? (
          <div className="p-10 text-center text-slate-400 text-sm">بيتحمل...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-right">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-xs font-semibold uppercase tracking-wide">
                <tr>
                  <th className="px-5 py-3">الكود</th>
                  <th className="px-5 py-3">الحصة</th>
                  <th className="px-5 py-3">الحالة</th>
                  <th className="px-5 py-3">الطالب</th>
                  <th className="px-5 py-3">تاريخ الإنشاء</th>
                  <th className="px-5 py-3 text-center w-16">حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
               {visibleCodes.length === 0 && (
                   <tr>
                     <td colSpan={6} className="p-10 text-center text-slate-400 text-sm">
                       {normalizedSearch ? 'مفيش كود مطابق للبحث.' : 'مفيش أكواد اتعملت.'}
                     </td>
                   </tr>
                )}
                 {visibleCodes.map(c => (
                  <tr key={c.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-5 py-3.5 font-mono text-slate-800 font-semibold text-sm">
                      <div className="flex items-center gap-2">
                        <Key className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span>{c.codeString}</span>
                        {/* Copy button */}
                        <button
                          onClick={() => handleCopy(c.codeString, c.id)}
                          className={`p-1 rounded transition-colors shrink-0 ${
                            copiedId === c.id
                              ? 'text-emerald-600 bg-emerald-50'
                              : 'text-slate-300 hover:text-indigo-500 hover:bg-indigo-50'
                          }`}
                          title="نسخ الكود"
                        >
                          {copiedId === c.id
                            ? <CheckCircle className="w-3.5 h-3.5" />
                            : <Copy className="w-3.5 h-3.5" />
                          }
                        </button>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-sm max-w-[180px]">
                       {isPromoPage ? (
                         <span className="inline-flex items-center gap-1 text-amber-700 text-xs font-medium">
                           <CalendarDays className="w-3 h-3" />
                           حتى {c.expiresAt}
                         </span>
                       ) : c.lessonId ? (
                        <span className="text-indigo-700 font-medium truncate block">{getLessonTitle(c.lessonId)}</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-500 text-xs font-medium">
                          <Globe className="w-3 h-3" />
                          عام
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                       {c.isUsed ? (
                         isPromoPage && c.isPaused ? (
                           <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-100 text-xs font-semibold">
                             <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />موقوف
                           </span>
                         ) : isPromoPage ? (
                           <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100 text-xs font-semibold">
                             <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />فعال
                           </span>
                         ) : (
                           <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-50 text-red-600 border border-red-100 text-xs font-semibold">
                             <span className="w-1.5 h-1.5 rounded-full bg-red-400" />اتاستخدم
                           </span>
                         )
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100 text-xs font-semibold">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />متاح
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-slate-700 text-sm font-medium truncate max-w-[200px]">
                      {c.usedByName || (c.usedBy ? c.usedBy : '—')}
                    </td>
                    <td className="px-5 py-3.5 text-slate-400 text-sm">
                       {new Date(c.createdAt).toLocaleDateString('ar-EG')}
                    </td>
                    <td className="px-5 py-3.5">
                       <div className="flex items-center justify-center gap-1">
                         {isPromoPage && c.isUsed && (
                           <button
                             onClick={() => handleTogglePause(c)}
                             className={`p-1.5 rounded-lg transition-colors ${c.isPaused ? 'text-emerald-500 hover:bg-emerald-50' : 'text-amber-500 hover:bg-amber-50'}`}
                             title={c.isPaused ? 'تشغيل الفتح التلقائي' : 'Pause — إيقاف الفتح التلقائي'}
                           >
                             {c.isPaused ? <PlayCircle className="w-4 h-4" /> : <PauseCircle className="w-4 h-4" />}
                           </button>
                         )}
                         <button onClick={() => handleBurnCode(c.id)} className="p-1.5 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors flex" title="حذف نهائي">
                           <Trash2 className="w-4 h-4" />
                         </button>
                       </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
