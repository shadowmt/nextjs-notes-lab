'use client';

import { useState, useTransition, type FormEvent } from 'react';

import {
  loginAction,
  registerAction,
  resendVerificationAction,
} from '../app/actions/authActions';

type AuthMode = 'login' | 'register';

interface AuthError {
  message: string;
  fieldErrors?: Record<string, string[]>;
}

// 登録成功の案内は固定文面のみクライアント側に出す。応答には成功メッセージを
// 載せない（どの分岐でも同一応答にするため、文面は経路と無関係なここで出す）。
const REGISTER_SUCCESS_NOTICE =
  '確認メールを送信しました。メール内のリンクから確認を完了するとログインできます。';

// 再送の案内も 1 種の固定文面のみ。未知メールでも確認済みでもレート制限超過でも
// 同じ文面を出す（違いを出した瞬間、それがアカウント状態の漏えいになる）。
const RESEND_NOTICE =
  '入力されたアドレスへの確認メール送信を手配しました。届かない場合は、未登録か有効期限切れの可能性があります。';

export default function AuthForm() {
  const [mode, setMode] = useState<AuthMode>('login');
  const [error, setError] = useState<AuthError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // モード切替時は前回のエラー・通知表示をクリアする。
  const switchMode = (next: AuthMode): void => {
    setMode(next);
    setError(null);
    setNotice(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const email = formData.get('email')?.toString() ?? '';
    const password = formData.get('password')?.toString() ?? '';
    // インテントは FormData ではなく「クリックされた submit ボタン」が運ぶ。
    // HTML 仕様上 `new FormData(form)` は押下された submit ボタンの name/value を
    // 含まない（含めるには `new FormData(form, submitter)` と submitter を渡す必要が
    // ある）。そのため formData.get('intent') は常に null で、再送は必ずログイン分岐に
    // 落ちていた。ここでは SubmitEvent の submitter（押された要素そのもの）の
    // name/value を見て判別する。submitter が無い場合（フィールドで Enter 送信など）
    // は従来のログイン／新規登録分岐にそのまま落とす。
    const submitter =
      event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
    const isResend =
      mode === 'login' &&
      submitter instanceof HTMLElement &&
      submitter.getAttribute('name') === 'intent' &&
      submitter.getAttribute('value') === 'resend';

    startTransition(async () => {
      setError(null);
      setNotice(null);
      try {
        if (isResend) {
          const result = await resendVerificationAction(formData);
          if (result.ok) {
            setNotice(RESEND_NOTICE);
            return;
          }
          setError({ message: result.error.message, fieldErrors: result.error.fieldErrors });
          return;
        }
        const result =
          mode === 'login'
            ? await loginAction({ email, password })
            : await registerAction({
                email,
                password,
                name: formData.get('name')?.toString() ?? null,
              });
        if (result.ok) {
          // ログイン成功時はサーバー側 redirect('/') が飛ぶため通常ここには到達しない。
          // 登録は redirect しない（確認メール待ち）ので、ここで固定の成功案内を出す。
          if (mode === 'register') {
            setNotice(REGISTER_SUCCESS_NOTICE);
          }
          return;
        }
        setError({ message: result.error.message, fieldErrors: result.error.fieldErrors });
      } catch {
        // ActionResult にならなかった例外（転送失敗・Action の想定外障害）をここで拾い、
        // 画面に出さず沈黙する状態を作らない。
        setError({ message: '送信に失敗しました。時間をおいて再度お試しください。' });
      }
    });
  };

  const fieldError = (name: string): string | undefined => error?.fieldErrors?.[name]?.[0];

  const toggleClass = (active: boolean): string =>
    `rounded-md px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60 ${
      active
        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
        : 'border border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
    }`;

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex gap-2">
        <button type="button" onClick={() => switchMode('login')} disabled={isPending} className={toggleClass(mode === 'login')}>
          ログイン
        </button>
        <button type="button" onClick={() => switchMode('register')} disabled={isPending} className={toggleClass(mode === 'register')}>
          新規登録
        </button>
      </div>
      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <div>
          <input
            name="email"
            type="email"
            placeholder="メールアドレス（必須）"
            autoComplete="email"
            required
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          {fieldError('email') && <p className="mt-1 text-xs text-red-600">{fieldError('email')}</p>}
        </div>
        <div>
          <input
            name="password"
            type="password"
            placeholder={mode === 'login' ? 'パスワード（必須）' : 'パスワード（必須・8文字以上）'}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          {fieldError('password') && (
            <p className="mt-1 text-xs text-red-600">{fieldError('password')}</p>
          )}
        </div>
        {mode === 'register' && (
          <div>
            <input
              name="name"
              placeholder="名前（任意）"
              autoComplete="name"
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
            />
            {fieldError('name') && <p className="mt-1 text-xs text-red-600">{fieldError('name')}</p>}
          </div>
        )}
        <button
          type="submit"
          disabled={isPending}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending
            ? mode === 'login'
              ? 'ログイン中…'
              : '登録中…'
            : mode === 'login'
              ? 'ログイン'
              : '新規登録'}
        </button>
        {mode === 'login' && (
          <div>
            <button
              type="submit"
              name="intent"
              value="resend"
              formNoValidate
              disabled={isPending}
              className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              確認メールを再送する
            </button>
          </div>
        )}
        {notice && (
          <p className="text-sm text-emerald-700 dark:text-emerald-400">{notice}</p>
        )}
        {error && <p className="text-sm text-red-600">{error.message}</p>}
      </form>
    </section>
  );
}
