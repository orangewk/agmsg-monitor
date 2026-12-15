# agmsg-monitor

[日本語](README.md) · **English**

A Windows dashboard for [agmsg](https://github.com/fujibee/agmsg). Check which agents may be waiting for a reply across teams, then jump into the current Claude Code or Codex conversation from your phone.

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

## Run on Windows

Tested with Node.js 24.22.1, Git for Windows and agmsg v1.9.5. No additional npm packages are required.

1. Install agmsg at `~/.agents/skills/agmsg195/`, register your teams and start agmsgd. The monitor uses Git Bash at `C:/Program Files/Git/bin/bash.exe`.
2. To collect messages for a human, set `recipient` in `monitor.local.json` to the name of an agmsg-app member registered on the team. The default is `operator`.
3. Run `node monitor.mts` from the repository root and visit the [local dashboard](http://127.0.0.1:19580/). Press Ctrl+C to stop. Alternatively, run `agmsg-monitor.cmd` to start it in the background.

## Connect your phone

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

The top panel (あなたが動かせる仕事) combines explicit requests with possible decisions inferred from the latest assistant messages. The screenshots predate this panel. It checks up to 8 MiB per conversation over the last 24 hours. Requests and estimates have separate counts. One task can appear twice. A dash means unavailable and an asterisk indicates partial coverage. Conversation links expire 30 seconds after the destination check or on refresh failure. Full GitHub pull request URLs become links. Bare PR numbers stay plain text.

The activity section (入力後の動き) shows the most recent observed sequence per conversation, from a possible decision request to an input and then to a tool call within ten minutes. Check the conversation and PR to verify who responded, what they approved and whether the work succeeded. The heuristic can miss or misclassify requests.

- **Decisions** are open messages to the human recipient starting with 【承認】, 【判断】, 【質問】, 【相談】, 【依頼】 or 【確認】. Questions ending in ? or ？ also count unless prefixed with 【完了】, 【報告】 or 【異常】.
- **Delays** include unread messages at least 15 minutes old and requests or questions with no message in the opposite direction for at least 15 minutes. Reply and repetition checks cover the most recent 100 messages per team within 24 hours.
- **Empty inbox loops** appear after three consecutive empty inbox checks following notifications. The monitor examines the last 8 MiB of each current Codex or Claude Code transcript within a 24-hour window. Some logs and formats may be unavailable.
- **Batched notifications** require the optional `agmsg-v1.9.5-inbox-guard.patch` for agmsgd. Apply it separately to group additional notifications for up to three minutes while an earlier one remains unread. The count starts when the daemon starts.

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

This reads the bus once without writing to it. The JSON uses the same format and omits message bodies. It checks the last 100 messages per team for possible delays (`reply`) and repeated text (`repeat`). Some participants omit read receipts, so the command skips unread detection and lists `unread` and `members` under `incomplete`.

## List open asks to a person without bodies

```sh
node agmsg-monitor/check.mts --calls                              # read the PC monitor's /calls once
node agmsg-monitor/check.mts --calls --bus <path-to-bus> <recipient>  # read a cloned Git bus
```

Returns asks to the recipient from the last 7 days as JSON with the tag, sender, team, time and up to three pull-request references. Bodies are omitted. Asks start with 【判断】【承認】【質問】【相談】【依頼】【確認】 or end with a question mark (`tag: "?"`). The PC mode skips items marked done on the dashboard; the bus mode drops an ask only when a later message from the recipient names its id in `reply_to` or `ref`. Any other later message to the same sender keeps the ask listed with `maybe_answered: true`, so answering one of two asks never hides the other. Nothing is written.

## Tests and upstream code

Run `node --test decisions.test.mts check.test.mts flow.test.mts empty-inbox.test.mts` with synthetic data.

The bundled patch and its tests target [agmsg v1.9.5](https://github.com/fujibee/agmsg/tree/v1.9.5). See [LICENSE.agmsg](LICENSE.agmsg) for upstream copyright and license terms.
