# LEARNING.md — Next.js 16 / Prisma ORM 8 実測ナレッジ

`nextjs-notes-lab` の Phase 2〜4 で、実際のスレッドビルド・テスト・実行によって確認した挙動のみを記録しています。推測・一般論は含みません。

---

## 1. Prisma ORM 8（contract ベース運用）

### 1.1 生成とマイグレーションのフロー（Prisma 7 以前との最大の違い）

| 操作 | Prisma 8 のコマンド | 実測結果 |
| --- | --- | --- |
| 型・クライアント生成 | `npx prisma contract emit` | `src/prisma/contract.d.ts` / `contract.json` が生成される（`prisma generate` は不使用） |
| マイグレーション計画 | `npx prisma migration plan --name init_notes` | `migrations/app/<UTCタイムスタンプ>_<name>/`（`migration.json` / `ops.json` / `migration.ts`）と `migrations/snapshots/<storageHash>/`、`migrations/app/refs/db.json` が生成 |
| 適用 | `npx prisma db migrate` | `refs/db.json` が自動進行し、`contract.json` のハッシュ（storageHash）と紐づく |
| 検証 | `npx prisma db verify` | スキーマと DB の実体の drifted 判定。初回適用後 `clean` を確認 |

- `contract.prisma` の先頭ディレクティブ（`// use prisma-8`）を消すと別モードで解釈されるため維持必須。
- スナップショット（`snapshots/<storageHash>/`）は「そのマイグレーション時点の契約」の不変履歴。**生成物ごとコミットする**のが前提の設計。
- 生成型（`contract.d.ts`）は ESLint に引っかかる（約 600 行の生成コード）。`eslint.config.mjs` で生成物とベンダディレクトリを ignore にする必要がある。

### 1.2 クエリ API で実際にハマった点

- **bool フィールドはソート不可（型レベルで拒否）**
  `orderBy((n) => n.isPinned.desc())` は型エラー。`orderByField` が受け付ける `OrderableFieldNames` から Boolean 型フィールドが除外されているため、実行前に TypeScript が弾く（実行時エラーではなく**ビルド失敗**として表面化する親切な仕様）。
  → 回避策：DB 側は `updatedAt.desc()` のみで並び、ピン留め優先は取得後の JS 安定ソート（V8 の `Array#sort` は安定）で実現。
  ```ts
  const notes = [...(await fetched.all())].sort(
    (a, b) => Number(b.isPinned) - Number(a.isPinned),
  );
  ```
- **`.all()` は AsyncIterable**。同期的な配列ではないため、`[...iterable]` では展開できず `await` または `for await` が必要。
- リレーション取得は `.include('tag')`。生成される型に `tag: { id; name; createdAt } | null` が構造的に現れ、UI 用の `NoteView` インターフェースへ型注釈なしで代入できた（幅狭変換がそのまま成立）。
- 日時まわりは `temporal.UpdatedAt` が更新時に自動設定。`createdAt` は `@default(now()) @onCreate(now())` で作成時のみ。アプリ側で手動代入する必要はゼロ（スモークテストで実測）。
- Server Action からの参照はモデルアクセサ `db.orm.public.<Model>`。`db` は `globalThis` 経由のシングルトン（`src/lib/prisma.ts`）から import させる。Next.js のホットリロードでコネクションが枯渇しないこと確認済み。

---

## 2. Next.js 16（App Router / cacheComponents / Partial Prerender）

### 2.1 `cacheComponents: true` と `force-dynamic` は併用不可

- `export const dynamic = 'force-dynamic'` を置くと **ビルドエラー**になる（キャッシュ制御はコンポーネント境界で行う設計に置き換わっている）。
- 動的データの取り扱いは「静的シェル + 動的ホール」の Partial Prerender（PPR）で行う：
  1. `page.tsx` 自体は静的（ビルド時にレンダリング）。
  2. DB アクセスのあるセクションを非同期関数コンポーネントにし、`await connection()`（`next/server`）で「リクエスト時までレンダリングを遅延」させる。
  3. それを `<Suspense fallback={...}>` で包む。
- `npm run build` の出力に `/ ... Partial Prerender` と出れば設計通り。`loading.tsx` はルート全体のフォールバックとして機能しつつ、`import Loading from './loading'` で Suspense の fallback に再利用できる（スケルトンの一元管理に有効）。

### 2.2 Server / Client の責務分離（Phase 4 で確立した形）

- `page.tsx`：`connection()` + Prisma 取得 + `<Suspense>` 配置のみ。**Server Actions のバインディング関数（旧 `handleTogglePin` 等）は不要になり削除**。
- 末端 Client Components（`src/components/` の 3 ファイルのみ `'use client'`）：
  - **送信フォーム（NoteForm）**：`useActionState(async (prev, formData) => ..., initial)`。第 3 戻り値 `isPending` でボタンを disable、成功時に `formRef.current?.reset()`。エラーは `fieldErrors[name]?.[0]` をフィールド直下に赤字表示。
  - **絞り込み（NoteList）**：`useMemo` でタイトル/本文の部分一致（小文字化）+ タグ ID 抽出。ローカル状態のみで API 往復なし。
  - **インライン編集（NoteItem）**：`useTransition` で `updateNoteAction` / `togglePinNoteAction` / `deleteNoteAction` を直接 `await`。Server Action が返す `ActionResult<T>` をそのまま UI 状態に写す。
- クライアントへ渡すデータは `src/lib/noteView.ts` の直列化可能ビュー型（`NoteView` / `TagView`）に寄せる。Prisma の返す型に依存した props にしないことで、クエリ変更と UI の結合を切る。

### 2.3 error.tsx の挙動

- `'use client'` が必須。props は `{ error, reset }` で、`reset()` で再取得（Server Component の再レンダリング）を発火。
- `page.tsx` 内の `<Suspense>` の外側に落ちるため、ルートに配置しておけばデータ取得系の失敗はこのバウンダリが回収する。

---

## 3. TDD × `ActionResult<T>` で得られたもの

- 共通結果型を 1 箇所に固定したことで、テストは「例外の型」ではなく**戻り値の構造**をアサートできる。Server Action の単体テストは Prisma シングルトンと `next/cache` を `vi.mock` するだけで済み、レンダリング不要だった。
- **TDD が実際の設計不一致を検出した例**：当初 `deleteNoteAction` の ID バリデーション失敗時だけ `fieldErrors.id` を返しておらず、テスト失敗として顕在化 → `noteIdSchema` / `updateNoteSchema` に統合して統一。修正前に気づけたのは「異常系を先に書く」流程の効果そのもの。
- `ActionResult` は例外スローと異なり Client Component で直接扱える（throw すると error.tsx に流れ、フォームのエラー表示が全消去になる）。**フォーム系は戻り値、リカバリ不能系は throw** という住み分けが実務的。

---

## 4. Nuxt.js との設計マッピング（実装 experience 比較）

| 観点 | Nuxt.js（Vue 3） | Next.js 16（本リポジトリ） |
| --- | --- | --- |
| 初期データ | `useFetch` / `useAsyncData`（SSR でも CSR でも走らせる同型設計） | Server Component から直接 `await`（クライアントにフェッチレイヤーを作らない） |
| API 層 | Nitro server routes が仲介（REST 相当を自分で置く） | Server Actions が RPC 相当。**HTTP API を設計しない** |
| 更新後の反映 | `refresh()` / `clearNuxtData()` を呼び手が意識 | `revalidatePath('/')` 1 発。ただし「どのセクションが再取得されるか」は Suspense 境界任せで暗黙 |
| クライアント状態 | 全 Component がクライアント寄り。Islands 相当は `<ClientOnly>` | `'use client'` の宣言が必須。**境界を置いた瞬間に props は直列化必須**（Date は OK、関数は NG） |
| ローディング | `loading.vue` / NuxtLoadingIndicator | `loading.tsx` + `<Suspense>`（セクション単位で細粒度にできる） |
| エラー | `error.vue`（アプリ全体）+ `<NuxtErrorBoundary>` | ルート `error.tsx`（セグメント単位）。`NuxtErrorBoundary` の後発相当が App Router の error.tsx |
| ISR / キャッシュ | route rules（`swr` / `isr`）をルート単位で設定 | cacheComponents + PPR で**コンポーネント単位**。ルート単位の設定が廃止傾向 |
| bool ソート等の ORM 制約 | （Prisma 5 系では実行時エラー、Query Compiler 側で検出） | 型レベルでビルド前に弾かれる（1.2 参照） |

**所感**：Nuxt の「どこから叩いても同じ API」は柔軟だが反映制御呼び出し手責務。Next 16 の RSC + Server Actions は「データフローはサーバーから単方向」を強制する代償に、状態同期コードがほぼ消える。一方 PPR 構成では静的シェルの構成を誤るとビルドが通らない（`force-dynamic` 併用不可など）、ビルド時に制約が表面化するのは Prisma 8 の型レベル制約と同思想（実行時 → ビルド前/型前）で、両フレームワークが同じ方向に動いていると感じた。

---

## 5. 検証コマンド一覧（再現手順）

```bash
# 事前: podman compose up -d（PostgreSQL 18）
npx prisma contract emit
npx prisma migration plan --name init_notes
npx prisma db migrate
npx prisma db verify
npx vitest run        # Server Actions の TDD（src/app/actions/__tests__/）
npx tsc --noEmit
npm run lint
npm run build         # / が Partial Prerender で出力されること
npm run start         # http://localhost:3000
```
