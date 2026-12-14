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
  * `name`: String（タグ名・`@@unique([authorId, name])` で筆者内にユニーク）
  * `authorId`: Int（外部キー・筆者）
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
* [x] `src/lib/session.ts` に非 redirect の `getSession(): Promise<SessionUser | null>` を追加し、`cache()` した JWT 検証本体を `getSession` / `verifySession` で共有（`verifySession()` は `null` 時のみ `try/catch` の外で `/login` へ redirect）
* [x] Server Action 4 本に所有者認可を追加（バリデーション後の `getSession()` で未認証を例外ではなく `{ ok: false, error: { message: '認証が必要です' } }` に変換し DB 呼び出しゼロ。`update` / `togglePin` / `delete` の全 `where` を `{ id, authorId }` 複合条件として IDOR を防止）
* [x] 他ユーザー所有 ID の応答を未知 ID と同一文言（`NOTE_NOT_FOUND_MESSAGE`）に揃え、ノート存在列挙に利用できないことをテストで固定
* [x] `src/app/page.tsx` を `verifySession()` で作者別のノート取得（`where({ authorId })`）に変更し、ヘッダーへログイン中メールアドレスと `logoutAction` のログアウトボタンを追加（Server Component のまま）
* [x] `noteActions.test.ts` に未認証 4 件と他ユーザー ID（IDOR）3 件を TDD で追加（モック側も `authorId` を照合し、`toHaveBeenCalledWith({ id, authorId })` で呼び出し条件そのものを固定。合計 32 件パス）
* [x] Server Action の catch が Prisma / PostgreSQL の生エラー情報をクライアントへ返していた問題を共有ヘルパー `src/lib/actionError.ts` で修正（`console.error` で生情報をサーバーログにだけ残し、クライアントへは `UNEXPECTED_ERROR_MESSAGE` を返す）。`noteActions.ts` 4 箇所と `authActions.ts` 2 箇所を統一し、旧 `toErrorMessage` を削除。漏洩検査 6 件を追加して合計 38 件パス
* [x] CodeRabbit レビュー対応: パスワード検証を UTF-8 バイト数基準へ変更（bcryptjs の 72 バイト切り捨てを登録・ログイン双方で拒否）。proxy は Server Action 要求（`Next-Action` ヘッダー）をリダイレクトせず ActionResult を返す。`NoteItem` のピン/削除と `AuthForm` は Action 失敗・通信例外を画面表示し再ログイン導線を出す
* [x] CodeRabbit レビュー対応: `registerAction` / `loginAction` の `createSession()` 呼び出し（`AUTH_SECRET` 未設定時に `getSecret()` が例外を投げる経路）を `try/catch` で囲み、`toFailure(unexpectedErrorMessage(error))` で統一結果型に変換。`redirect()` は `NEXT_REDIRECT` 例外を握りつぶさないよう `try` の外に残した。セッション生成失敗時に redirect が呼ばれないこと・環境変数名をクライアントへ返さないことをテスト 3 件で固定（合計 45 件パス）
* [x] Tag を所有者スコープ化（Issue #10 / CodeRabbit Major・CWE-200）: `Tag` に `author` / `authorId` を追加して一意性を `(authorId, name)` へ下げ（グローバル `name @unique` を撤去）、`src/app/page.tsx` の Tag 一覧を `where({ authorId })`、`resolveTagId` を `(authorId, name)` 条件の `upsert` に変更し、リポジトリ内から `authorId` 条件を持たないクエリをゼロにした（判断 6）
* [ ] 登録時の重複メール専用エラーはアカウント存在列挙の余地が残る。封止にはメール確認フローが必要で本検証リポジトリのスコープ外（ログイン応答は汎用メッセージで統一済み）
* [x] 移行設計の明文化: `authorId NOT NULL` は `addRequiredColumnToEmptyTable`（空テーブルガード）で追加する設計。開発 DB のみで既存ノートを引き継ぐ移行先所有者を決定できないため、既存データ保持・ブルーグリーンデプロイ対応はスコープ外（NOT NULL 追加の 23502 失敗は実測済み）

### Phase 7: メール確認フローとアカウント列挙の封止（Issue #12）
* [x] Issue #12 の残課題 3 件（未確認アドレスの第三者先取り占有 / 重複応答によるアカウント列挙 / User 行作成後のセッション発行失敗からの復旧）を Phase 7 として受け、ローカル完結の実装で対応した。**外部メールサービス（SES / SendGrid / Resend 等）は一切使わず**、`compose.yaml` に mailpit（`axllent/mailpit:v1.35.1`）を追加して SMTP `1025`・Web 受信箱 `http://localhost:8025` で受領する
* [x] `contract.prisma` へ `User.emailVerifiedAt`（確認完了時刻）・`EmailVerification`（`tokenHash` / `expiresAt` / `consumedAt` と `author` リレーション）・`AuthAttempt`（`keyHash` / `createdAt` + `@@index([keyHash, createdAt])`）を追加。`npx prisma contract emit` → `npx prisma migration plan --name add_email_verification` → `npx prisma db migrate` → `npx prisma db verify` を通し、既存ユーザーは backfill で確認済み扱いになることを開発 DB で実測
* [x] 登録時に確認トークン付きメールを送り、`emailVerifiedAt` が入るまで認証に使えない状態を持つ（Issue #12 課題 1・受け入れ条件 1 項目目）
* [x] 未確認アドレスでのログインを不可にし、その事実を列挙しない文言（`GENERIC_LOGIN_ERROR`「メールアドレスまたはパスワードが正しくありません」）で返す。対処経路は `/login` の「確認メールを再送する」で明示（課題 1・2 項目目）
* [x] 確認前アカウントの保持期限を 72 時間と定め、期限超の未確認行は再登録時に `emailVerifiedAt IS NULL` を条件とした guarded delete で削除し、`User_email_key` の占有を解く方針を決定（課題 1・3 項目目）。第三者がアドレスを無期限に占有し続ける状態を時間有限にした
* [x] 登録応答を同一メッセージ・同一処理経路に揃えた。未知アドレス・確認済み既存・未確認既存・メール送信失敗・レート制限超過のいずれでも `REGISTER_SUCCESS_NOTICE`（「確認メールを送信しました。メール内のリンクから確認を完了するとログインできます。」）を返し、応答差分からアカウント存在を判定できないことをテストで固定（課題 2・1 項目目）
* [x] 事前 `SELECT` を撤去し、`create` のユニーク制約違反を重複判定の唯一の根拠にした。`SELECT` → `create` の TOCTOU 窓と「重複時だけ別文言」の非対称が同時に消滅。Prisma ORM 8 は `P2002` を返さず PostgreSQL の `SqlQueryError`（SQLSTATE `23505`）として surfacing するため、`src/lib/dbError.ts` の `isUniqueViolation(error, constraint?)` で制約名 `User_email_key` とともに判定する（課題 2・2 項目目。詳細は `LEARNING.md`）
* [x] 確認メール再送へのレート制限を `AuthAttempt` で実装した。`AUTH_SECRET` を鍵にした HMAC-SHA256 ダイジェストを `keyHash` として 1 試行 1 行 insert し、30 分窓の行数が上限（3 回）を超えた時点で送信しない（課題 2・3 項目目）。**メール平文は DB にもログにも残さない**ため、DB が単体で漏洩してもアドレス一覧が漏れる経路がない。実機でも確認した: 新アドレスで 3 通まで届いた直後の 4 回目クリックは HTTP 200 を返し画面通知も他と同文のまま、mailpit の総数 7→7・当該アドレス宛 4→4（メッセージ ID も不変）で新規配信ゼロ
* [x] 登録フォーム自体へのレート制限（IP 単位）を実装し、実機で測定した（課題 2・3 項目目の完了分）。新規 `src/lib/clientIp.ts` の `clientIpBucket()` が `x-forwarded-for` の最左エントリ → `x-real-ip` → リテラル `unknown` の順でバケットを決め、`undefined` を返さない（ヘッダー欠落を「数えられない＝無制限」に倒さず、ヘッダーの無いリクエストは全員が同一バケットを共有する fail closed）。バケットの値そのものは保存もログもせず、呼び出し側が HMAC でダイジェスト化する。`authActions.ts` の `attemptKeyHash(secret, scope)` はスコープ付き文字列を受け取り、`ip:<bucket>` と `mail:<normalizedEmail>` を 1 登録につき 2 行 insert する（プレフィックスがドメイン分離で、IP カウンタとメールボックスカウンタが同じ行に衝突しない）。`src/lib/emailVerification.ts` に `REGISTER_IP_WINDOW_MINUTES = 60` / `REGISTER_IP_MAX_ATTEMPTS = 10` を追加し、既存の `RESEND_WINDOW_MINUTES = 30` / `RESEND_MAX_ATTEMPTS = 3` は登録と再送の共有予算にした（判断 8）。`registerAction` の順序は Zod バリデーション → `AUTH_SECRET` の存在確認 → カウンタ 2 行 insert → 窓カウント → 上限判定 → **その後に**ユーザー作成・トークン・メール、で、上限超過時は成功時と同一の `ActionResult` を返し、ユーザー作成もトークンもメール処理も行わない。カウンタの insert は結果を問わず走る。許可は count <= MAX なので **IP バケットあたり 60 分 10 件、メールボックスあたり 30 分 3 通で、11 件目・4 件目から沈黙**する。スキーマ変更もマイグレーションもゼロ（既存 `AuthAttempt` をそのまま再利用）。実測: 同一 `x-forwarded-for: 198.51.100.11` で 12 の新規アドレスを登録 → mailpit の着信はちょうど 10 通で、11・12 件目は新規配信ゼロ。Postgres 上でも当該 2 アドレスに `User` 行が無い一方、当該バケットの `ip:` カウンタ行は 12（ブロック後も insert は継続）。プロキシヘッダーを一切付けない 11 リクエスト（先に 1 件が窓を消費済みだったため 9 通着、残り 2 件はブロック）→ ヘッダー欠落は回避路にならない。この機構が境界ではなく減衰である理由と前提条件は判断 8
* [x] 確認済みアドレスが再登録されたときは受信者にだけ「確認済みアカウントが存在します」系の案内メールを送るが、画面応答は他経路と同一文言のままにした。メールの有無が画面差分に現れない（課題 2・4 項目目）
* [x] 課題 3 の中間状態は、登録処理から `createSession()` を呼ばなくすることで構造的に消した。登録は「User 行 + 確認トークン + メール送信」で完了し、セッション発行は確認完了後のログイン時にだけ起きる。残った中間状態は「User 行とトークンは作れたがメール送信が失敗」で、応答は成功のまま（送信失敗を画面に出すと存在列挙になる）相関 ID 付き JSON をサーバーログへ残し、復旧は再送経路に一本化した（課題 3・1・2 項目目）
* [x] 上記の中間状態と安全不変条件を Vitest の TDD で固定（課題 3・3 項目目）。Vitest スイート全体で現 **89 件**（line 92 の「45 件」も、中間点で記録した 78 件も、その時点の履歴数。Phase 7 で再送の正常系・異常系・ウィンドウ境界・`keyHash` が平文を含まないこと・全経路の応答一致などを追加し、IP 単位レート制限の実装で `src/app/actions/__tests__/authActions.test.ts` に 11 件追加した。いずれも既存テストを緩めて green を戻してはいない）
* [x] 確認は `POST` でだけ行う。`GET /verify-email` は画面を描画するだけで DB を触らない（メーラーのリンクプリフェッチやセキュリティスキャナの自動開封で誤確認させないため）。トークンは SHA-256 digest で検索し、消費済み・有効期限切れ・存在しないは同一に invalid へ導く。`consumedAt` で単一使用なので同じリンクの再押下は invalid になる
* [x] `src/proxy.ts` は `/verify-email` を未認証で許可（確認リンクを踏んだ時点ではまだログインしていない）。Server Action 要求（`Next-Action` ヘッダー）は既存の bypass で守り、実効的な認可判定は Server Action 側に置いたまま（判断 3 の方針を維持）
* [x] `instant-shell-url-data`（Cache Components が `searchParams` の直読みを指摘する非 blocking insight）へ対応し、`/login` と `/verify-email` の `await searchParams` を `<Suspense>` 境界内の async child へ移動。dev ログの insight 再発 0、verified / invalid バナーの whitelist 表示、no-token の `/login` 遷移、確認済みトークン再使用の invalid をブラウザ実機で確認
* [x] 「確認メールを再送する」ボタンが `resendVerificationAction` を呼ぶ経路。Server Action 層のテスト 78 件はすべて green だったが、ブラウザ実機 e2e で**ボタンが `loginAction` を撃っていた**ことを検出した（`next-action` ID がログイン押下と同一 `403cebe7…`、mailpit の再送メール 0 件）。`new FormData(form)` は仕様上、押下された submit ボタンの `name`/`value` を含まないため `formData.get('intent')` が常に `null` で、常にログイン分岐へ落ちていた。押下ボタン（`SubmitEvent.submitter`）で判定するよう修正し、再送ボタンへ `formNoValidate` を付けてパスワード未入力でも再送できるようにした。修正後は `next-action` が再送 `40c66cc3…` / ログイン `403cebe7…` / 登録 `40b9816d…` の 3 系統に分離し、新アドレスでの再送 3 通が mailpit に届くことを実測（**自動テストが緑でも経路が繋がっていない**このクラスの欠陥は Client Component のテスト基盤がないため実機確認に依存し、そこは残課題として残す）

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
* **決定:** `jose` による HS256 署名 JWT を `httpOnly` / `sameSite: 'lax'` の Cookie に入れる自前セッションとした。検証処理は `src/lib/session.ts` に一本化し、`React.cache` を掛けた検証本体を共有することで同一リクエスト内の再検証を 1 回に抑えた。認証画面への回りは `src/proxy.ts` が Cookie の**有無**だけを見てリダイレクトする軽量ガードに留め、実効的な認可は Server Component / Server Action 側で行う（Next.js 公式が「Proxy だけに依存せず、各 Server Function 内で検証せよ」と明示しているため）。
* **検証 API の 2 系統分離:** 共有する検証本体の上に、失敗時の挙動が違う 2 つの関数を置く。
  * `getSession(): Promise<SessionUser | null>` — **Server Actions 用**。検証失敗時に `null` を返すだけで、例外もリダイレクトも投げない。呼び出し側は `ActionResult` の失敗として扱う。
  * `verifySession(): Promise<SessionUser>` — **Server Component 用**。`null` 時に try/catch の外で `/login` へ `redirect()` する。
* **運用上の注意:** `redirect()` は `NEXT_REDIRECT` 例外を投げるため、try/catch に巻き込むとリダイレクトが握り潰される。この問題を構造的に回避するため、Server Action では `redirect()` を投げる `verifySession()` を使わず `getSession()` を使う規則とした。`verifySession()` を呼ぶのは Server Component のみに限定している。
* **残課題:**
  * `src/proxy.ts` は Cookie の**有無**しか見ておらず、署名検証はしていない。多層防御として proxy 側で署名検証を行うことは未実施（実効的な検証は Server Component の `verifySession()` と Server Action の `getSession()` に置いている）。
  * 旧記録（実測 `notes_session=aaa.bbb.ccc` で `GET /` が 200）は、`src/app/page.tsx` が `verifySession()` を呼ぶ**前**の状態。現状のコードでは同じ不正 Cookie は検証失敗 → `/login` へリダイレクトする経路になるが、ブラウザ実機での再確認は未実施。
  * CodeRabbit 指摘「開発 DB を再作成した際に `AUTH_SECRET` をローテーションしないと、autoincrement で id が別人に再採番され、旧 DB 発行の署名済み Cookie が新 DB で通る」へ二段構えで対応した。運用側は README の開発 DB 再作成手順で `AUTH_SECRET` の再生成を必須と明記し、コード側は `getSession()` が `User` 行の実在を確認したうえで `iat < createdAt − 60秒` の Token（その行が生まれる前に発行されたもの）を無効化する。いずれも欠けると旧 Cookie が通り得る相互補完で、実装は `src/lib/session.ts` と `src/lib/__tests__/session.test.ts` に固定した。

### 判断 4: 認可を「所有者スコープのクエリ条件」で実装した理由
* **背景:** 認証が入っても、`updateNoteAction` / `deleteNoteAction` / `togglePinNoteAction` が `where: { id }` で触っていると、クライアントが他人のノート ID を指定すると更新・削除が成立する（IDOR）。UI 側で自分のノートだけ表示することは防御にならない。
* **決定:** Server Action は `getSession()` で筆者を解決し、**すべての読み書きの `where` 条件に `{ id, authorId: session.userId }` を入れる**方式とした。認可を「取得後の所有権比較」ではなく「クエリ条件」に落とすことで、比較を忘れた新增クエリが安全側に倒れる。
* **応答の同一性:** 他人所有の ID と存在しない ID は、同一文言（`NOTE_NOT_FOUND_MESSAGE`）・同一処理経路で失敗させる。応答の違いからノートの存在を列挙する攻撃を潰すため。
* **テストでの担保:** モックの `where` 照合関数が `authorId` を突き合わせる作りにし、加えて `toHaveBeenCalledWith({ id, authorId })` を課した。モックが条件を見ない形だと、他人の ID でも更新できる状態のまま IDOR テストが green になる（実際に一度空洞化し、Red を取り直した）。

### 判断 5: 予期しないエラーの応答を「固定文言 ＋ サーバーログ」へ分離した理由
* **背景:** 各 Server Action の `catch (error)` が `error.message` をそのまま `ActionResult.error.message` に載せていたため、DB 切断や制約違反が起きると Prisma / PostgreSQL の生メッセージ（スキーマ名 `public.Note`、制約名 `Note_authorId_fkey`、エラーコード `P2021`、接続文字列の手がかり）がブラウザ側まで届く状態だった。エラー詳報は運用側しか使えないうえ、テーブル名・制約名のような内部構造のヒントを攻撃者に提供する。
* **決定:** `src/lib/actionError.ts` に `UNEXPECTED_ERROR_MESSAGE`（「処理に失敗しました。しばらくしてから再度お試しください。」）と `unexpectedErrorMessage(error)` を置き、生エラーは `console.error` でサーバーログにだけ残してクライアントへは常に同一文言を返す。バリデーション・認証失敗・未認証といった「ユーザーが対処できる失敗」の個別文言（Zod メッセージ、`NOTE_NOT_FOUND_MESSAGE`、`AUTH_REQUIRED_MESSAGE`、`GENERIC_LOGIN_ERROR`）は従来どおり維持し、予期しない障害と混ぜない。
* **認証まわりで特に区別した点:** login の失敗文言はアカウント列挙防止用の汎用メッセージであるため、そこに DB 障害を偽装するとユーザーはパスワードを何度も打ち直すことになり障害に気づけない。そこで DB 障害は `UNEXPECTED_ERROR_MESSAGE`、認証失敗は従来文言とし、両者が一致しないことをテストで固定した。
* **テストでの担保:** 漏れてはいけない語を `not.toContain` で並べるのに加え、`toBe(UNEXPECTED_ERROR_MESSAGE)` で完全一致させ、`toHaveBeenCalledWith(expect.any(String), injected)` で生 Error がサーバーログへ渡っていることを検証。さらに `unexpectedErrorMessage` を一時的に従来の漏洩実装へ戻して新テスト 6 件がすべて Red になることを確認し、復元後に 38 件 green へ戻ることを確認した（検査が空洞化していないことの証明）。

### 判断 6: Tag を所有者スコープ（`(authorId, name)`）にした理由
* **背景:** CodeRabbit が `src/app/page.tsx` の Tag 一覧（`db.orm.public.Tag.orderBy((t) => t.name.asc()).all()`）を CWE-200 Information Disclosure（Major）として指摘した。`Tag.name` はグローバル一意で、一覧にも解決にも筆者条件がなかったため、ログイン中のユーザーなら誰でも全ユーザーのタグ名を一覧できた。タグ名は自由入力のユーザー生成コンテンツで、病院名・人名・案件名になり得る。先に同名を作った人が名前を占有する（squatting）点、`findUnique` → `create` の 2 段ゆえに同一作者同名の同時入力で `P2002` が起きてユーザーに「処理に失敗しました…」が出ていた点も同じ原因である。ノート側は判断 4 で `where({ id, authorId })` を適用済みで、Tag だけがリポジトリ内で唯一 `authorId` 条件を持たないクエリだった。
* **決定:** `Tag` に `author` / `authorId` を追加し、一意性を `(authorId, name)` へ下げる（グローバルの `name @unique` は撤去）。一覧も解決も `authorId` を `where` 条件に含め、取得後にフィルタし直さない。これで判断 4 の「比較を忘れた新增クエリが安全側に倒れる」方式がノートとタグの両方に適用され、`authorId` 条件を持たないクエリはゼロになる。
* **`(authorId, name)` を選んだ理由:** タグの意味は「その筆者にとっての名前」であって、全ユーザーで共有する語彙ではない。筆者ごとに分割すれば同名は衝突せず、各ユーザーが自分の語彙を自由に決められる。文字列の正規化や予約語的な扱いで擬似的に衝突を防ぐ方式は、筆者の意図と無関係に他人の語彙と競合させる点で同じ欠陥を残す。制約を DB の複合ユニークに置くことで、アプリ側が条件を書き落としても同時作成の決着が安全側に定まる。
* **解決を `upsert` にした理由:** Prisma 8 の ORM ランは `db.orm.<ns>.<Model>.upsert({ create, update, conflictOn })` を持つかたちになっている（`conflictOn` が ON CONFLICT の対象ユニーク制約を選ぶ）。`conflictOn: { authorId, name }` の 1 文に落ちるため、探索と作成の間に別のリクエストが入り込んでも `P2002` の発生源そのものが消える。「呼び出し側の `try/catch` が P2002 を汎用文言へサニタイズしてくれる前提」も不要になった（判断 5 のサニタイズは依然として DB 切断などの予期しない障害専用で、そこは従来どおり呼び出し側で受ける）。開発 DB（PostgreSQL 18）で同じ `(authorId, name)` の upsert を 2 並列実行して同一 id が返ること、`where({ authorId })` が自分の行だけを返すことを実測で確認した。
* **テストでの担保:** 判断 4 の教訓どおり、Tag のモックは `where` も `upsert` の `conflictOn` も `authorId` を照合する作りとし、`toHaveBeenCalledWith({ create: { name, authorId }, update: {}, conflictOn: { authorId, name } })` で解決条件そのものを固定した。他人所有の同名行を先に作って解決させ、「他人の行 id を参照しない／自分の新行になる／他人の行の所有者は変わらない」も検証する。`Tag.create` のモックには `(authorId, name)` の複合ユニークを再現し、2 並列の作成が失敗しないことを確かめた（旧実装では P2002 で落ち、Red を確認している）。
* **既存データを保持しない理由:** 既存の `Tag` 行には `authorId` がなく、複数ユーザーのノートが同一 Tag 行を共有しているため、その行を誰のものと決める情報が DB に残っていない（復元先が一意に定まらない）。Phase 6 で `authorId NOT NULL` を `addRequiredColumnToEmptyTable`（空テーブルガード）で追加し、開発 DB の既存ノートを削除してから適用した前例と、同じ方針が最も整合する。そこで移行は `dataTransform` 2 本を ops の先頭に置き、`Note.tagId` を NULL にしてから `Tag` 行を削除したうえで、`Tag_name_key` 撤去 → `authorId` 追加 → `(authorId, name)` ユニーク → `authorId` インデックス → 外部キー、という順にしている（ops に含めたので、開発 DB を作り直す人も同じ手順をそのまま再現できる。`psql` への手逃げはしていない）。Phase 6 と同じく、本番相当の既存データ保持（どのタグを誰のものか決める情報を持つことが前提）とブルーグリーンデプロイ対応はスコープ外。

### 判断 7: メール確認を「アドレス所有の証明」として設計し、登録応答を一律にした理由
* **背景:** Issue #12 の 3 課題（他人のアドレスの先取り占有 / 重複応答による列挙 / User 行作成後のセッション発行失敗）は、**メールアドレスの所有確認が存在しない**という単一の根から生じていた。ログイン側は `GENERIC_LOGIN_ERROR` に統一済みなのに登録側だけ「既に登録されています」を返しており、この非対称を閉じるには所有証明そのものが必要だった。
* **決定:** `User.emailVerifiedAt` を持ち、登録直後のアカウントは認証に使えない状態にする。所有の証明は「メールに届いたリンクを能動的に踏んだ者」ただ一つとし、DB の `emailVerifiedAt` はその事実の記録に過ぎない、と定義した。
* **確認を `POST` に限定した理由:** `GET /verify-email` で確認してしまうと、メーラーの安全プレビュー・リンクスキャナ・bot の自動開封だけでアカウントが有効化されうる（受信者が読んだ事実が不要になり、「メールに届いた者が所有者」という前提が崩れる）。確認はボタンの POST に限って、受信者がリンクを開いた行為を条件にする。トークンは平文を保存せず SHA-256 digest、TTL 24 時間、`consumedAt` で単一使用。
* **応答を一律にした理由:** 「登録済みです」「確認済みです」「送信に失敗しました」を返すと、その差分そのものがアカウント列挙のオラクルになる。未知 / 確認済み / 未確認 / メール送信失敗 / レート制限超過を同一文言・同一経路に揃え、**メール送信の成否を画面に出さない**。ユーザーに伝えるべき情報は対処経路（再送）であり、それは全経路共通で表示される。
* **`authenticate` で `bcrypt.compare` を `emailVerifiedAt` チェックの前に置いた理由:** 確認状態を先に弾くと、「パスワードは正しいが未確認」のアカウントだけが別の応答・別の応答時間になり、未確認アカウントの存在を外部から測れる。検証順序を揃えてタイミング差を作らない。
* **`AuthAttempt` に `keyHash`（HMAC-SHA256）を持たせた理由:** 再送制限はアドレス単位の試行回数が欲しいが、`email` 平文で入れると DB 単体の漏洩時にアドレス一覧そのものが漏れ、列挙防止という目的と矛盾する。`AUTH_SECRET` を鍵にした固定長ダイジェストなら、`@@index([keyHash, createdAt])` から範囲カウントが SQL ででき、ログにも平文を出さない。同一アドレスからの連続試行だけを数えられれば必要十分。
* **保持期限 72 時間と guarded delete:** 未確認行が `email` ユニークを占有し続けることが課題 1 の本体なので、時間有限にして解除する。削除は `where { id, emailVerifiedAt: null }` と、**判定してから消す**のではなく**条件に安全側を含める**形にした（判断 4 と同じ方式で、確認済み行を削除する事故を構造的に起こせない）。保持期限超の未確認行への再登録は「最新のリクエストを正とする（乗り取り）」、期限内は「トークン回転＋再送で既存アカウントを尊重する」と分け、どちらの側でも受信者本人だけが次の一手を打てる状態にしている。
* **登録から `createSession()` を外した理由:** 課題 3 の「User 行は作れたがセッション発行に失敗」は、登録とセッション発行を同時にやるから生じる中間状態だった。メール確認を入れる以上、登録時点で認証させる意味はない。セッション発行を確認完了後のログインへ移せば中間点そのものが消える。残る失敗（メール送信失敗）はユーザー側に回復手段（再送）があるため、ログのみで足りると判断した。
* **実測で判明した教訓（`new FormData(form)` と submit ボタン）:** Server Action 層のテスト 78 件が green のまま、`/login` の「確認メールを再送する」は実際には `loginAction` を呼んでいた。HTML 仕様上 `new FormData(form)` は**押下された submitter の `name`/`value` を含まない**（含めるには `new FormData(form, submitter)` と第二引数に渡す必要がある）。ボタンの意図で分岐するなら FormData ではなく `SubmitEvent.submitter` を見ねばならない。テストが Action 境界しか覆っていないと、UI と Action の結線はこのように無検証で残る。Client Component のテスト基盤（Testing Library 等）を整備するまで、この層の確認は実機手順として明示する。

### 判断 8: 登録レート制限を「メール送信予算」の共有で実装し、セキュリティ境界ではなく減衰と位置づけた理由
* **背景:** 課題 2・3 項目目で残っていたのは「新規登録の試行回数に上限がない」ことだった。`AuthAttempt` は再送経路がアドレス単位で数えていただけで、登録経路はメールドメインのカウンタも IP ドメインのカウンタも持たない。bot が新規アドレスを大量に作ると、代价は送信回数そのもの（ローカルでは mailpit、実運用では送信サービス）に直結する。
* **決定:** 新しいテーブルは作らない。既存 `AuthAttempt` に 2 種類の単位（IP バケットとメールボックス）を同居させ、`attemptKeyHash(secret, scope)` へ渡すスコープ文字列は `ip:<bucket>` / `mail:<normalizedEmail>` とする。IP バケットは `src/lib/clientIp.ts` の `clientIpBucket()` が `x-forwarded-for` の最左エントリ → `x-real-ip` → `unknown` の順に解決し、値は平文で残さない（`AUTH_SECRET` 鍵の HMAC-SHA256 ダイジェストだけを `keyHash` に入れる）。判定は窓内の行数が上限を超えたかで、超過時は成功時と同一の `ActionResult` を返して後続処理（ユーザー作成・トークン・メール）をすべて飛ばす。
* **メール予算を登録と再送で共有した理由:** 守りたい代价は「その受信箱にメールが何通入るか」であって、登録から届いたか再送から届いたかは無関係である。予算を分けると同じ受信箱に対して 3 通 + 3 通送れてしまい、分けた意味が消える。よって `RESEND_WINDOW_MINUTES = 30` / `RESEND_MAX_ATTEMPTS = 3` を登録経路にもそのまま適用し、別予算は IP ドメイン（`REGISTER_IP_WINDOW_MINUTES = 60` / `REGISTER_IP_MAX_ATTEMPTS = 10`）だけにした。
* **スコープをプレフィックスで分けた理由:** 同一テーブルに 2 単位を入れると、ダイジェスト化前の入力が偶然一致したときにカウンタが混線する（IP 文字列とメール文字列が同じ行を指す）。`ip:` / `mail:` というドメイン接頭辞をスコープへ埋めてからダイジェスト化すれば混線は構造的に起こり得ない、`keyHash` の範囲スキャン 1 本のまま単位別の窓カウントができる。テーブルを増やさないのは、`@@index([keyHash, createdAt])` が既にその使い方に対応しているためでもある。
* **ヘッダー欠落を「無制限」にしなかった理由:** `x-forwarded-for` の無いリクエストを数えない実装にすると、ヘッダーを付けないだけで制限を丸ごと回避できる（fail open）。`clientIpBucket()` は `undefined` を返さず必ず文字列 `unknown` に倒し、ヘッダーの無いリクエストは全員が同一バケットを共有して直ちに上限へ達する（fail closed）。前面にプロキシを置かない構成では正当な登録も絞まるので、その場合は信頼できるリバースプロキシを前面に置くことが前提になる。なお実測では、Next.js 自身が `x-forwarded-for` を socket のピアアドレスで補完している（`node_modules/next/dist/server/base-server.js` の `??=`。`LEARNING.md` 8 章）ため、ヘッダーの無いリクエストは `unknown` ではなくピアアドレス（ループバックなら `::1`）のバケットに集約された。fail closed という目的はその形のまま成立している: プロキシヘッダー無しの 11 リクエストは、先に 1 件消費済みの窓で 9 件まで通り残り 2 件はブロックされた。
* **境界ではなく減衰（bulk-abuse damping）であること:** `x-forwarded-for` / `x-real-ip` は、信頼できるリバースプロキシが**上書きして**初めて信用できる値になる。そのようなプロキシの裏でない限り（ネイティブアプリや curl のようにヘッダーを自由に設定できる経路）、クライアントは自分のバケットを自分で選べる。実測でも同一アドレスへの登録要求を 4 通りの `x-forwarded-for` から送ると着信は 3 通で 4 件目はゼロ（メールボックス側の予算が効いた）。IP 側はヘッダーの値どおり別のバケットに数えられ、Next.js はクライアントが送った `x-forwarded-for` を上書きしない（観測とソース確認を `LEARNING.md` 8 章に記録）ため、これがそのまま攻撃者（や curl）のバケット選択余地になる。よってこの機構は大量申請の減衰であってセキュリティ境界ではない。有効化の前提は前面に信頼できるリバースプロキシを置き、`X-Forwarded-For` を**追記ではなく上書き**させること。
* **カウンタを結果を問わず insert する理由:** 上限判定の前に insert する（insert → 窓カウント → 判定）なら、ブロックされた要求もカウントへ残る。ユーザー作成をスキップした 11・12 件目が `ip:` 側の行として残り、当該バケット 12 行に対して `User` 行は 10 件ぶんしかなかったことを実機で確認した。
* **応答の透明性:** 上限超過の応答は成功時と完全に同一にした。成功も制限も合わせて 24 のレスポンスボディの md5 が単一 `8c451c30…`（いずれも `1:{"ok":true,"data":"$undefined"}`）で、レート制限されたことが応答から判別できない。判断 7 の「応答差分をオラクルにしない」を制限側に延長した形。
* **プライバシー:** `keyHash` が 64 桁 16 進のダイジェストであることを DB 側の `select` で確認した。IP リテラルに見える行も `@` を含む行もゼロ。判断 7 の「DB 単体の漏洩でアドレス一覧が漏れる経路を作らない」を IP にも適用した。


