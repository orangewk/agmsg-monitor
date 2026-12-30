# 通信権限とデータの範囲

| 使う画面 | agmsg に申請する権限 | 実際の接続先 | 読める情報 | 変更できること |
| --- | --- | --- | --- | --- |
| 交信マップ | `messages:read` | agmsg 内の現在のチーム。外部通信なし | 直近500通までの本文、名簿、アプリ内の作業状態 | 絞り込みと表示言語のみ |
| 全チーム | `network = *`。メッセージ権限なし | このPCの `http://127.0.0.1:19580/bridge/` | 接続後にチーム名、集計時刻、人数、直近の通数、未読数、詰まり・判断待ちの候補数、取得状況 | 一時接続と表示のみ。メッセージ送信、対応済みの変更、承認は不可 |
| PCブラウザ | アドオン権限なし | `http://127.0.0.1:19580/` | 常駐版の詳細、宛先への連絡本文、会話リンク | 対応済みの記録と取消、接続コードの発行、接続解除 |
| iPhoneブラウザ | アドオン権限なし | 設定したPCのTailscaleアドレス | 常駐版の詳細と会話リンク、設定で許可した場合は質問候補 | 対応済みの記録と取消。接続コードの発行と利用は不可 |

## PCと登録済みiPhoneの質問候補

[追加の質問判定](../verification/questions/README.md)は初期状態では無効です。有効にすると、PCブラウザの初回表示と手動更新時に、モニターが登録外を含むCodex・Claude Codeの会話を調べます。一次判定で確定できない場合、モニターは発言の末尾と必要に応じて後続の最大4発言を各550文字まで `https://api.typesafe.ai/v1/systemone` に送ります。APIの利用料が発生する場合があります。

ツール出力を除き、URLや認証情報などは検出できた範囲で伏せます。本文に含まれる個人情報や秘密をすべて除ける保証はありません。外部送信できない会話を含むPCでは無効のままにしてください。追加一覧には会話本文を載せません。全チームの集計とAI向けの出力にも追加候補を渡しません。

別途 `phoneQuestionDiscovery` を有効にすると、登録済みiPhoneからも初回表示と手動更新時にPCへ同じ調査を依頼できます。PCはTailscaleの接続元IPが設定の `phone` と一致することを確認し、プロジェクト名、会話ID、サービス名、質問の時刻・種類・判定結果と集計を返します。Jevの呼び出しと鍵の管理はPCが行います。

## 全チームの接続先

[公式アプリの接続先指定](https://github.com/fujibee/agmsg/blob/app-v0.6.2/app/src-tauri/src/addons/csp.rs)では、ローカルHTTPのアドレスだけを指定できません。そのため公式画面には「任意のサイト」と表示されます。現行版の[全チーム画面](../app-panes/overview/web/index.html)は追加のブラウザ制限（CSP）で通信先を上記のパスに絞り、転送も拒否します。この制限は配布コード自身が設定します。将来の更新で変更できるため、配布元と差分を確認してください。

番号照合の許可後に応答が途切れると、対応版のアドオンは同じ要求を最大2回再送します。常駐版が同じ接続情報を返せるのは、最初の発行から20秒以内かつ照合開始から2分以内です。初回の集計要求を受け付けた時点、取り消し、接続解除、コード再発行、別の接続の成立、常駐版の再起動でも再取得を終了します。再送で接続期限は延びません。

画面を開くだけでは集計を読みません。アドオンで番号照合を開始し、Windowsの確認画面と同じ6桁が出た場合だけ2分以内に許可してください。常駐版は要求元のアプリを識別できません。心当たりがない要求は拒否してください。PC側で発行した使い捨てコードも2分以内に使えます。どちらの接続も最長8時間です。コードはパスワードと同じように扱い、チャットには貼らないでください。接続情報はファイルやURLに保存しません。「表示を終了」で画面から情報を消せます。サーバー側でも失効させるにはPCの「接続を解除」を押してください。再発行と常駐版の再起動でも失効します。表示中のペインには次回の取得時に反映されます。

集計は表示中に1分ごとに更新します。詰まり候補と未読は重なる場合があります。判断待ち候補は設定した人宛ての未対応依頼から、常駐版が進展を確認できた分を除きます。会話だけから推定した依頼は含みません。登録がないチームには「宛先未登録」、取得に失敗した欄には「取得不可」と表示します。

## English

The map requests only `messages:read` for the current team. The separate All teams pane requests `network = *` because the app cannot list a single HTTP loopback address. Its own CSP restricts requests to `http://127.0.0.1:19580/bridge/`. Review updates because the pane controls that restriction. It receives team names, scan time, counts and availability only. It cannot read bodies or session links, mark work handled, send messages or approve work.

If the approval response is lost, compatible panes retry the same claim up to twice. The same session is available for recovery for up to 20 seconds from issuance, within the original two minutes. Recovery ends on the first authorized summary request, cancellation, revocation, code reissue, replacement or server restart. Retries never extend the session.

The server cannot identify the requesting app. Only approve a request you started in the pane if both six-digit numbers match. Windows approval expires after two minutes. Only the PC dashboard can issue or revoke a fallback code. Use it once within two minutes. The pane keeps the session in memory for up to eight hours. Disconnect clears the view. Revoke on the PC to invalidate the session. Issuing another code or restarting the server also invalidates it. The iPhone dashboard can mark work handled but cannot pair. Requests exclude conversation-only estimates.

Optional PC question discovery is off by default. When enabled, loading or manually refreshing the PC dashboard can send excerpts from local Codex and Claude Code chats, including unregistered sessions, to the Typesafe Jev API. Each request includes up to 550 characters per message, with up to four later messages for context. Redaction is incomplete. Leave it off if any chat must stay local. With phoneQuestionDiscovery also enabled, the registered Tailscale phone can request the same scan on the PC and view metadata including project names and session IDs. Conversation text and API credentials stay out of the results. The summary bridge and agent view receive no extra results.
