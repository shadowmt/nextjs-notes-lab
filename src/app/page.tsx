import { Suspense } from 'react';

import { connection } from 'next/server';

import { db } from '@/lib/prisma';

import {
  createNoteAction,
  deleteNoteAction,
  togglePinNoteAction,
} from './actions/noteActions';

function formatJst(date: Date): string {
  return date.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
}

async function NotesSection() {
  await connection();
  const fetchedNotes = await db.orm.public.Note
    .orderBy((n) => n.updatedAt.desc())
    .include('tag')
    .all();
  const notes = [...fetchedNotes].sort(
    (a, b) => Number(b.isPinned) - Number(a.isPinned),
  );

  async function handleTogglePin(formData: FormData) {
    'use server';
    await togglePinNoteAction(Number(formData.get('id')));
  }

  async function handleDeleteNote(formData: FormData) {
    'use server';
    await deleteNoteAction(Number(formData.get('id')));
  }

  return (
    <section>
      <h2 className="text-lg font-semibold">ノート一覧（{notes.length} 件）</h2>
      {notes.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-500">ノートがありません。</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {notes.map((note) => (
            <li
              key={note.id}
              className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {note.isPinned && <span aria-label="ピン留め中">📌 </span>}
                    {note.title}
                  </p>
                  {note.content && (
                    <p className="mt-1 line-clamp-3 text-sm text-zinc-500">
                      {note.content}
                    </p>
                  )}
                  <p className="mt-2 text-xs text-zinc-400">
                    {formatJst(note.updatedAt)}
                    {note.tag && (
                      <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 dark:bg-zinc-800">
                        #{note.tag.name}
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <form action={handleTogglePin}>
                    <input type="hidden" name="id" value={note.id} />
                    <button
                      type="submit"
                      className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                    >
                      {note.isPinned ? '解除' : 'ピン'}
                    </button>
                  </form>
                  <form action={handleDeleteNote}>
                    <input type="hidden" name="id" value={note.id} />
                    <button
                      type="submit"
                      className="rounded-md border border-red-300 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950"
                    >
                      削除
                    </button>
                  </form>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function TagsSection() {
  await connection();
  const tags = await db.orm.public.Tag.orderBy((t) => t.name.asc()).all();

  return (
    <section>
      <h2 className="text-lg font-semibold">タグ</h2>
      {tags.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-500">タグがありません。</p>
      ) : (
        <ul className="mt-3 flex flex-wrap gap-2">
          {tags.map((tag) => (
            <li
              key={tag.id}
              className="rounded-full bg-zinc-100 px-3 py-1 text-sm dark:bg-zinc-800"
            >
              #{tag.name}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function NotesPage() {
  async function handleCreateNote(formData: FormData) {
    'use server';
    await createNoteAction({
      title: formData.get('title')?.toString() ?? '',
      content: formData.get('content')?.toString(),
      tagName: formData.get('tagName')?.toString(),
    });
  }

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 space-y-10 px-6 py-12 text-zinc-900 dark:text-zinc-100">
      <header>
        <h1 className="text-2xl font-bold">ノート</h1>
      </header>

      <section className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <h2 className="text-lg font-semibold">新規作成</h2>
        <form action={handleCreateNote} className="mt-4 space-y-3">
          <input
            name="title"
            placeholder="タイトル（必須・100文字以内）"
            maxLength={100}
            required
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          <textarea
            name="content"
            placeholder="本文（任意）"
            rows={3}
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          <input
            name="tagName"
            placeholder="タグ名（任意・存在すれば再利用）"
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          <button
            type="submit"
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            作成
          </button>
        </form>
      </section>

      <Suspense
        fallback={<p className="text-sm text-zinc-500">ノート一覧を読み込み中…</p>}
      >
        <NotesSection />
      </Suspense>

      <Suspense
        fallback={<p className="text-sm text-zinc-500">タグを読み込み中…</p>}
      >
        <TagsSection />
      </Suspense>
    </main>
  );
}
