import { Suspense } from 'react';

import type { Metadata } from 'next';

import AuthForm from '../../components/AuthForm';

export const metadata: Metadata = {
  title: 'ログイン',
};

// 確認結果のバナー。searchParams の生値をそのまま描画せず、ホワイトリストに
// 該当する時のみ固定文面を出す（URL を叩いて任意の文章を出せるようにしない）。
const VERIFICATION_BANNERS = {
  verified: 'メールアドレスを確認しました。ログインしてください。',
  invalid: '確認リンクは無効か、有効期限切れです。再度登録し直すか、時間を置いてお試しください。',
} as const;

interface VerificationBannerProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

// 未ログインでも開ける画面のため、データ取得・セッション検証は行わない。
// searchParams は URL ごとのデータなので App Shell（共有プリフェッチ）側で await せず、
// この子コンポーネントの中だけで読んでサスペンドした領域に流し込む。
async function VerificationBanner({ searchParams }: VerificationBannerProps) {
  const verification = (await searchParams).verification;
  const isVerifiedBanner = verification === 'verified';
  const banner =
    verification === 'verified' || verification === 'invalid'
      ? VERIFICATION_BANNERS[verification]
      : null;

  if (banner === null) {
    return null;
  }

  return (
    <p
      className={`rounded-md border px-4 py-3 text-sm ${
        isVerifiedBanner
          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
          : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200'
      }`}
    >
      {banner}
    </p>
  );
}

export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 space-y-10 px-6 py-12 text-zinc-900 dark:text-zinc-100">
      <header>
        <h1 className="text-2xl font-bold">ログイン</h1>
      </header>

      <Suspense fallback={null}>
        <VerificationBanner searchParams={searchParams} />
      </Suspense>

      <AuthForm />
    </main>
  );
}
