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
- 送受信者と時刻を根拠に、必要な場合だけ担当チームで状況を確認する。active が true の未読は、受信者が最古の未読より後に送信した記録あり。依頼への対応は未確認。候補だけを理由に催促や停止を実行しない。
- サーバーが停止中なら取得できないことを伝える。繰り返し照会しない。
- PC の外(クラウドのセッションなど)では、clone した agmsg の git 掲示板を `--bus` で読む。`node agmsg-monitor/check.mts --bus <掲示板のパス> [チーム名]`。返すのは返信待ち(reply)と同文の反復(repeat)だけで、既読を書かない参加者がいるため unread と members は incomplete になる。candidates が0件でも、分かるのは scope.computed の範囲だけで、scope.partial のチームは壊れた行を読み飛ばしている。別経路の返答も見えない。bus.committed_at は HEAD のコミット日時で、同期した時刻ではない。古ければ判定を保留し、null なら鮮度は不明と伝える。
- 人間宛ての未対応の依頼は `--calls`(PC のモニター)か `--calls --bus <掲示板のパス> <宛先名>` で、チーム・送り主・時刻・札・件名(1行目の「【判断】件名: 短い件名」。ない場合と、40字を超えるか URL・メールアドレス・トークンなどを含む場合は null)・PR 番号・key だけを返す。本文は返さない。maybe_answered が true の件は返事済みの可能性があるので会話で確かめる。calls が空でも、missing（宛先の登録や記録がない）と failed（読み取り失敗）のチームは「依頼なし」と扱わない。

## 改善案

使っていて困った点や改善案があれば、agmsg-monitor の開発担当に「【agmsg-monitor 改善案】困ったこと → こうなると助かる」と一言送ってよい。返信を待たずに作業を続ける。

宛先が分からなければ、PC 内の `~/.agents/skills/agmsg-monitor/feedback.md` に同じ内容を1行追記する。本文の引用や個人情報は省く。開発担当は改修時にこのファイルがあれば確認する。
