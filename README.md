# dsh-advanced-module-backup

DSH の設定と、ローカルに入れたプラグインを **1つのファイル** にまとめ、別の端末で復元するプラグインです。

## 入るもの / 入らないもの

| 入る | 入らない |
|---|---|
| プロファイル(`~/.dsh/profiles/*`)の `package.json` / `cordis.patch.yml` / `cordis.yml` / `pnpm-workspace.yaml` | `.credentials.yaml`（ログイン・APIキー）、`.anonymous-user-id` |
| `~/.dsh/settings.yaml*` | `node_modules`、`pnpm-lock.yaml`、`.git`、ログ |
| `link:` で入れた自作プラグインのソース一式（`dsh-base` 以外） | `dsh-base` 本体（別端末で同じものを用意） |
| プラグインのデータ（`storages/dsh-advanced-module-*`、コスト履歴など） | 添付ファイル、キャッシュ |
| 任意: 会話履歴（`sessions/`、`workspace.json`） | |
| この画面の設定（ブラウザの localStorage の `dsh-advanced-module-*`） | |

`apiKey` / `token` / `secret` / `password` のような値と `sk-…` は `__REDACTED__` に置き換えます（`--no-redact` で解除）。
パスは `@ROOT@/…` に直して保存するので、復元先のフォルダ配置に合わせて書き戻します。

## 導入（1コマンド）

DSH を一度起動してプロファイルを作った後、実行します（Node.js が必要。pnpm が無ければ corepack / npx で代用します）。

```
npx -y github:Nekomimi21336/dsh-plugin-backup
```

`~/.dsh/plugins/` に置き、プロファイルに登録して依存を入れます。実行後に DSH を再起動してください。
オプション: `--profile <名前>` `--home <~/.dsh の場所>` `--dir <配置先>` `--no-install`。

## 使い方

### アプリ内
プラグイン一覧でこのプラグインを開くと「バックアップと復元」パネルがあります。
- **ファイルを作って保存**: `dsh-backup-日時.mjs` をダウンロードします。
- **ファイルを選ぶ**: 中身（新規/変更/同じ）を表示し、確認後に復元します。変更されるファイルは `.bak-日時` として残ります。

### コマンドラインだけで
```
node bin/dsh-backup.mjs export [出力.mjs|.json] [--sessions] [--no-data] [--profile web]
node dsh-backup-日時.mjs restore --root <dsh-baseを置いたフォルダ> [--dry-run] [--yes] [--no-install]
```
`.mjs` は復元用のコードを内蔵しているので **このファイル1つ**で復元できます（プラグイン本体が無くてもよい）。

## 別端末への入れ方
1. `dsh-base` を、元の端末と同じ並び（プラグインの隣）に置き、`pnpm install` する。
2. 例: `D:\dsh\dsh-base` なら `D:\dsh` が `--root`。
3. `node dsh-backup-….mjs restore --root D:/dsh` を実行（プラグインを `D:/dsh/<名前>/` に展開、プロファイルの `package.json` に `link:` を書き、各所で `pnpm install`）。
4. DSH を一度起動してプロファイルを作った後でも、先でも可。既にある依存・バンドルは残し、足りないものを足します。
5. DSH を再起動。`__REDACTED__` の値はあれば入れ直す。ブラウザ側の設定は、アプリ内パネルでファイルを読み込むと反映されます。

## 注意
- ブラウザ自動操作（`browser-lab`）の `executablePath` など、Windows の絶対パスは復元時に警告します。別 OS では書き換えてください。
- 復元はファイルを書き、`pnpm install` を実行します。信頼できるバックアップだけを読み込んでください（`..` を含むパスや `dsh-base`、認証情報は拒否します）。
