# ai-review

AI code review on `git push`, set up once per developer machine. Works with the Claude, Cursor or Antigravity CLI.
The review rules come from `SKILL.md` in the install folder, so updating that file (for example with
`git ai-review update`) updates the rules. To use another file instead: `install.sh --skill-file PATH`. To go back to
`SKILL.md`: `git config --global --unset aireview.skillFile`.

When a review has findings, the report (`.git/ai-review/ai-review-report.md`) opens in VS Code as a Markdown
preview. To stop it opening: `git config --global aireview.openReport false`.

The review menu is driven with the arrow keys: ↑/↓ to move, Enter to select, Esc to go back. Pick a finding to see
its details, open it in VS Code or accept it with a justification. Fix findings yourself, then choose "Re-review".

Accepting a Critical or High finding commits your justification as a readable `Review-Accepted` block (severity,
location, issue, JUSTIFICATION, who accepted it) and pushes it. Commits made by earlier versions are still recognised.

## When the AI tool fails

A usage limit, an expired sign-in, a timeout or an unreadable answer does **not** block your push: it goes through
**without a review**. In a terminal, the tool adds a `not reviewed, AI review failed` commit with the error and pushes
it (Git then reports "failed to push" for your original command). Elsewhere, such as a GUI client, the push goes through
unchanged and the failure is recorded with a later push. The PR description shows the gate as incomplete.

The code from such a push is not reviewed later by itself. These still block: findings from an earlier review in the same
run, a missing skill file or AI tool setting, and any error from `git ai-review`, which pushes nothing.

## Review history in the pull request

The tool records what the AI raised and what became of it (open, fixed with the fixing commit, or accepted with the
justification), and a GitHub action writes that into the PR description.

**How it travels.** When a push has something new to record, the tool adds an empty commit holding the data, stops your
`git push` and pushes that commit itself. Git then reports "failed to push" for your original command: that is expected.
This happens only in a terminal, when you push one branch that is checked out. Otherwise the history waits on your
machine for a later push. To keep it out of your commits: `git config aireview.auditLog false` (add `--global` for all
repositories). Justifications are still committed.

**Several developers** can push to one branch. Each commit adds to the history, and your review can mark a colleague's
issue as fixed. An issue counts as fixed only when the review no longer reports it and the flagged line is gone, so a
line moved to another file can show as fixed.

**Set up each reviewed repository once:** copy [ai-review-audit.yml](actions/audit-log/ai-review-audit.yml) to
`.github/workflows/`. In this repository, allow the organisation's other repositories to use its actions (Settings →
Actions → General → Access). The action replaces only its own part of the description, between the `ai-review:start`
and `ai-review:end` comments. Pull requests from forks are skipped.

The section is an audit log: a header with the gate status, a summary scorecard, a ledger of every issue with its
status and resolution, and the review passes in order. Times are shown in `Asia/Kolkata`; change it with the action's
`timezone` input.

**Without the action,** read the commit message: it starts with an `AI REVIEW SUMMARY` (gate status, counts, what
changed and what is still open), followed by the same data as JSON, which the action reads.

A squash merge may copy the data into the merge commit message, and rewriting pushed history can drop earlier records.
The history helps reviewers; anyone who can push can write it, so it is not a gate.

Without a terminal (scripts, CI) the menu takes typed commands instead: `<n>`, `o <n>`, `a <n>`, `r`, `q`.

Installation and daily use: see the `setup_guide` document.

```sh
git clone git@github.com:Ennovative-Genix/ai-reviewer.git ~/.ai-review
~/.ai-review/install.sh
```

The installer asks which AI tool to use: pick it with the arrow keys. Run it again to switch. In scripts, name the tool
with `--tool claude|cursor|antigravity`.

## Uninstall

Run the uninstaller first, because it lives in the install folder, then delete the folder:

```sh
~/.ai-review/install.sh --uninstall
rm -rf ~/.ai-review
```

This removes the global hooks setting (`core.hooksPath`, only if it points at this tool), the `git ai-review` command,
all `aireview.*` settings and the VS Code report-preview setting. Check with
`git config --global --get core.hooksPath`, which should print nothing.

Optional cleanup:
- Each repository you pushed from has a `.git/ai-review/` folder with saved reviews and reports. It is never committed
  and is safe to delete.
- Settings made on a single repository stay until you run `git config --local --remove-section aireview` there.
- Commits already pushed with `Review-Accepted` blocks or review history stay in the history. Remove the workflow
  file from a repository to stop updating its PR descriptions.

To skip the review without uninstalling: `git push --no-verify` for one push, or `git config aireview.enabled false`
for one repository (add `--global` for all of them).

Verification status: Claude has been tested with a real review. Cursor and Antigravity have only been tested
against stand-in CLIs.

Tests: `node --test test/*.test.mjs`
