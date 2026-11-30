import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, XCircle, Info, AlertTriangle, X } from 'lucide-react';

/*
 * App-wide toasts and confirmation dialogs that replace the browser's
 * alert()/confirm(). Usable from anywhere (no hook needed):
 *   toast.success('اتحفظ')
 *   if (await confirmDialog({ message: 'متأكد؟', danger: true })) { ... }
 */

type ToastKind = 'success' | 'error' | 'info';
interface ToastItem { id: number; kind: ToastKind; message: string }

interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}
interface ConfirmRequest extends ConfirmOptions { resolve: (ok: boolean) => void }

let pushToast: ((kind: ToastKind, message: string) => void) | null = null;
let openConfirm: ((req: ConfirmRequest) => void) | null = null;

const show = (kind: ToastKind) => (message: string) => {
  if (pushToast) pushToast(kind, message);
  else if (typeof window !== 'undefined') window.alert(message); // provider not mounted
};

export const toast = {
  success: show('success'),
  error: show('error'),
  info: show('info'),
};

export function confirmDialog(options: ConfirmOptions | string): Promise<boolean> {
  const opts = typeof options === 'string' ? { message: options } : options;
  if (!openConfirm) return Promise.resolve(window.confirm(opts.message));
  return new Promise((resolve) => openConfirm!({ ...opts, resolve }));
}

const TOAST_STYLES: Record<ToastKind, { icon: typeof Info; tone: string }> = {
  success: { icon: CheckCircle2, tone: 'text-emerald-600' },
  error: { icon: XCircle, tone: 'text-red-600' },
  info: { icon: Info, tone: 'text-sky-600' },
};

export function FeedbackProvider() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const nextId = useRef(1);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    pushToast = (kind, message) => {
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-3), { id, kind, message }]);
      window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3500);
    };
    openConfirm = (req) => setConfirmReq(req);
    return () => { pushToast = null; openConfirm = null; };
  }, []);

  useEffect(() => {
    if (!confirmReq) return;
    confirmBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmReq]);

  const close = (ok: boolean) => {
    setConfirmReq((current) => {
      current?.resolve(ok);
      return null;
    });
  };

  return (
    <>
      {/* Toasts */}
      <div
        className="fixed z-[200] bottom-4 inset-x-0 flex flex-col items-center gap-2 px-4 pointer-events-none"
        aria-live="polite"
        dir="rtl"
      >
        {toasts.map((t) => {
          const { icon: Icon, tone } = TOAST_STYLES[t.kind];
          return (
            <div
              key={t.id}
              role={t.kind === 'error' ? 'alert' : 'status'}
              className="toast-enter pointer-events-auto w-full max-w-md flex items-start gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xl"
            >
              <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${tone}`} />
              <p className="flex-1 text-sm font-semibold text-slate-800 leading-relaxed">{t.message}</p>
              <button
                type="button"
                onClick={() => setToasts((list) => list.filter((x) => x.id !== t.id))}
                className="text-slate-400 hover:text-slate-700 shrink-0"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Confirm dialog */}
      {confirmReq && (
        <div
          className="fixed inset-0 z-[210] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => close(false)}
          dir="rtl"
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            className="toast-enter w-full max-w-sm rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${confirmReq.danger ? 'bg-red-100' : 'bg-indigo-100'}`}>
                <AlertTriangle className={`w-5 h-5 ${confirmReq.danger ? 'text-red-600' : 'text-indigo-600'}`} />
              </div>
              <div className="min-w-0">
                <h2 id="confirm-title" className="font-bold text-slate-900">{confirmReq.title || 'تأكيد'}</h2>
                <p className="text-sm text-slate-600 mt-1 leading-relaxed whitespace-pre-line">{confirmReq.message}</p>
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                ref={confirmBtnRef}
                type="button"
                onClick={() => close(true)}
                className={`flex-1 py-2.5 rounded-xl font-bold text-sm text-white transition-colors ${confirmReq.danger ? 'bg-red-600 hover:bg-red-700' : 'neon-btn'}`}
              >
                {confirmReq.confirmText || 'تأكيد'}
              </button>
              <button
                type="button"
                onClick={() => close(false)}
                className="flex-1 py-2.5 rounded-xl font-bold text-sm bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
              >
                {confirmReq.cancelText || 'إلغاء'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
