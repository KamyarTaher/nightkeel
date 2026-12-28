#!/usr/bin/env bash
# Run from any directory. The default path needs no key, RPC, browser, wallet or network.
set -euo pipefail
cd -- "$(dirname -- "$0")"
case "${1:-}" in
  ""|--fork) ;;
  *) echo "Usage: bash verify.sh [--fork]" >&2; exit 2 ;;
esac
export DENO_DIR="$PWD/watcher/.deno" DENO_NO_UPDATE_CHECK=1
sources=(watcher/*.ts watcher/test/*.ts)
page=(web/*.js web/test/*.mjs)
offline=(--no-config --cached-only --no-lock --deny-env --deny-net)
deno fmt --no-config --line-width 110 --check "${sources[@]}" "${page[@]}" watcher/package.json
deno lint --no-config "${sources[@]}" "${page[@]}"
deno check --no-config --cached-only --no-lock "${sources[@]}"
deno test "${offline[@]}" watcher/test/ web/test/
deno run "${offline[@]}" watcher/run.ts
deno run "${offline[@]}" watcher/run.ts --vector | cmp - spike/test/fixtures/settlement.json
echo "Watcher settlement matches the Foundry input byte for byte."
cd spike
# Without its config Forge finds nothing to compile and still exits 0.
[[ -f foundry.toml ]] || { echo "spike/foundry.toml is missing" >&2; exit 1; }
forge fmt --check src test
if [[ "${1:-}" == "--fork" ]]; then
  forge test -vv
else
  forge test --offline --no-match-contract RescueForkTest -vv
fi
