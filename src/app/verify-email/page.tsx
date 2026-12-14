import { Suspense } from 'react';

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { verifyEmailAction } from '../actions/authActions';

export const metadata: Metadata = {
  title: 'メールアドレスの確認',
};

interface VerifyEmailFormProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

// submit ボタンと同じ高さ・パディングの muted な箱を描き、実フォームが
// ストリーミングで流れ込んでもレイアウトがずれないようにする。
function VerifyEmailFormFallback() {
  return (
    <div
      aria-busy="true"
      className="mt-4 animate-pulse rounded-md bg-zinc-200 px-4 py-2 dark:bg-zinc-800"
    >
      <div className="h-5 w-40 rounded bg-zinc-300 dark:bg-zinc-700" />
    </div>
  );
}

// トークンは searchParams（URL ごとのデータ）なので、App Shell に残す見出し・説明文の
// 側では await しない。フォームはこの子の中だけで読み、サスペンドして流し込む。
async function VerifyEmailForm({ searchParams }: VerifyEmailFormProps) {
  const token = (await searchParams).token;
  // トークン無し（・配列）は確認しようがないので、失敗理由を偽装せず /login へ戻す。
  if (typeof token !== 'string' || token === '') {
    redirect('/login');
  }

  return (
    <form action={verifyEmailAction} className="mt-4">
      <input type="hidden" name="token" value={token} />
      <button
        type="submit"
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
      >
        メールアドレスを確認する
      </button>
    </form>
  );
}

/**
 * メール確認の中間ページ（Server Component）。
 *
 * GET の描画では確認を完了させない。確認 URL はメールクライアントのプレビューや
 * プレフェッチでもアクセスされるため、ここで DB を触ると「開いただけで確認済み」に
 * なり、単一使用トークンの意味がなくなる。確認はボタン（＝ POST の Server Action）で
 * 実行し、結果は /login のバナーで伝える。
 * トークン文字列は画面に一切表示しない（hidden input にのみ載せる）。
 */
export default function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 space-y-10 px-6 py-12 text-zinc-900 dark:text-zinc-100">
      <header>
        <h1 className="text-2xl font-bold">メールアドレスの確認</h1>
      </header>

      <section className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <p className="text-sm leading-relaxed">
          下記ボタンを押すと、このメールアドレスの確認が完了します。確認後にログインできます。
        </p>
        <Suspense fallback={<VerifyEmailFormFallback />}>
          <VerifyEmailForm searchParams={searchParams} />
        </Suspense>
      </section>
    </main>
  );
}
