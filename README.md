# ai-review

AI code review on `git push`, set up once per developer machine. Works with the Claude, Cursor or Antigravity CLI.
The review rules come from a skill file on your machine. The installer asks for its path.
To change it later, run `install.sh --skill-file PATH`.

When a review has findings, the report (`.git/ai-review/ai-review-report.md`) opens in VS Code as a Markdown
preview. To stop it opening: `git config --global aireview.openReport false`.

In the review menu, `fix <n>` or `fix all` has the AI edit your working tree to fix findings (Claude CLI only; it can
edit files but run no commands). Check the result with `git diff`, then press `r` to review it.

Installation and daily use: see the `setup_guide` document.

```sh
git clone git@github.com:Ennovative-Genix/ai-review.git ~/.ai-review
~/.ai-review/install.sh --tool claude   # or cursor, antigravity
```

Verification status: Claude has been tested with a real review. Cursor and Antigravity have only been tested
against stand-in CLIs.

Tests: `node --test test/*.test.mjs`
