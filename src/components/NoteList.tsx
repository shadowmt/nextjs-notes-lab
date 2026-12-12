'use client';

import { useMemo, useState } from 'react';

import type { NoteView, TagView } from '../lib/noteView';

import NoteItem from './NoteItem';

interface NoteListProps {
  notes: NoteView[];
  tags: TagView[];
}

const ALL_TAGS = 'all';

export default function NoteList({ notes, tags }: NoteListProps) {
  const [keyword, setKeyword] = useState('');
  const [tagFilter, setTagFilter] = useState<string>(ALL_TAGS);

  const filtered = useMemo(() => {
    const normalizedKeyword = keyword.trim().toLowerCase();
    return notes.filter((note) => {
      const matchesKeyword =
        normalizedKeyword === '' ||
        note.title.toLowerCase().includes(normalizedKeyword) ||
        (note.content?.toLowerCase().includes(normalizedKeyword) ?? false);
      const matchesTag =
        tagFilter === ALL_TAGS ||
        (tagFilter !== '' && note.tagId === Number(tagFilter));
      return matchesKeyword && matchesTag;
    });
  }, [notes, keyword, tagFilter]);

  return (
    <section>
      <h2 className="text-lg font-semibold">
        ノート一覧（{filtered.length} / {notes.length} 件）
      </h2>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="キーワードで絞り込み（タイトル・本文）"
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
        />
        <select
          value={tagFilter}
          onChange={(event) => setTagFilter(event.target.value)}
          className="rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
        >
          <option value={ALL_TAGS}>すべてのタグ</option>
          {tags.map((tag) => (
            <option key={tag.id} value={String(tag.id)}>
              #{tag.name}
            </option>
          ))}
        </select>
      </div>
      {filtered.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-500">
          {notes.length === 0 ? 'ノートがありません。' : '条件に一致するノートがありません。'}
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {filtered.map((note) => (
            <NoteItem key={note.id} note={note} />
          ))}
        </ul>
      )}
    </section>
  );
}
