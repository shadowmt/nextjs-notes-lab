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
  * `createdAt`: `DateTime @default(now()) @onCreate(now())`
  * `updatedAt`: `temporal.UpdatedAt`
* **Tag（タグ）**
  * `id`: Int（主キー・自動採番）
  * `name`: String（タグ名・ユニーク）
  * `notes`: `Note[]`

---

## 2. フェーズ別構築記録

### Phase 1: プロジェクト初期化と基盤構築
* [x] `create-next-app` による環境構築（Next.js 16 / App Router / TypeScript / Tailwind CSS / `src/` 構成）
* [x] Prisma ORM 8（`prisma orm init`）による PostgreSQL 構成および `prisma.config.ts` の初期化
* [x] `AGENTS.md` / `TASKS.md` / `README.md` の初期構成作成

### Phase 2: 開発用 DB と Prisma 8 スキーマ・クライアント構築
* [ ] ローカル開発用 `compose.yml`（PostgreSQL 18）の作成と起動確認
* [ ] `src/prisma/contract.prisma` への `Note` / `Tag` モデル定義
* [ ] `npx prisma contract emit` によるクライアントコード生成と `src/lib/prisma.ts`（シングルトン）の実装
* [ ] `npx prisma migration plan` および `npx prisma db migrate` による初期マイグレーション適用

### Phase 3: Server Components ＋ Server Actions による基本 CRUD
* [ ] `src/app/page.tsx`（Server Component）でのノート一覧・タグ一覧の取得（`include` によるリレーション取得）
* [ ] `src/app/actions/noteActions.ts`（Server Actions）による作成・更新・ピン留め切替・削除の実装
* [ ] Zod を用いたサーバーサイドバリデーションの組み込み
* [ ] `revalidatePath('/')` によるデータ更新後のキャッシュ再検証と画面反映の確認

### Phase 4: Client Components の分離と UX 改善
* [ ] `src/components/NoteForm.tsx`（`'use client'`）の切り出しと送信状態制御
* [ ] `src/components/NoteList.tsx` / `NoteItem.tsx`（`'use client'`）によるキーワード・タグ絞り込み、インライン編集の実装
* [ ] `loading.tsx`（ストリーミング UI）および `error.tsx`（エラーバウンダリ）の配置
* [ ] 実検証を通じて得た知見・Nuxt 比較メモの `LEARNING.md` への反映

---

## 3. 主要な設計判断と根拠

### 判断 1: Prisma ORM 8（`contract.prisma`）を採用した理由
* **背景:** 最新バージョンの Prisma ORM 8 では、設定ファイル（`prisma.config.ts`）と契約ベースのスキーマ管理（`contract.prisma` / `prisma contract emit`）へとアーキテクチャが刷新されている。
* **決定:** 旧来の Prisma 7 ではなく Prisma 8 を採用し、新しいマイグレーションフロー（`migration plan` → `db migrate`）と型生成の仕組みを検証対象とした。

### 判断 2: Server Actions ＋ `revalidatePath` による状態同期
* **背景:** クライアント側で独自に状態キャッシュを持つと、DB との整合性管理が複雑化する。
* **決定:** すべての更新系処理を Server Actions に集約し、`revalidatePath('/')` で Server Component 側のデータ取得を再実行させるシンプルな単方向データフローを採用した。

