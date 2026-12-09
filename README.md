# ai-review

AI code review on `git push`, set up once per developer machine. Works with the Claude, Cursor or Antigravity CLI.
The review rules come from a skill file on your machine. The installer asks for its path.
To change it later, run `install.sh --skill-file PATH`.

When a review has findings, the report (`.git/ai-review/ai-review-report.md`) opens in VS Code as a Markdown
preview. To stop it opening: `git config --global aireview.openReport false`.

The review menu is driven with the arrow keys: ↑/↓ to move, Enter to select, Esc to go back. Pick a finding to see
its details, open it in VS Code, accept it with a justification, or have the AI fix it; "Fix all with AI" fixes every
finding that is not accepted. Fixing works with the Claude CLI only: it can edit files but run no commands. Check the
result with `git diff`, then choose "Re-review".

Accepting a Critical or High finding commits your justification as a readable `Review-Accepted` block (severity,
location, issue, JUSTIFICATION, who accepted it) and pushes it. Commits made by earlier versions are still recognised.

Without a terminal (scripts, CI) the menu takes typed commands instead: `<n>`, `o <n>`, `a <n>`, `fix <n>`,
`fix all`, `r`, `q`.

Installation and daily use: see the `setup_guide` document.

```sh
git clone git@github.com:Ennovative-Genix/ai-review.git ~/.ai-review
~/.ai-review/install.sh --tool claude   # or cursor, antigravity
```

Verification status: Claude has been tested with a real review. Cursor and Antigravity have only been tested
against stand-in CLIs.

Tests: `node --test test/*.test.mjs`
