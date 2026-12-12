'use client';

import { useEffect } from 'react';

interface ErrorBoundaryProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function Error({ error, reset }: ErrorBoundaryProps) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <section className="rounded-lg border border-red-200 bg-white p-6 text-center dark:border-red-900 dark:bg-zinc-900">
      <h2 className="text-lg font-semibold text-red-600">読み込みに失敗しました</h2>
      <p className="mt-2 text-sm text-zinc-500">
        サーバーへのデータ取得でエラーが発生しました。
      </p>
      <p className="mt-2 text-xs text-zinc-400">{error.message}</p>
      <button
        type="button"
        onClick={reset}
        className="mt-4 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
      >
        再試行
      </button>
    </section>
  );
}
