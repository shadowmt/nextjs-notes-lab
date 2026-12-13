# 構築記録・設計判断ログ（TASKS.md）

本ドキュメントは、`nextjs-notes-lab` の構築フェーズ、データベーススキーマ設計（Prisma ORM 8）、および開発過程で行った設計判断の根拠を記録したものです。

---

## 1. データベース設計（`src/prisma/contract.prisma`）

ノート管理アプリとして、カテゴリ/タグ付け（1対多または多対多リレーション）を含む以下のモデル構成を目標とします。

### モデル概要
* **Note（ノート）**
  * `id`: Int（主キー・自動採番）
  * `title`: String（タイトル・必須）
  * `content`: String?（本文）
  * `isPinned`: Boolean（ピン留めフラグ・デフォルト `false`）
  * `tagId`: Int?（外部キー・任意）
  * `authorId`: Int（外部キー・筆者）
  * `createdAt`: `DateTime @default(now()) @onCreate(now())`
  * `updatedAt`: `temporal.UpdatedAt`
* **Tag（タグ）**
  * `id`: Int（主キー・自動採番）
  * `name`: String（タグ名・ユニーク）
  * `notes`: `Note[]`
* **User（ユーザー）**
  * `id`: Int（主キー・自動採番）
  * `email`: String（ユニーク）
  * `passwordHash`: String（bcrypt ハッシュ）
  * `name`: String?（表示名・任意）
  * `notes`: `Note[]`

---

## 2. フェーズ別構築記録

### Phase 1: プロジェクト初期化と基盤構築
* [x] `create-next-app` による環境構築（Next.js 16 / App Router / TypeScript / Tailwind CSS / `src/` 構成）
* [x] Prisma ORM 8（`prisma orm init`）による PostgreSQL 構成および `prisma.config.ts` の初期化
* [x] `AGENTS.md` / `TASKS.md` / `README.md` の初期構成作成

### Phase 2: 開発用 DB と Prisma 8 スキーマ・クライアント構築
* [x] ローカル開発用 `compose.yml`（PostgreSQL 18）の作成と起動確認
* [x] `src/prisma/contract.prisma` への `Note` / `Tag` モデル定義
* [x] `npx prisma contract emit` によるクライアントコード生成と `src/lib/prisma.ts`（シングルトン）の実装
* [x] `npx prisma migration plan` および `npx prisma db migrate` による初期マイグレーション適用

### Phase 3: Server Components ＋ Server Actions による基本 CRUD
* [x] `src/app/page.tsx`（Server Component）でのノート一覧・タグ一覧の取得（`include` によるリレーション取得）
* [x] `src/app/actions/noteActions.ts`（Server Actions）による作成・更新・ピン留め切替・削除の実装
* [x] Zod を用いたサーバーサイドバリデーションの組み込み
* [x] `revalidatePath('/')` によるデータ更新後のキャッシュ再検証と画面反映の確認

### Phase 4: Client Components の分離と UX 改善
* [x] `src/components/NoteForm.tsx`（`'use client'`）の切り出しと送信状態制御
* [x] `src/components/NoteList.tsx` / `NoteItem.tsx`（`'use client'`）によるキーワード・タグ絞り込み、インライン編集の実装
* [x] `loading.tsx`（ストリーミング UI）および `error.tsx`（エラーバウンダリ）の配置
* [x] 実検証を通じて得た知見・Nuxt 比較メモの `LEARNING.md` への反映

### Phase 5: 品質チェックの自動化
* [x] `npm test` による Vitest 実行コマンドの追加
* [x] Husky の pre-commit フックで lint とテストを実行
* [x] GitHub Actions の push workflow で lint とテストを実行
* [x] npm audit で検出された `tar` の高 severity 脆弱性を依存 override で修正（上流の依存指定が修正されるまでの暫定対応）
* [x] Vitest 設定を `vitest.config.mts` に変更し、Vite の設定ローダー互換性警告を解消
* [x] npm と GitHub Actions の週次更新を Dependabot で提案
* [x] push と pull request で Prisma contract emit、TypeScript、ESLint、Vitest を検証
* [x] 開発 DB の認証情報を `.env` に分離し、認証情報なしで動く GitHub CI を構成
* [x] CI の push 対象を `main` に限定し、PR 内の古い実行をキャンセルして重複チェックを抑制

### Phase 6: 認証基盤（自前署名 Cookie セッション）
* [x] `contract.prisma` へ `User` モデルと `Note.author` / `Note.authorId`（`@@index([authorId])`）を追加
* [x] `npx prisma contract emit` → `npx prisma migration plan --name add_user_auth` → `npx prisma db migrate` → `npx prisma db verify` での DB 反映
* [x] `src/lib/session.ts` で `jose`（HS256）＋ `next/headers` の `cookies()` を用いた `createSession` / `deleteSession` / `verifySession` を実装（`React.cache` で同一リクエスト内の検証を 1 回に集約）
* [x] `src/app/actions/authActions.ts` に `registerAction` / `loginAction` / `logoutAction` を Zod + bcryptjs で実装
* [x] `src/app/actions/__tests__/authActions.test.ts` を TDD で追加（登録・ログイン・ログアウトの正常系とバリデーション異常系）
* [x] `src/app/login/page.tsx`（Server Component）＋ `src/components/AuthForm.tsx`（末端のみ `'use client'`）でログイン / 新規登録の切り替えフォームを作成
* [x] `src/proxy.ts` でセッション Cookie 不在のリクエストを `/login` へリダイレクト（`_next`・静的アセットは除外）
* [x] `createNoteAction` を `verifySession()` による筆記者解決に合わせ、既存テストを `authorId` 込みの期待値へ修正
* [x] NOT NULL 列 `authorId` の追加は既存行があると `23502`（not-null violation）で失敗することを実測（開発 DB の既存ノートを削除してから適用した）
* [x] TypeScript チェック前に `next typegen` でルート型を生成し、クリーン環境での `LayoutProps` エラーを修正
* [x] TypeScript 6.0.3 単独に更新し、TypeScript 7 との併用を解消
* [x] Tailwind CSS と `@tailwindcss/turbopack` の更新を同時提案する Dependabot グループを設定
* [x] Node.js 24 と互換な `@types/node` 24 系、および lint 対応済みの TypeScript 6 を維持するため、未対応のメジャー更新を一時抑制

---

## 3. 主要な設計判断と根拠

### 判断 1: Prisma ORM 8（`contract.prisma`）を採用した理由
* **背景:** 最新バージョンの Prisma ORM 8 では、設定ファイル（`prisma.config.ts`）と契約ベースのスキーマ管理（`contract.prisma` / `prisma contract emit`）へとアーキテクチャが刷新されている。
* **決定:** 旧来の Prisma 7 ではなく Prisma 8 を採用し、新しいマイグレーションフロー（`migration plan` → `db migrate`）と型生成の仕組みを検証対象とした。

### 判断 2: Server Actions ＋ `revalidatePath` による状態同期
* **背景:** クライアント側で独自に状態キャッシュを持つと、DB との整合性管理が複雑化する。
* **決定:** すべての更新系処理を Server Actions に集約し、`revalidatePath('/')` で Server Component 側のデータ取得を再実行させるシンプルな単方向データフローを採用した。

### 判断 3: ライブラリ非依存の署名 Cookie セッションを採用した理由
* **背景:** Next.js 16 の App Router で認証を入れるにあたり、認証ライブラリは設定面が大きく、Server Components / Server Actions との境界（どこで検証しどこで遮断するか）を見えにくくする。
* **決定:** `jose` による HS256 署名 JWT を `httpOnly` / `sameSite: 'lax'` の Cookie に入れる自前セッションとした。検証は `src/lib/session.ts` の `verifySession()` に一本化し、`React.cache` で同一リクエスト内の再検証を 1 回に抑えた。認証画面への回りは `src/proxy.ts` が Cookie の**有無**だけを見てリダイレクトする軽量ガードに留め、実効的な権限判定は Server Action 側の `verifySession()` に置いた（Next.js 公式が「Proxy だけに依存せず、各 Server Function 内で検証せよ」と明示しているため）。
* **運用上の注意:** `redirect()` は `NEXT_REDIRECT` 例外を投げるため、Server Action 内で try/catch に巻き込むとリダイレクトが握り潰される。`verifySession()` の呼び出しと成功時の `redirect()` は try/catch の外に配置する規則とした。
* **残課題:**
  * proxy は Cookie の存在のみを確認するため、不正な値の Cookie でもページ表示は通る（実測: `notes_session=aaa.bbb.ccc` で `GET /` が 200）。proxy 側で署名検証を行うか、保護対象の Server Component で `verifySession()` を呼ぶ設計が必要。
  * `updateNoteAction` / `deleteNoteAction` / `togglePinAction` は筆記者（`authorId`）のチェック未実装で、ID を known とすれば他人のノートも更新・削除できる。`createNoteAction` のみ `verifySession()` で筆記者を解決している。

