# Windows での送受信と重いテストの実行

## agmsg の送受信

`agmsg-v1.9.5-windows-latency.patch` は agmsg v1.9.5 系への任意の変更です。モニターの起動だけでは適用されません。Git Bash でマーカーがない場合の親プロセス探索を省き、パス照合に使う外部プロセスを減らします。Claude Desktop ではセッション、世代、登録先、種類が一致する場合に席情報の再書き込みを省きます。ロックの強制解除は行いません。

対象の agmsg ディレクトリで、パッチの絶対パスを `PATCH` に設定してから `git apply --check "$PATCH" && git apply "$PATCH"` を実行します。戻す場合は `git apply -R --check "$PATCH" && git apply -R "$PATCH"` を使います。更新で適合しなくなったときは適用を見送ります。

回帰テストは空の使い捨てディレクトリに、変更後の `scripts/` と `windows-latency.test.sh` だけをコピーして実行します。Git Bash でそのディレクトリへ移動し、次を実行してください。終了後はテスト用ディレクトリを片づけます。

```bash
touch .disposable-test
HOME="$PWD" SKILL_DIR="$PWD" AGMSG_STORAGE_PATH="$PWD/db" CLAUDE_CONFIG_DIR="$PWD/.claude" bash windows-latency.test.sh
```

## CPU を長く使うテスト

PowerShell 7 で重いテストを起動するときに使います。例は npm のブラウザテストです。

```powershell
& ./Invoke-HeavyCpu.ps1 -Program npm.cmd -Arguments @('run','test:browser','--','--maxWorkers=4')
```

同じ Windows ログインセッションで、このスクリプト経由の処理を一つずつ実行します。起動順の保証やCPU使用率の上限はありません。直接起動した処理と、起動元の終了後も残る子プロセスは対象外です。テストコマンドの終了コードを返します。常駐処理や agmsg の送受信は直接実行します。
