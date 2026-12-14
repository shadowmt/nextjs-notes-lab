import { Suspense } from 'react';

import { connection } from 'next/server';

import NoteForm from '../components/NoteForm';
import NoteList from '../components/NoteList';
import { db } from '../lib/prisma';
import { verifySession } from '../lib/session';

import { logoutAction } from './actions/authActions';
import Loading from './loading';

interface NotesSectionProps {
  userId: number;
}

async function NotesSection({ userId }: NotesSectionProps) {
  await connection();
  const fetchedNotes = await db.orm.public.Note
    .where({ authorId: userId })
    .orderBy((n) => n.updatedAt.desc())
    .include('tag')
    .all();
  const notes = [...fetchedNotes].sort(
    (a, b) => Number(b.isPinned) - Number(a.isPinned),
  );
  const tags = await db.orm.public.Tag
    .where({ authorId: userId })
    .orderBy((t) => t.name.asc())
    .all();

  return <NoteList notes={notes} tags={tags} />;
}

export default async function NotesPage() {
  const session = await verifySession();

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 space-y-10 px-6 py-12 text-zinc-900 dark:text-zinc-100">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">ノート</h1>
        <div className="flex items-center gap-3">
          <span className="text-sm text-zinc-500">{session.email}</span>
          <form action={logoutAction}>
            <button
              type="submit"
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              ログアウト
            </button>
          </form>
        </div>
      </header>

      <NoteForm />

      <Suspense fallback={<Loading />}>
        <NotesSection userId={session.userId} />
      </Suspense>
    </main>
  );
}
