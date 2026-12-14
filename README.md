# agmsg-monitor

Windows 上の [agmsg](https://github.com/fujibee/agmsg) を、PC とスマートフォンから確認するための非公式ダッシュボードです。最初の画面に全チームの判断待ち、未読、返信待ちの候補、通知の集約状況をまとめます。チームを選ぶとメンバー間の交信を地図で追えます。

## 起動する

Windows、Node.js 24.22.1、Git for Windows、agmsg v1.9.5 で動作を確認しています。npm パッケージの追加は不要です。

1. agmsg を `~/.agents/skills/agmsg195/` に用意し、チームの登録と agmsgd の起動を済ませます。Git Bash は `C:/Program Files/Git/bin/bash.exe` を使用します。
2. 人間宛ての連絡を集める場合、チームに登録済みの agmsg-app の名前を `monitor.local.json` の `recipient` に指定します。既定値は `operator` です。
3. このディレクトリで `node monitor.mts` を実行し、[ダッシュボード](http://127.0.0.1:19580/) にアクセスします。終了は Ctrl+C です。Windows で裏で起動する場合は `agmsg-monitor.cmd` も使えます。

## スマートフォンから見る

既定では PC 内からだけ接続できます。Tailscale を使う場合は次の例のアドレスを自分の端末のものに置き換え、`monitor.local.json` に保存してから再起動します。

```json
{
  "recipient": "operator",
  "tailHost": "100.64.0.10",
  "phone": "100.64.0.11"
}
```

スマートフォンから PC の Tailscale IPv4 アドレスのポート 19580 に HTTP で接続します。閲覧できるのは PC と指定した端末です。アプリ独自のログイン機能はありません。インターネットへの公開やポート転送は想定していません。

## 表示の読み方

- 判断待ちは【承認】【判断】【質問】【相談】で始まる人間宛ての未対応の連絡です。「対応済み」は端末間で共有する表示用の印です。返信や承認は送りません。
- 最古の未読が15分以上の宛先と、依頼や質問に15分以上逆方向の連絡がない組を表示します。返信と同文の反復は各チーム直近100通のうち24時間以内が対象です。他の経路での返信は判定できません。
- 空振りは通知後の受信箱確認が3回続けて空だった場合です。現在の Codex と Claude Code の会話記録を各末尾8 MiB、直近24時間の範囲で読みます。取得できない記録や認識できない形式があります。
- 会話リンクは現在の担当者に対応します。端末側で各社のアプリとリモート接続の設定が必要です。
- 通知の自動集約は別添の `agmsg-v1.9.5-inbox-guard.patch` を組み込んだ agmsgd が対象です。ビューアの起動だけでは導入されません。前回分が未読の間は追加通知を最長3分まとめます。集約回数は常駐プロセスの起動後の値です。

## データの扱い

人間向けの画面は指定した宛名のメッセージ本文と会話リンクを表示します。設定や `answered.json`、実際の画面写真、ログをリポジトリに追加しないでください。

集計だけを読む場合は PC 上で次を実行できます。画面用の内部 API のため形式は変更されることがあります。

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:19580/flow' -Headers @{'X-Monitor'='1'}
```

この応答にはチーム名、メンバー、送受信者と時刻、未読数、詰まりや反復の候補が含まれます。メッセージ本文と会話リンクは含みません。

## PC 内の AI から確認する

同じユーザーで使う Codex と Claude Code 向けに、同梱の `agmsg-monitor` フォルダーを `~/.agents/skills/agmsg-monitor` にコピーします。Claude Code からも使う場合は `~/.claude/skills/agmsg-monitor` からコピー先へディレクトリジャンクションを作ります。既存のスキルがある場合は内容を確認してください。

モニターの起動中に PowerShell で次を実行すると、詰まりの候補と取得できなかったチームが JSON で返ります。末尾にチーム名を付けると、そのチームの結果だけを表示します。

```powershell
node "$HOME/.agents/skills/agmsg-monitor/check.mts"
```

このコマンドは PC 内の `/flow` を一度だけ読みます。メッセージの送信や既読の変更は行いません。表示項目を絞る機能で、チームごとのアクセス制限はありません。

## PC の外から git 掲示板を読む

agmsg の git 掲示板(`events/<チーム>/<env>.YYYYMM.jsonl` の形)を clone できる環境では、モニターを起動せずに集計できます。このリポジトリと掲示板を clone してから次を実行します。

```sh
node agmsg-monitor/check.mts --bus <掲示板のパス> [チーム名]
```

- 出力の形は通常のモードと同じです。メッセージ本文は返しません。
- 各チームの直近100通から、返信待ち(reply)と同文の反復(repeat)を判定します。
- 既読の記録を残さない参加者がいるため、未読(unread)は判定しません。unread と members は incomplete に載ります。
- 掲示板には書き込みません。1回読むだけで、定期実行の仕組みは含みません。

## テストと上流のコード

`node --test check.test.mts flow.test.mts empty-inbox.test.mts` で合成データによる判定テストを実行します。

同梱の差分とそのテストは [agmsg v1.9.5](https://github.com/fujibee/agmsg/tree/v1.9.5) 向けです。上流のコードの著作権表示と許諾条件は [LICENSE.agmsg](LICENSE.agmsg) にあります。
