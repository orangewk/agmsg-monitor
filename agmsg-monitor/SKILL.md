---
name: agmsg-monitor
description: このPCのagmsg全チームの未読、双方の未読、返信待ち、同文反復の候補を一度に確認する。業務の詰まりの調査やチーム別の状況確認に使う。
---

PowerShell で次のコマンドを1回実行する。

```powershell
node "$HOME/.agents/skills/agmsg-monitor/check.mts"
```

特定のチームだけを表示するときは末尾にチーム名を1つ付ける。本文や会話リンクは返さない。

- checked は集計対象のチーム数。incomplete に載るチームではmissing に示す情報（members は名簿、messages は交信履歴、unread は未読）を取得できていない。取得失敗を「詰まりなし」と扱わない。
- candidates は候補。unread は未読、mutual は双方に未読、reply は逆方向の連絡が見つからない依頼、repeat は同文の反復。別経路で解決している場合や過去の反復もある。
- 送受信者と時刻を根拠に、必要な場合だけ担当チームで状況を確認する。候補だけを理由に催促や停止を実行しない。
- サーバーが停止中なら取得できないことを伝える。繰り返し照会しない。
