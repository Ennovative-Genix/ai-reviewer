#!/usr/bin/env bash
# One-time setup of the global AI pre-push review on a developer machine.
set -euo pipefail

dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
usage="Usage: install.sh [--tool claude|cursor|antigravity] [--bin PATH] [--skill-file PATH (default: SKILL.md here)]
       install.sh --uninstall"

fail() {
  echo "ai-review: $*" >&2
  exit 1
}

# Prints the first of the given commands or paths that is executable.
find_bin() {
  local candidate
  for candidate in "$@"; do
    command -v "$candidate" 2>/dev/null && return 0
  done
  return 1
}

find_tool() {
  case $1 in
    claude) find_bin claude "$HOME/.local/bin/claude" ;;
    cursor) find_bin cursor-agent "$HOME/.local/bin/cursor-agent" agent "$HOME/.local/bin/agent" ;;
    antigravity) find_bin agy "$HOME/.local/bin/agy" "$HOME/.gemini/bin/agy" ;;
    *) fail "unknown tool '$1'. $usage" ;;
  esac
}

tool='' bin='' skill_file='' uninstall=0
while (($#)); do
  case $1 in
    --tool) tool=${2:?"$usage"} && shift 2 ;;
    --bin) bin=${2:?"$usage"} && shift 2 ;;
    --skill-file) skill_file=${2:?"$usage"} && shift 2 ;;
    --uninstall) uninstall=1 && shift ;;
    *) fail "$usage" ;;
  esac
done

command -v git >/dev/null || fail "Git is not installed."
current=$(git config --global --get core.hooksPath || true)

if ((uninstall)); then
  [[ $current == "$dir/hooks" ]] && git config --global --unset core.hooksPath
  git config --global --unset alias.ai-review || true
  git config --global --remove-section aireview 2>/dev/null || true
  if command -v node >/dev/null; then node "$dir/bin/editor.mjs" off; fi
  echo "Removed. You can now delete $dir."
  exit 0
fi

node=$(command -v node) || fail "Node.js 18 or newer is required."
"$node" -e 'process.exit(parseInt(process.versions.node) >= 18 ? 0 : 1)' || fail "Node.js 18 or newer is required."
[[ -z $current || $current == "$dir/hooks" ]] ||
  fail "core.hooksPath is already set to '$current'. Remove it first: git config --global --unset core.hooksPath"

if [[ -z $tool ]]; then
  configured=$(git config --global --get aireview.tool || true)
  found=()
  for candidate in claude cursor antigravity; do
    find_tool "$candidate" >/dev/null && found+=("$candidate")
  done
  if [[ -t 0 && -t 2 ]]; then
    # The ${found[@]+...} form keeps an empty list from failing under `set -u` in older Bash.
    tool=$("$node" "$dir/bin/pick-tool.mjs" "$configured" ${found[@]+"${found[@]}"}) ||
      fail "no AI tool was selected, so nothing was changed."
  elif [[ -n $configured ]]; then
    tool=$configured
  else
    ((${#found[@]} == 1)) || fail "choose the AI tool with --tool (found: ${found[*]:-none})."
    tool=${found[0]}
  fi
fi
if [[ -z $bin ]]; then
  bin=$(find_tool "$tool") || fail "the $tool CLI was not found. Install it and sign in, or pass --bin."
fi
find_bin "$bin" >/dev/null || fail "$bin is not executable."

# The review rules are SKILL.md in this folder, unless another file is given.
if [[ -n $skill_file ]]; then
  [[ -f $skill_file ]] || fail "$skill_file does not exist."
  git config --global aireview.skillFile "$(realpath -- "$skill_file")"
fi
"$node" "$dir/bin/review.mjs" skill || fail "the review skill cannot be loaded, so nothing was enabled."

git config --global aireview.tool "$tool"
git config --global aireview.bin "$bin"
git config --global aireview.node "$node"
git config --global alias.ai-review "!sh '$dir/bin/run'"
git config --global core.hooksPath "$dir/hooks"
"$node" "$dir/bin/editor.mjs" on || echo "ai-review: could not set up the report preview." >&2

echo
"$node" "$dir/bin/review.mjs" check || fail "installed, but the check above failed."
echo
echo "Installed. Pushes to Ennovative-Genix repositories are now reviewed by $tool."
