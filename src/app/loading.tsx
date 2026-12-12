export default function Loading() {
  return (
    <div className="space-y-3" aria-busy="true">
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="animate-pulse rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
        >
          <div className="h-4 w-2/3 rounded bg-zinc-200 dark:bg-zinc-800" />
          <div className="mt-3 h-3 w-full rounded bg-zinc-100 dark:bg-zinc-800/60" />
          <div className="mt-2 h-3 w-1/3 rounded bg-zinc-100 dark:bg-zinc-800/60" />
        </div>
      ))}
    </div>
  );
}
