# ai-review

AI code review on `git push`, set up once per developer machine. Works with the Claude, Cursor or Antigravity CLI.
The review rules come from `skills.md` in `Ennovative-Genix/prompt-framework`.

Installation and daily use: see the `setup_guide` document.

```sh
git clone git@github.com:Ennovative-Genix/ai-review.git ~/.ai-review
~/.ai-review/install.sh --tool claude   # or cursor, antigravity
```

Verification status: Claude has been tested with a real review. Cursor and Antigravity have only been tested
against stand-in CLIs.

Tests: `node --test test/*.test.mjs`
