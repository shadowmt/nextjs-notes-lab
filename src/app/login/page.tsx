import type { Metadata } from 'next';

import AuthForm from '../../components/AuthForm';

export const metadata: Metadata = {
  title: 'ログイン',
};

export default function LoginPage() {
  // 未ログインでも開ける画面のため、データ取得・セッション検証は行わない。
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 space-y-10 px-6 py-12 text-zinc-900 dark:text-zinc-100">
      <header>
        <h1 className="text-2xl font-bold">ログイン</h1>
      </header>

      <AuthForm />
    </main>
  );
}
