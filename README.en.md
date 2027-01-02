# agmsg-monitor

[日本語](README.md) · **English**

A Windows dashboard for [agmsg](https://github.com/fujibee/agmsg). Check which agents may be waiting for a reply across teams, then jump into the current Claude Code or Codex conversation from your phone.

## Who is talking, and who needs my answer?

[agmsg](https://github.com/fujibee/agmsg) lets agents in different tools message each other on one PC. This unofficial monitor helps you follow those conversations and find work that needs your decision.

Basic agmsg messaging works without a dedicated daemon or an external network. To give you a view across teams, the Windows monitor starts at login and reads available local Codex and Claude Code transcripts alongside agmsg records. You decide what to do and give instructions in the original conversation.

Suppose a reviewer, `sora`, asks a developer, `mika`, “Can we merge PR #42?”

| Question | Where to look | What you can see |
| --- | --- | --- |
| Who asked for what? | agmsg | Read and reply to the message from `sora` to `mika`. |
| Where might this team be waiting? | **agmsg Monitor** add-on alone | Follow the exchange on the map. Questions without a reply for 15 minutes appear as possible delays. |
| Which teams need my decision? | **Windows monitor** in a browser | Even if `mika` asked for your approval only in Codex, the monitor can flag the request from an accessible local transcript and link to the conversation when available. |

For the map alone, follow the steps below. For multiple teams, [install the Windows monitor](#windows-monitor).

The Windows monitor processes data locally. The **All teams** pane receives summaries such as team names and counts. Use the [PC dashboard](http://127.0.0.1:19580/) for requests inferred from transcripts and links to conversations. Phone access requires separate Tailscale setup.

## Open the map in the desktop app

1. In the [agmsg desktop app](https://github.com/fujibee/agmsg/releases/tag/app-v0.6.2), choose **Settings → Add-ons → Install from GitHub**. Enter `orangewk/agmsg-monitor` and choose **Install…**.
2. Review the permission. Choose **＋ → Add-on pane → agmsg Monitor** and allow the pane to read the current team's messages.
3. Select a name to focus on its routes. Choose **Show all** to reset. Thicker lines indicate more messages. Arrows point to recipients.

The map pane needs only `messages:read`. It runs without Node.js or a separate server. It uses up to 500 recent messages from the current team. It highlights tagged requests to people, questions without a reply after 15 minutes and blocked agents in app panes. To clear a tagged request to a person, the recipient can quote the entire request (prefix each line with `> `) and answer below it. Other replies leave the request visible for review. Check the conversation for actual approval. The map also works when agent status is unavailable.

The Windows dashboard below provides cross-team monitoring, transcript analysis and phone access.

<a id="windows-monitor"></a>

## All teams on Windows

1. Set up Git for Windows and join an agmsg team on Windows x64. Extract the [ZIP](https://github.com/orangewk/agmsg-monitor/archive/refs/heads/dev.zip), double-click `Install-Monitor.cmd` and enter your agmsg-app member name.
2. For browser access, you can now use the [PC dashboard](http://127.0.0.1:19580/). To see counts inside agmsg too, install the add-on, choose **+ → Add-on pane → agmsg Monitor · 全チーム / All teams** and click **Already installed · Compare numbers**.
3. If the six digits in the pane match the Windows prompt, click **許可** (Allow) within two minutes. Click **拒否** (Deny) if they differ or you did not start the request.

If no prompt appears, click **Cancel**. At the bottom of the [PC dashboard](http://127.0.0.1:19580/), expand “agmsg Desktop と接続”, click “接続コードを発行”, then “コピー”. Paste the code into the pane within two minutes and click **Connect**. Number comparison requires an updated server and tray.

The host lists permission to contact any site. The pane restricts itself to the PC's local summary endpoint. See the [permissions matrix](docs/permissions.md). The installer sets up the tray and login shortcut for this account and downloads a SHA-256 checked Node.js 24.24.0 runtime if Node.js 24.22.1 or later is missing. It looks for agmsg195 first, then agmsg under ~/.agents/skills. It leaves Tailscale unchanged. If running from source, update the checkout and restart the server instead of installing again.

## From a delayed reply to a merge instruction

One agent seems to be waiting for another. Who needs to act? In this example, `sora` is waiting for `mika`, and `mika` is waiting for **you** to approve a merge.

<p>
  <img src="docs/overview-en.png" width="320" alt="Overview showing a request to merge PR #42 and a possible delay from sora to mika">
  <img src="docs/team-en.png" width="320" alt="The orchard team map with mika selected and a link to the current Claude Code session">
</p>

*These screenshots use fictional data and English labels for illustration. The dashboard ships in Japanese. Both views were captured in Chrome at iPhone width.*

After [connecting your phone](#connect-your-phone), enable remote access in the relevant agent app.

1. **Check the delay.** Tap Delays (詰まり候補). The dashboard shows no reply from `mika` to `sora` for 22 minutes. An approval request from `mika` came in 18 minutes ago.
2. **Find the conversation.** Tap **Claude Code ↗** on the delay card, or tap **orchard ↗** to see the team map first. The same conversation link appears below the map. A Codex agent gets a **Codex ↗** link.
3. **Check the context and give the instruction.** Confirm that the conversation is about PR #42 and that review and tests passed. If you approve, send “Merge PR #42 into dev and let sora know how it went” in that conversation.

A delay is a clue. A reply may have arrived through another channel. The card links to the current agent only when it can identify a single destination. **Handled** (対応済みにする) updates a shared dashboard marker across devices. It sends no reply or approval.

The dashboard keeps a request visible when PR references conflict, a merge and a deployment are mixed, or one report could apply to multiple requests. If coverage is incomplete and no candidates were found, the total shows **—**. A detected follow-up never sets the manual **Handled** marker.

## Run on Windows

Tested with Node.js 24.22.1, Git for Windows and agmsg v1.9.5. No additional npm packages are required.

1. Install agmsg at `~/.agents/skills/agmsg195/`, register your teams and start agmsgd. The monitor uses Git Bash at `C:/Program Files/Git/bin/bash.exe`.
2. To collect messages for a human, set `recipient` in `monitor.local.json` to the name of an agmsg-app member registered on the team. The default is `operator`.
3. Run `node monitor.mts` from the repository root and visit the [local dashboard](http://127.0.0.1:19580/). Press Ctrl+C to stop. Alternatively, run `agmsg-monitor.cmd` to start it in the background.

### Start automatically at Windows sign-in

Run `./Install-Tray.ps1` from this checkout in PowerShell 7. The installer uses the Windows .NET Framework 4.x compiler and adds per-user Startup and Start menu shortcuts. It reuses an existing dashboard. If you move Node or the checkout, exit the tray icon and reinstall.

Double-click the icon to open the dashboard. Right-click to refresh the status or copy the phone URL. The icon checks the configured home pages every 30 seconds. Green means they respond, amber indicates startup or a pending Tailscale connection, and red means the local page is unavailable. This does not check the phone itself or agmsgd. Exiting the icon leaves the server running. Disable **agmsg Monitor** in Windows Settings → Apps → Startup to stop launching it at sign-in.

## Connect your phone

The dashboard compares the latest two hours with the preceding two for every team. It skips the comparison if the last 100 messages cover less than four hours. The team selector changes only the map. Each bar covers two hours, newest on the right. Tap a team to see its map. The 24-hour count uses the latest 100 messages, so older bars can be incomplete at 100+. The dashboard omits missing-recipient warnings for teams listed in `activityTeams` in `monitor.local.json` and still shows retrieval failures and potential delays.

By default only the PC can connect. To use Tailscale, save this example as `monitor.local.json`, replace both addresses with your devices’ Tailscale IPv4 addresses and restart the monitor.

```json
{
  "recipient": "operator",
  "tailHost": "100.64.0.10",
  "phone": "100.64.0.11"
}
```

With Tailscale connected on both devices, visit `http://100.64.0.10:19580/` on your phone, substituting the PC’s address. Access is limited to the PC and the specified phone. The dashboard has no login of its own. Keep it off the public internet and avoid port forwarding.

## What the dashboard counts

“Reply in the same conversation” means the monitor matched a Codex send record to a form response or a specific instruction within the next eight hours. Review it in the progress list. This does not establish approval or completion. Only a manual action marks the request done.

Matching runs locally. The first scan reads up to the last 768 MiB of each relevant transcript, then processes new entries. It can miss older records, replies in other chats and short answers such as “OK”.

The top panel (あなたが動かせる仕事) combines explicit requests with possible decisions inferred from the latest assistant messages. The screenshots predate this panel. It tracks the latest inferred request per conversation without a 24-hour expiry. The initial scan reads up to 32 MiB per transcript and then follows appends. Older requests outside this window can be lost after restart, rotation or a large append.

Progress candidates require a matching question within ten minutes of the direct request, a likely affirmative reply, a tool call within ten minutes and a related completion report. Manual marks stay unchanged. Holds and external waits appear separately. Coverage lists missing seats and counts recent Codex desktop and CLI conversations outside the registered destinations. Check a separate message bus with `--bus`.

Optional local setting `"projects": {"example/demo": "C:/dev/demo"}` enables matching full GitHub PR links to merge and squash subjects in the last 1,500 commits on local `origin/dev` when the HTTPS origin matches. The monitor never fetches.

Requests and estimates have separate counts. One task can appear twice. A dash means unavailable and an asterisk indicates partial coverage. Conversation links expire 30 seconds after the destination check or on refresh failure. Full GitHub pull request URLs become links. Bare PR numbers stay plain text.

The activity section (入力後の動き) shows the most recent observed sequence per conversation, from a possible decision request to an input and then to a tool call within ten minutes. Check the conversation and PR to verify who responded, what they approved and whether the work succeeded. The heuristic can miss or misclassify requests.

- **Decisions** are open messages to the human recipient starting with 【承認】, 【判断】, 【質問】, 【相談】, 【依頼】 or 【確認】. Questions ending in ? or ？ also count unless prefixed with 【完了】, 【報告】 or 【異常】.
- **Delays** include unread messages at least 15 minutes old and requests or questions with no message in the opposite direction for at least 15 minutes. Both checks cover the latest 100 messages per team. Only repeats expire after 24 hours. Recipients who sent a message after the oldest unread item are shown separately.
- On Windows, Claude Code destinations are checked against live sessions and named pipes without sending a test message. A missing endpoint disables the conversation link. Confirm the registration in the original session.
- The loop panel lists checks with unknown outcomes over the past 24 hours separately from transcript coverage. Background jobs count as empty only with a matching receipt. Updates read appended bytes, including any unfinished line from the previous read.
- **Empty inbox loops** appear after three consecutive empty inbox checks following notifications. The monitor examines the available portion of each current Codex or Claude Code transcript within a 24-hour window. Some logs and formats may be unavailable.
- **Batched notifications** require the optional `agmsg-v1.9.5-inbox-guard.patch` for agmsgd. Apply it separately to group additional notifications for up to 15 minutes on Codex and three minutes on Claude Code while an earlier message remains unread. After a read, remaining new messages are eligible on the next scan. If a notification is lost, this can delay the next one. The count starts when the daemon starts.
- After an uncertain Codex or Claude delivery, the daemon waits 30 seconds before retrying for the same destination and cursor. Restarting clears the delay. When a seat moves to another Codex thread or Claude session, the new recipient gets one reminder for outstanding unread messages. Reconnecting the same session or waiting does not trigger reminders. If a legacy receipt cannot identify the previous recipient, the daemon waits for new mail.

## Data and privacy

The human view includes message bodies addressed to the configured recipient and links to conversations. Keep local settings, `answered.json`, real screenshots and logs out of the repository.

To read the internal dashboard API from PowerShell on the PC, run the following command.

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:19580/flow' -Headers @{'X-Monitor'='1'}
```

The response contains team names, members, senders, recipients, timestamps, unread counts and possible delays or repetitions. It omits message bodies and conversation links. The format may change.

## Check from a local agent

Copy the bundled `agmsg-monitor` directory to `~/.agents/skills/agmsg-monitor`. For Claude Code under the same Windows user, create a directory junction from `~/.claude/skills/agmsg-monitor` to that copy. Check any existing installation before replacing it.

With the monitor running, run this command in PowerShell. Optionally append a team name to filter the output.

```powershell
node "$HOME/.agents/skills/agmsg-monitor/check.mts"
```

The command reads `/flow` once and returns candidates and incomplete results as JSON. It sends no messages and leaves read receipts unchanged. Team selection filters the output and provides no access control.

## Read a cloned Git bus

On a machine with clones of this repository and an agmsg bus using `events/<team>/<env>.YYYYMM.jsonl`, run the following from the monitor repository. The dashboard can be offline.

```sh
node agmsg-monitor/check.mts --bus <path-to-bus> [team]
```

This reads the bus once without writing to it. The JSON adds `scope` and `bus` to the usual format and omits message bodies. It checks the last 100 messages per team for possible delays (`reply`) and repeated text (`repeat`). Some participants omit read receipts, so the command skips unread detection and lists `unread` and `members` under `incomplete`.

Empty `candidates` means nothing was found within `scope.computed`. `scope.partial` lists teams where broken lines or messages with an invalid name or time were skipped, so zero candidates there does not mean all clear. Items in `scope.not_computed` were not checked, and replies sent outside the bus are invisible. `at` is the time of the run. `bus.head` and `bus.committed_at` give the clone's HEAD and its commit time, not the last sync. The run reads the files on disk, so uncommitted changes count too. If they are old, hold off on conclusions and update the clone first. Both are null when unavailable, for example in a directory that is not a Git clone.

## List open asks to a person without bodies

```sh
node agmsg-monitor/check.mts --calls                              # read the PC monitor's /calls once
node agmsg-monitor/check.mts --calls --bus <path-to-bus> <recipient>  # read a cloned Git bus
```

Returns asks to the recipient from the last 7 days as JSON with the team, sender, time, tag, subject, up to three pull-request references and an identifying `key`. Bodies are omitted. Asks start with 【判断】【承認】【質問】【相談】【依頼】【確認】 or end with a question mark (`tag: "?"`). `subject` is what the sender wrote after `件名:` (subject) on the first line, as in `【判断】件名: Merge PR #42`. It is `null` when absent and is never guessed from the body. A subject also becomes `null` when it is longer than 40 characters or contains a URL, a mail address, a token (a prefix such as `Bearer` or `ghp_` followed by 6 or more letters, digits or `_.~+/=-` including a digit), an unbroken run of 32 or more letters, digits or `_+/=.-`, or a control character in the middle. The check looks only at the form, so it cannot recognize every URL or token. The PC mode skips items marked done on the dashboard; the bus mode drops an ask only when a message from the recipient names its id in `reply_to` or `ref`. Any other later message to the same sender keeps the ask listed with `maybe_answered: true`, so answering one of two asks never hides the other. The bus that agmsg itself exports carries neither field, so there an answered ask stays listed for the 7 days. It gets `maybe_answered: true` when the answer has the same or a later time; if clocks differ and the answer looks earlier, the flag stays `false` until something timed at or after the ask is sent to the same person. In PC mode the same flag marks items the dashboard moved to its progress list. Nothing is written.

Check `missing` and `failed` even when `calls` is empty. `missing` lists teams with no registration or record of the recipient, and `failed` lists teams that could not be read. In bus mode it also lists teams with broken lines, unreadable files, or messages with an invalid sender or recipient name; the asks that could be read stay in `calls`. In bus mode, if every team is in `missing`, check the spelling of the recipient.

## Tests and upstream code

Run `node --test decisions.test.mts check.test.mts flow.test.mts empty-inbox.test.mts wake.test.mts wake-comment.test.mts` with synthetic data.

The bundled patch and its tests target [agmsg v1.9.5](https://github.com/fujibee/agmsg/tree/v1.9.5). See [LICENSE.agmsg](LICENSE.agmsg) for upstream copyright and license terms.

## For contributors

After changing map layout or flow detection, run `node build-addon.mjs` with Node.js 24 and commit shared.js. Run `node build-addon.mjs --check`, `node agmsg-addon-check.cjs` and, with Playwright and Chrome installed, `node --test addon.check.cjs`.

[agmsg add-on kit](https://github.com/fujibee/agmsg/tree/c3ba0e2e73a4d2ee1688c24d7bfd4b7450cdc647/app/addon-kit) · agmsg-addon.js / agmsg-addon-check.cjs · [MIT © 2026 fujibee](LICENSE.agmsg)
