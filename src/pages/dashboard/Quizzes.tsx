import { useState, useEffect, FormEvent, ChangeEvent, DragEvent, useRef } from 'react';
import { ImagePlus, X, Trash2, FileQuestion, ChevronDown, ChevronUp, FileUp, Plus, Pencil } from 'lucide-react';
import { parseExamHtml, matchLessonForExam } from '../../lib/examViewImporter';
import { toast, confirmDialog } from '../../components/Feedback';
import { RichText } from '../../components/RichText';

const ANSWER_LETTERS = ['A', 'B', 'C', 'D'];
const IMAGE_WIDTH = 800;
const IMAGE_HEIGHT = 450;
const emptyQuestion = () => ({ question: '', correct_answer: 'A', image: '', options: ['', '', '', ''], explanation: '' });
type QuizQuestion = ReturnType<typeof emptyQuestion>;
const hasFormula = (q: QuizQuestion) => [q.question, q.explanation, ...q.options].some(text => /<su[bp]>/i.test(text || ''));
/** Old quizzes may miss fields; give every question the same shape for the form. */
const toFormQuestion = (q: any): QuizQuestion => ({
  question: q?.question || '',
  correct_answer: ANSWER_LETTERS.includes(q?.correct_answer) ? q.correct_answer : 'A',
  image: q?.image || '',
  options: ANSWER_LETTERS.map((_, i) => (Array.isArray(q?.options) ? q.options[i] || '' : '')),
  explanation: q?.explanation || '',
});

const resizeImageToFixedDimensions = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = IMAGE_WIDTH; canvas.height = IMAGE_HEIGHT;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas not supported'));
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, IMAGE_WIDTH, IMAGE_HEIGHT);
        const scale = Math.min(IMAGE_WIDTH / img.width, IMAGE_HEIGHT / img.height);
        const w = img.width * scale, h = img.height * scale;
        ctx.drawImage(img, (IMAGE_WIDTH - w) / 2, (IMAGE_HEIGHT - h) / 2, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('تعذر قراءة الصورة'));
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('تعذر قراءة الملف'));
    reader.readAsDataURL(file);
  });
};

export function Quizzes() {
  const [lessons, setLessons] = useState<any[]>([]);
  const [quizzes, setQuizzes] = useState<any[]>([]);
  const [selectedLesson, setSelectedLesson] = useState('');
  const [examDurationMinutes, setExamDurationMinutes] = useState(0);
  const [questions, setQuestions] = useState<QuizQuestion[]>(Array.from({ length: 10 }, emptyQuestion));
  const [expandedQuiz, setExpandedQuiz] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [importMessage, setImportMessage] = useState('');
  const [importError, setImportError] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  useEffect(() => { fetchData(); }, []);

  const fetchData = async () => {
    try {
      const [lRes, qRes] = await Promise.all([
        fetch('/api/youchem/lessons'),
        fetch('/api/youchem/quizzes'),
      ]);
      if (lRes.ok) {
        const all = await lRes.json();
        setLessons(all);
        setSelectedLesson(current => current && all.some((l: any) => l.id === current) ? current : all[0]?.id || '');
      }
      if (qRes.ok) setQuizzes(await qRes.json());
    } catch (err) { console.error(err); }
  };

  const resetForm = () => {
    setQuestions(Array.from({ length: 10 }, emptyQuestion));
    setExamDurationMinutes(0);
    setEditingId(null);
    setImportMessage('');
    setImportError('');
  };

  const startEdit = (quiz: any) => {
    setEditingId(quiz.id);
    setSelectedLesson(quiz.lessonId);
    setExamDurationMinutes(Number(quiz.examDurationMinutes) || 0);
    setQuestions((quiz.questions || []).map(toFormQuestion));
    setImportMessage('');
    setImportError('');
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const updateQuestion = (index: number, field: string, value: string) => {
    setQuestions(current => current.map((question, questionIndex) =>
      questionIndex === index ? { ...question, [field]: value } : question,
    ));
  };

  const updateOption = (questionIndex: number, optionIndex: number, value: string) => {
    setQuestions(current => current.map((question, index) => index === questionIndex
      ? { ...question, options: question.options.map((option, i) => i === optionIndex ? value : option) }
      : question,
    ));
  };

  const importHtmlFile = async (file?: File) => {
    setImportError('');
    setImportMessage('');
    if (!file) return;
    if (!/\.html?$/i.test(file.name)) {
      setImportError('اختار ملف HTML بامتداد .html أو .htm');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setImportError('حجم ملف HTML أكبر من الحد المسموح (8 ميجابايت)');
      return;
    }
    try {
      const imported = parseExamHtml(await file.text());
      if (imported.errors?.length) {
        setImportError(['الملف فيه مشاكل ومتحطش منه حاجة — صلّحها في ملف الوورد وحوّله تاني:', ...imported.errors.map(error => `• ${error}`)].join('\n'));
        return;
      }
      if (!imported.questions.length) {
        setImportError(imported.skippedEssays
          ? `ملقتش أسئلة اختيار من متعدد في الملف. فيه ${imported.skippedEssays} سؤال مقالي، والاستيراد الحالي يدعم الاختيار من متعدد فقط.`
          : 'ملقتش أسئلة اختيار من متعدد مدعومة في الملف. تأكد إنه HTML مُصدّر من ExamView.');
        return;
      }
      setQuestions(imported.questions.map(toFormQuestion));
      let lessonNote = '';
      if (imported.lesson && !editingId) {
        const match = matchLessonForExam(imported.lesson, lessons);
        if (match) {
          setSelectedLesson(match.id);
          lessonNote = `واختارتلك حصة "${match.title}" تلقائي — اتأكد إنها الصح.`;
        } else {
          lessonNote = `مالقيتش حصة اسمها مطابق لـ "${imported.lesson}" — اختار الحصة بنفسك.`;
        }
      }
      const notes = [
        imported.format === 'youchem'
          ? `اتحط ${imported.questions.length} سؤال بالاختيارات والإجابات والشرح من "${imported.title || file.name}".`
          : `تم استخراج ${imported.questions.length} سؤال اختيار من متعدد. راجع الأسئلة والإجابات قبل الحفظ.`,
        lessonNote,
        imported.skippedEssays ? `تم تجاهل ${imported.skippedEssays} أسئلة مقالية؛ الاستيراد الحالي يدعم الاختيار من متعدد فقط.` : '',
        imported.skippedUnsupported ? `تعذر قراءة ${imported.skippedUnsupported} سؤال اختيار من متعدد بسبب نقص نص السؤال أو الاختيارات أو الإجابة الصحيحة.` : '',
        imported.missingImages.length ? `الصور المشار إليها غير موجودة ضمن الملف، واتضاف اسم الصورة داخل نص السؤال: ${imported.missingImages.join('، ')}.` : '',
      ].filter(Boolean);
      setImportMessage(notes.join(' '));
    } catch {
      setImportError('تعذر قراءة الملف. جرّب تصديره مرة أخرى كملف HTML.');
    }
  };

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void importHtmlFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingFile(false);
    void importHtmlFile(event.dataTransfer.files?.[0]);
  };

  const handleSaveQuiz = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!selectedLesson) return toast.error('لازم تختار حصة');
    const emptyIndex = questions.findIndex(q => !q.question.trim());
    if (!questions.length) return toast.error('لازم يكون في سؤال واحد على الأقل');
    if (emptyIndex >= 0) return toast.error(`اكتب نص السؤال رقم ${emptyIndex + 1}`);
    const partialIndex = questions.findIndex(q => {
      const filled = q.options.filter(option => option.trim()).length;
      return filled > 0 && filled < 4;
    });
    if (partialIndex >= 0) return toast.error(`السؤال رقم ${partialIndex + 1}: كمّل الاختيارات الأربعة أو امسحها كلها`);

    // One lesson = one exam. Saving onto a lesson that already has one replaces it (after asking).
    const lessonQuiz = quizzes.find((q: any) => q.lessonId === selectedLesson);
    let targetId = editingId;
    if (lessonQuiz && lessonQuiz.id !== editingId) {
      if (editingId) return toast.error('الحصة دي عندها امتحان تاني — اختار حصة تانية أو عدّل امتحانها هي');
      const ok = await confirmDialog({
        message: `حصة "${lessonMap[selectedLesson] || ''}" عندها امتحان بالفعل (${lessonQuiz.questions?.length || 0} سؤال). تستبدله بالأسئلة الجديدة؟ نتايج الطلاب القديمة مش هتتمسح.`,
        danger: true,
      });
      if (!ok) return;
      targetId = lessonQuiz.id;
    }

    setSaving(true);
    try {
      const res = await fetch(targetId ? `/api/youchem/quizzes/${targetId}` : '/api/youchem/quizzes', {
        method: targetId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lessonId: selectedLesson, questions, examDurationMinutes }),
      });
      if (res.ok) {
        toast.success(targetId ? 'اتحفظت التعديلات' : 'اتحفظ الامتحان بنجاح');
        resetForm();
        fetchData();
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error || 'في مشكلة في حفظ الامتحان');
      }
    } catch { toast.error('في مشكلة في حفظ الامتحان'); }
    finally { setSaving(false); }
  };

  const handleDeleteQuiz = async (quizId: string, lessonTitle: string) => {
    if (!(await confirmDialog({ message: `متأكد إنك تمسح امتحان "${lessonTitle}"؟`, danger: true }))) return;
    try {
      const res = await fetch(`/api/youchem/quizzes/${quizId}`, { method: 'DELETE' });
      if (res.ok) {
        if (editingId === quizId) resetForm();
        fetchData();
      }
      else toast.error('في مشكلة في المسح');
    } catch { toast.error('في مشكلة'); }
  };

  const handleImageChange = async (qIndex: number, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/jpg'].includes(file.type)) return toast.error('لازم تختار صورة PNG أو JPG');
    if (file.size > 5 * 1024 * 1024) return toast.error('حجم الصورة كبير جداً (الحد 5 ميجا)');
    try { updateQuestion(qIndex, 'image', await resizeImageToFixedDimensions(file)); }
    catch { toast.error('تعذر معالجة الصورة'); }
  };

  // Map lessonId → title for display
  const lessonMap: Record<string, string> = {};
  lessons.forEach(l => { lessonMap[l.id] = l.title; });

  const selectedLessonQuiz = quizzes.find((q: any) => q.lessonId === selectedLesson && q.id !== editingId);

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">إدارة الامتحانات</h1>
        <p className="text-slate-500 text-sm mt-0.5">شوف الامتحانات الموجودة أو اعمل امتحان جديد</p>
      </div>

      {/* ── Existing quizzes ── */}
      <div className="space-y-3">
        <h2 className="text-sm font-bold text-slate-700 uppercase tracking-wide">الاختبارات الحالية</h2>
        {quizzes.length === 0 ? (
          <div className="neon-card p-8 rounded-2xl text-center text-slate-400 text-sm flex flex-col items-center gap-2">
            <FileQuestion className="w-8 h-8 text-slate-300" />
            مفيش امتحانات لسه
          </div>
        ) : (
          <div className="space-y-2">
            {quizzes.map((quiz: any) => {
              const title = lessonMap[quiz.lessonId] || quiz.lessonId;
              const isExpanded = expandedQuiz === quiz.id;
              return (
                <div key={quiz.id} className="neon-card rounded-2xl overflow-hidden">
                  {/* Header row */}
                  <div className="flex items-center gap-3 px-5 py-4">
                    <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0">
                      <FileQuestion className="w-4 h-4 text-indigo-600" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-slate-900 text-sm truncate">{title}</p>
                      <p className="text-xs text-slate-400">
                        {quiz.questions?.length || 0} سؤال
                        {quiz.examDurationMinutes > 0 && ` · ${quiz.examDurationMinutes} دقيقة`}
                      </p>
                    </div>
                    <button
                      onClick={() => setExpandedQuiz(isExpanded ? null : quiz.id)}
                      className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
                      title="عرض الأسئلة"
                    >
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                    <button
                      onClick={() => startEdit(quiz)}
                      className="p-2 rounded-lg text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 transition-colors"
                      title="عدّل الامتحان"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDeleteQuiz(quiz.id, title)}
                      className="p-2 rounded-lg text-red-400 hover:bg-red-50 hover:text-red-600 transition-colors"
                      title="امسح الامتحان"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Expanded questions */}
                  {isExpanded && (
                    <div className="border-t border-slate-100 px-5 py-4 space-y-3">
                      {(quiz.questions || []).map((q: any, idx: number) => (
                        <div key={idx} className="flex items-start gap-3 py-2 border-b border-slate-100 last:border-0">
                          <span className="w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                            {idx + 1}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p dir="auto" className="text-sm text-slate-800 text-start"><RichText text={q.question || '—'} /></p>
                            {q.options?.some((option: string) => option) && (
                              <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                {ANSWER_LETTERS.map(letter => q.options?.[ANSWER_LETTERS.indexOf(letter)] && (
                                  <p key={letter} className={`text-xs ${q.correct_answer === letter ? 'text-emerald-700 font-semibold' : 'text-slate-600'}`}>
                                    <span className="font-bold">{letter}.</span> <RichText text={q.options[ANSWER_LETTERS.indexOf(letter)]} />
                                  </p>
                                ))}
                              </div>
                            )}
                            {q.image && (
                              <img src={q.image} alt="" className="mt-2 max-h-24 rounded-lg border border-slate-200 object-contain" />
                            )}
                            {q.explanation && (
                              <p className="mt-2 text-xs text-slate-500"><span className="font-bold text-indigo-600">الشرح: </span><RichText text={q.explanation} /></p>
                            )}
                          </div>
                          <span className="shrink-0 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-xs">
                            {q.correct_answer}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Create / edit quiz ── */}
      <div ref={formRef} className="space-y-3 scroll-mt-20">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-700 uppercase tracking-wide">
            {editingId ? `تعديل امتحان: ${lessonMap[selectedLesson] || ''}` : 'اعمل امتحان جديد'}
          </h2>
          {(editingId || importMessage) && (
            <button type="button" onClick={resetForm} className="text-sm font-semibold text-slate-500 hover:text-slate-800">
              {editingId ? 'إلغاء التعديل' : 'ابدأ من جديد'}
            </button>
          )}
        </div>
        <form onSubmit={handleSaveQuiz} className="neon-card p-6 rounded-2xl space-y-6">
          <div
            onDragOver={event => { event.preventDefault(); setIsDraggingFile(true); }}
            onDragLeave={() => setIsDraggingFile(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`rounded-2xl border-2 border-dashed p-6 text-center cursor-pointer transition-colors ${
              isDraggingFile ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50/50'
            }`}
          >
            <FileUp className="w-7 h-7 text-indigo-500 mx-auto mb-2" />
            <p className="font-bold text-slate-800 text-sm">اسحب ملف امتحان HTML هنا</p>
            <p className="text-xs text-slate-500 mt-1">أو اضغط لاختيار الملف — الأسئلة والاختيارات والإجابات والشرح هتتحط لوحدها، والحصة هتتختار تلقائي. راجع وبعدين احفظ.</p>
            <input ref={fileInputRef} type="file" accept=".html,.htm,text/html" onChange={handleFileInput} className="hidden" />
          </div>
          {importMessage && <p role="status" className="text-sm leading-relaxed text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">{importMessage}</p>}
          {importError && <p role="alert" className="whitespace-pre-line text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{importError}</p>}

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">اختر الحصة</label>
            <select value={selectedLesson} onChange={e => setSelectedLesson(e.target.value)} className="neon-input w-full px-4 py-2.5 rounded-xl text-sm" required>
              {lessons.map(l => <option key={l.id} value={l.id}>{l.title} ({l.platform})</option>)}
            </select>
            {selectedLessonQuiz && (
              <p className="mt-2 text-sm font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5">
                {editingId
                  ? 'الحصة دي عندها امتحان تاني — اختار حصة تانية.'
                  : `الحصة دي عندها امتحان بالفعل (${selectedLessonQuiz.questions?.length || 0} سؤال) — لما تحفظ هيتسألك تستبدله.`}
              </p>
            )}
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">وقت الامتحان (بالدقيقة)</label>
            <div className="flex items-center gap-3">
              <input
                type="number" min="0" max="180"
                value={examDurationMinutes}
                onChange={e => setExamDurationMinutes(Number(e.target.value))}
                className="neon-input w-32 px-4 py-2.5 rounded-xl text-sm text-center"
                placeholder="0"
              />
              <span className="text-sm text-slate-500">{examDurationMinutes > 0 ? `${examDurationMinutes} دقيقة` : 'بدون وقت محدد'}</span>
            </div>
          </div>

          <div className="space-y-8">
            {questions.map((q, qIndex) => (
              <div key={qIndex} className="p-5 bg-slate-50 rounded-xl border border-slate-200 space-y-4">
                <div className="flex items-center gap-2">
                  <span className="w-7 h-7 rounded-full bg-indigo-100 text-indigo-700 font-bold text-sm flex items-center justify-center shrink-0">{qIndex + 1}</span>
                  <h3 className="font-bold text-slate-800 text-sm">السؤال رقم {qIndex + 1}</h3>
                  {questions.length > 1 && (
                    <button type="button" onClick={() => setQuestions(current => current.filter((_, index) => index !== qIndex))}
                      className="mr-auto p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg" title="حذف السؤال">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <textarea
                  rows={2} placeholder="نص السؤال..." required dir="auto"
                  value={q.question} onChange={e => updateQuestion(qIndex, 'question', e.target.value)}
                  className="neon-input w-full px-4 py-2.5 rounded-xl text-sm"
                />

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-600">الاختيارات (اختياري — لو كتبت اختيار لازم تكمّل الأربعة)</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {ANSWER_LETTERS.map((letter, optionIndex) => (
                      <div key={letter} className="flex items-center gap-2">
                        <span className={`w-8 h-8 rounded-lg font-bold text-xs flex items-center justify-center shrink-0 ${
                          q.correct_answer === letter ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-500'
                        }`}>{letter}</span>
                        <input type="text" value={q.options[optionIndex] || ''} onChange={e => updateOption(qIndex, optionIndex, e.target.value)}
                          placeholder={`نص الاختيار ${letter}`} dir="auto" className="neon-input w-full px-3 py-2 rounded-lg text-sm" />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-600">صورة السؤال (اختياري)</label>
                  {q.image ? (
                    <div className="relative w-full max-w-md">
                      <div className="w-full aspect-video bg-white rounded-xl overflow-hidden border border-slate-200">
                        <img src={q.image} alt={`صورة ${qIndex + 1}`} className="w-full h-full object-contain" />
                      </div>
                      <button type="button" onClick={() => updateQuestion(qIndex, 'image', '')}
                        className="absolute -top-2 -left-2 bg-red-500 text-white rounded-full p-1 hover:bg-red-600 transition-colors shadow-sm">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <label className="flex flex-col items-center justify-center w-full max-w-md aspect-video border-2 border-dashed border-slate-300 rounded-xl cursor-pointer hover:border-indigo-400 hover:bg-indigo-50/50 transition-colors">
                      <ImagePlus className="w-6 h-6 text-slate-400 mb-1" />
                      <span className="text-xs text-slate-400">إضافة صورة PNG أو JPG</span>
                      <input type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" onChange={e => handleImageChange(qIndex, e)} className="hidden" />
                    </label>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-600">الإجابة الصح</label>
                  <div className="flex gap-2">
                    {ANSWER_LETTERS.map(letter => (
                      <button key={letter} type="button" onClick={() => updateQuestion(qIndex, 'correct_answer', letter)}
                        className={`w-12 h-12 rounded-xl font-bold border-2 transition text-sm ${
                          q.correct_answer === letter
                            ? 'bg-emerald-600 border-emerald-600 text-white neon-glow-ring'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300'
                        }`}
                      >{letter}</button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-600">شرح الإجابة (اختياري — بيظهر للطالب بعد ما يسلّم)</label>
                  <textarea
                    rows={2} dir="auto" placeholder="ليه الإجابة دي هي الصح..."
                    value={q.explanation} onChange={e => updateQuestion(qIndex, 'explanation', e.target.value)}
                    className="neon-input w-full px-4 py-2.5 rounded-xl text-sm"
                  />
                </div>

                {hasFormula(q) && (
                  <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 space-y-1.5 text-sm">
                    <p className="text-xs font-bold text-slate-500">شكل السؤال عند الطالب:</p>
                    <p dir="auto" className="font-semibold text-slate-800 text-start"><RichText text={q.question} /></p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                      {ANSWER_LETTERS.map((letter, i) => q.options[i] && (
                        <p key={letter} className={q.correct_answer === letter ? 'text-emerald-700 font-semibold' : 'text-slate-600'}>
                          <span className="font-bold">{letter}.</span> <RichText text={q.options[i]} />
                        </p>
                      ))}
                    </div>
                    {q.explanation && <p className="text-xs text-slate-500"><span className="font-bold text-indigo-600">الشرح: </span><RichText text={q.explanation} /></p>}
                  </div>
                )}
              </div>
            ))}
          </div>

          <button type="button" onClick={() => setQuestions(current => [...current, emptyQuestion()])}
            className="w-full flex items-center justify-center gap-2 border border-indigo-200 text-indigo-700 hover:bg-indigo-50 rounded-xl py-3 font-bold text-sm">
            <Plus className="w-4 h-4" /> إضافة سؤال
          </button>

          <div className="pt-4 border-t border-slate-200">
            <button type="submit" disabled={saving} className="neon-btn w-full px-6 py-3 rounded-xl font-bold disabled:opacity-40 disabled:cursor-not-allowed">
              {saving ? 'بيتحفظ...' : editingId ? 'احفظ التعديلات' : selectedLessonQuiz ? 'استبدل الامتحان الحالي' : 'احفظ الامتحان'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
