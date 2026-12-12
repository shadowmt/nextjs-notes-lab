'use client';

import { useEffect, useRef, useActionState } from 'react';

import { createNoteAction } from '../app/actions/noteActions';

type NoteFormState =
  | { status: 'idle' }
  | { status: 'success'; message: string }
  | { status: 'error'; message: string; fieldErrors?: Record<string, string[]> };

const INITIAL_STATE: NoteFormState = { status: 'idle' };

async function submitNoteForm(
  _previous: NoteFormState,
  formData: FormData,
): Promise<NoteFormState> {
  const result = await createNoteAction({
    title: formData.get('title')?.toString() ?? '',
    content: formData.get('content')?.toString(),
    tagName: formData.get('tagName')?.toString(),
  });
  if (result.ok) {
    return { status: 'success', message: 'ノートを作成しました' };
  }
  return { status: 'error', message: result.error.message, fieldErrors: result.error.fieldErrors };
}

export default function NoteForm() {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction, isPending] = useActionState(submitNoteForm, INITIAL_STATE);

  useEffect(() => {
    if (state.status === 'success') {
      formRef.current?.reset();
    }
  }, [state.status]);

  const fieldError = (name: string): string | undefined =>
    state.status === 'error' ? state.fieldErrors?.[name]?.[0] : undefined;

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
      <h2 className="text-lg font-semibold">新規作成</h2>
      <form action={formAction} ref={formRef} className="mt-4 space-y-3">
        <div>
          <input
            name="title"
            placeholder="タイトル（必須・100文字以内）"
            maxLength={100}
            required
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          {fieldError('title') && (
            <p className="mt-1 text-xs text-red-600">{fieldError('title')}</p>
          )}
        </div>
        <textarea
          name="content"
          placeholder="本文（任意）"
          rows={3}
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
        />
        <div>
          <input
            name="tagName"
            placeholder="タグ名（任意・存在すれば再利用）"
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          {fieldError('tagName') && (
            <p className="mt-1 text-xs text-red-600">{fieldError('tagName')}</p>
          )}
        </div>
        <button
          type="submit"
          disabled={isPending}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? '作成中…' : '作成'}
        </button>
        {state.status === 'success' && (
          <p className="text-sm text-emerald-600">{state.message}</p>
        )}
        {state.status === 'error' && (
          <p className="text-sm text-red-600">{state.message}</p>
        )}
      </form>
    </section>
  );
}
