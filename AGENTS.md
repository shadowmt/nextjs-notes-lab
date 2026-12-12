# AGENTS.md

本リポジトリにおける AI エージェント向けの設計方針およびコーディング規約です。
本プロジェクトは **Next.js 16（App Router）** および **Prisma ORM 8（RC）** を採用しています。Prisma 7 以前の旧仕様と混同せず、以下のルールを厳守してください。

---

## 1. プロジェクト概要とアーキテクチャ方針

* **目的:** Next.js（App Router）と Prisma ORM 8 を用いたフルスタック Web アプリケーション設計の検証。
* **基本原則:**
  * データベース操作はすべてサーバーサイド（Server Components / Server Actions / `src/lib/`）から Prisma ORM 8 クライアント経由で実行すること。
  * Client Components（`'use client'`）から DB クライアントやサーバー専用モジュールを直接 import しないこと。
  * データベースは PostgreSQL を使用し、接続情報は `.env` の `DATABASE_URL` および `prisma.config.ts` から読み込むこと。

---

## 2. TypeScript コーディング規約

* **型安全性の徹底（`any` 禁止）:**
  * `any` 型および `@ts-ignore` / `@ts-expect-error` の使用を禁止する。
  * 型が不明な外部入力やエラーオブジェクトには `unknown` を使用し、型ガードまたは Zod スキーマで検証・絞り込みを行うこと。
  * 型アサーション（`as`）は最小限に留め、やむを得ず使用する場合は理由をコメントで明記すること。
* **Prisma 生成型の活用:**
  * データベースモデルの型は手動で重複定義せず、Prisma 8 が `contract emit` で生成する型をそのまま利用すること。
  * 関数の引数および戻り値（特に Server Actions やデータアクセス関数）には明示的な型注釈を付与すること。

---

## 3. Prisma ORM 8 設計・運用規約（重要）

本プロジェクトは Prisma ORM 8 を使用しているため、旧バージョン（Prisma 5〜7）の `schema.prisma` や `prisma generate` とは仕様が異なる点に注意すること。

* **スキーマ定義（`src/prisma/contract.prisma`）:**
  * スキーマファイルは `src/prisma/contract.prisma` で管理し、先頭の `// use prisma-8` ディレクティブを維持すること。
  * 日時フィールドの定義は既存の `contract.prisma` の記法（`createdAt DateTime @default(now()) @onCreate(now())` および `updatedAt temporal.UpdatedAt`）に準拠すること。
* **コード生成とマイグレーションコマンド:**
  * スキーマ変更後は必ず `npx prisma contract emit` を実行してクライアントコード・型定義を生成すること（旧 `prisma generate` は使用しない）。
  * マイグレーション作成・適用は以下の Prisma 8 コマンドを使用すること：
    * 計画作成：`npx prisma migration plan --name <migration_name>`
    * 適用：`npx prisma db migrate`
    * 検証：`npx prisma db verify`
* **クライアントのシングルトン管理:**
  * 開発環境（ホットリロード）での DB コネクション枯渇を防ぐため、`src/lib/prisma.ts` に `globalThis` を用いたシングルトンインスタンスを定義し、必ずそこから import すること。

---

## 4. Next.js（App Router）設計規約

* **Server Components ファースト:**
  * コンポーネントはデフォルトで **Server Component** として作成すること。
  * `'use client'` は、`useState` / `useEffect` / ブラウザイベント（`onClick`, `onChange` 等）が必要な**末端の UI コンポーネントのみ**に付与すること。`page.tsx` や `layout.tsx` 自体に `'use client'` を付けないこと。
* **データ取得と更新（Server Actions）:**
  * 初期データの取得は Server Component 内の `async/await` で Prisma 経由で行うこと。
  * データ更新（作成・更新・削除）は `src/app/actions/` 配下に `'use server'` を宣言した **Server Actions** として実装すること。
  * Server Actions でデータを変更した際は、必ず `revalidatePath('/')` 等を呼び出してキャッシュを適切に再検証すること。
* **バリデーションとエラーハンドリング:**
  * Server Actions が受け取るフォーム入力やパラメータは、必ず **Zod** でサーバーサイドバリデーションを行うこと。
  * Server Actions は例外をスローして画面をクラッシュさせるのではなく、成功・失敗・バリデーションエラーを表現する統一された結果型（例：`ActionResult<T>`）を返すこと。
  * 予期せぬエラーや読み込み遅延に備え、`loading.tsx` と `error.tsx` を適切に配置すること。

---

## 5. ディレクトリ・命名規則

```text
src/
├── prisma/
│   └── contract.prisma  # Prisma 8 スキーマ定義
├── app/                 # ルーティング・レイアウト・Server Actions
│   ├── actions/         # Server Actions（末尾は Actions.ts）
│   ├── layout.tsx
│   ├── page.tsx
│   ├── loading.tsx
│   └── error.tsx
├── components/          # UI コンポーネント（PascalCase.tsx）
└── lib/                 # Prismaシングルトン・共通ロジック（camelCase.ts）
```

---

## 6. 完了条件（エージェントへの指示）

コードの生成・変更を行った際は、以下を確認したうえで完了とすること。

1. `npx prisma contract emit` がエラーなく完了すること。
2. TypeScript の型エラーが発生していないこと（`npx tsc --noEmit` が通ること）。
3. ESLint の警告・エラーが残っていないこと（`npm run lint` が通ること）。
4. `TASKS.md` の該当するチェックボックスを更新すること。

## 7. テスト規約（Server Actions への TDD 適用）

* `src/app/actions/` 配下の Server Actions およびバリデーションロジックを実装する際は、**テスト駆動開発（TDD：Red → Green → Refactor）** で進めること。
* テストフレームワークには **Vitest** を使用し、`src/app/actions/__tests__/` にテストファイルを配置すること。
* 正常系（作成・更新・ピン留め・削除・`revalidatePath` 呼び出し）および異常系（タイトル空文字・文字数超過などの Zod バリデーションエラー）のテストを先に作成して失敗を確認してから、本実装を行うこと。
* テストの実行コマンドは `npx vitest run` とし、完了条件（`tsc` / `lint`）に加えてテストがすべてパスすることを必須とする。


<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
