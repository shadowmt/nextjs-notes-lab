'use client';

import { useState, useTransition, type FormEvent } from 'react';

import { loginAction, registerAction } from '../app/actions/authActions';

type AuthMode = 'login' | 'register';

interface AuthError {
  message: string;
  fieldErrors?: Record<string, string[]>;
}

export default function AuthForm() {
  const [mode, setMode] = useState<AuthMode>('login');
  const [error, setError] = useState<AuthError | null>(null);
  const [isPending, startTransition] = useTransition();

  // モード切替時は前回のエラー表示をクリアする。
  const switchMode = (next: AuthMode): void => {
    setMode(next);
    setError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const email = formData.get('email')?.toString() ?? '';
    const password = formData.get('password')?.toString() ?? '';

    startTransition(async () => {
      setError(null);
      try {
        const result =
          mode === 'login'
            ? await loginAction({ email, password })
            : await registerAction({
                email,
                password,
                name: formData.get('name')?.toString() ?? null,
              });
        // 成功時はサーバー側 redirect('/') が飛ぶため、通常ここには到達しない。
        if (result.ok) {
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
        {error && <p className="text-sm text-red-600">{error.message}</p>}
      </form>
    </section>
  );
}
