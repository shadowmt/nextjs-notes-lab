'use client';

import { useState, useTransition } from 'react';

import {
  deleteNoteAction,
  togglePinNoteAction,
  updateNoteAction,
} from '../app/actions/noteActions';
import type { NoteView } from '../lib/noteView';

interface NoteItemProps {
  note: NoteView;
}

interface EditErrorState {
  message: string;
  fieldErrors?: Record<string, string[]>;
}

function formatJst(date: Date): string {
  return date.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
}

export default function NoteItem({ note }: NoteItemProps) {
  const [isPending, startTransition] = useTransition();
  const [isEditing, setIsEditing] = useState(false);
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content ?? '');
  const [tagName, setTagName] = useState(note.tag?.name ?? '');
  const [editError, setEditError] = useState<EditErrorState | null>(null);
  // ピン/削除など編集以外の操作の失敗（未認証・NOTE_NOT_FOUND）を画面に出す。
  const [actionError, setActionError] = useState<string | null>(null);

  function startEditing() {
    setTitle(note.title);
    setContent(note.content ?? '');
    setTagName(note.tag?.name ?? '');
    setEditError(null);
    setIsEditing(true);
  }

  function cancelEditing() {
    setIsEditing(false);
    setEditError(null);
  }

  function handleSave() {
    startTransition(async () => {
      const result = await updateNoteAction({
        id: note.id,
        title,
        content,
        tagName,
      });
      if (result.ok) {
        setIsEditing(false);
        setEditError(null);
      } else {
        setEditError(result.error);
      }
    });
  }

  function handleTogglePin() {
    startTransition(async () => {
      setActionError(null);
      const result = await togglePinNoteAction(note.id);
      if (!result.ok) {
        setActionError(result.error.message);
      }
    });
  }

  function handleDelete() {
    startTransition(async () => {
      setActionError(null);
      const result = await deleteNoteAction(note.id);
      if (!result.ok) {
        setActionError(result.error.message);
      }
    });
  }

  if (isEditing) {
    return (
      <li className="rounded-lg border border-blue-300 bg-white p-4 dark:border-blue-800 dark:bg-zinc-900">
        <div className="space-y-3">
          <div>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={100}
              placeholder="タイトル（必須・100文字以内）"
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
            />
            {editError?.fieldErrors?.title && (
              <p className="mt-1 text-xs text-red-600">{editError.fieldErrors.title[0]}</p>
            )}
          </div>
          <textarea
            value={content}
            onChange={(event) => setContent(event.target.value)}
            rows={3}
            placeholder="本文（任意）"
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          <div>
            <input
              value={tagName}
              onChange={(event) => setTagName(event.target.value)}
              placeholder="タグ名（任意・存在すれば再利用）"
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
            />
            {editError?.fieldErrors?.tagName && (
              <p className="mt-1 text-xs text-red-600">{editError.fieldErrors.tagName[0]}</p>
            )}
          </div>
          {editError && (
            <p className="text-sm text-red-600">{editError.message}</p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={isPending}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isPending ? '保存中…' : '保存'}
            </button>
            <button
              type="button"
              onClick={cancelEditing}
              disabled={isPending}
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              キャンセル
            </button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <li className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate font-medium">
            {note.isPinned && <span aria-label="ピン留め中">📌 </span>}
            {note.title}
          </p>
          {note.content && (
            <p className="mt-1 line-clamp-3 text-sm text-zinc-500">{note.content}</p>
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
          <button
            type="button"
            onClick={startEditing}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            編集
          </button>
          <button
            type="button"
            onClick={handleTogglePin}
            disabled={isPending}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            {note.isPinned ? '解除' : 'ピン'}
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={isPending}
            className="rounded-md border border-red-300 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-60 dark:border-red-900 dark:hover:bg-red-950"
          >
            削除
          </button>
        </div>
      </div>
      {actionError && (
        <p className="mt-3 text-sm text-red-600">
          {actionError}
          <a href="/login" className="ml-2 underline hover:text-red-800">
            再度ログインする
          </a>
        </p>
      )}
    </li>
  );
}
