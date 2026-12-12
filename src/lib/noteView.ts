/**
 * Server Component から Client Components へ受け渡すための直列化済みノートビュー型。
 * Prisma の include('tag') 結果は構造的にこの型に代入できる。
 */
export interface NoteView {
  id: number;
  title: string;
  content: string | null;
  isPinned: boolean;
  tagId: number | null;
  tag: TagView | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TagView {
  id: number;
  name: string;
}
