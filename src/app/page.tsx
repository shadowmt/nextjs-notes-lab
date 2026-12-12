import { Suspense } from 'react';

import { connection } from 'next/server';

import NoteForm from '../components/NoteForm';
import NoteList from '../components/NoteList';
import { db } from '../lib/prisma';

import Loading from './loading';

async function NotesSection() {
  await connection();
  const fetchedNotes = await db.orm.public.Note
    .orderBy((n) => n.updatedAt.desc())
    .include('tag')
    .all();
  const notes = [...fetchedNotes].sort(
    (a, b) => Number(b.isPinned) - Number(a.isPinned),
  );
  const tags = await db.orm.public.Tag.orderBy((t) => t.name.asc()).all();

  return <NoteList notes={notes} tags={tags} />;
}

export default function NotesPage() {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 space-y-10 px-6 py-12 text-zinc-900 dark:text-zinc-100">
      <header>
        <h1 className="text-2xl font-bold">ノート</h1>
      </header>

      <NoteForm />

      <Suspense fallback={<Loading />}>
        <NotesSection />
      </Suspense>
    </main>
  );
}
