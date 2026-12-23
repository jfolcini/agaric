# shellcheck shell=bash
# The e2e area vocabulary, sourced by `e2e-related.sh` (the specs a change can
# affect, per lane) and `classify-changes.sh` (the smoke specs a PR's UI paths
# run). Every top-level test or describe title in `e2e/` and `e2e-tauri/` ends
# with its area tags, `… @editor @pages`; `scripts/e2e-related.test.mjs` fails a
# spec without a known one.

# `<area>: <words>`. A path takes every area one of whose words it contains,
# lowercased. The areas are the vocabulary the spec tags draw from.
AREA_WORDS=(
  'attachments: attachment image camera microphone voice speech pdf'
  'boot: boot onboarding welcome recovery'
  'canvas: canvas'
  'editor: editor block property properties slash clipboard undo draft toolbar emoji
    callout task priority liststyle list-style template richcontent mermaid katex diagram'
  'graph: graph'
  'journal: journal agenda calendar recurrence repeat reminder duepanel reschedule
    week quickcapture quick-capture'
  'markdown: markdown import export turndown serializ source-buffer'
  'mcp: mcp agent'
  'mobile: mobile android touch platform haptic gesture swipe keyboard-inset
    longpress pulltodismiss softkeyboard'
  'pages: page backlink alias tag trash history link reference rename bookmark
    tabbar tabs'
  'search: search fts query filter palette'
  'settings: setting preference theme keyboard-config shortcut font language
    bug-report bugreport tray keeprunning'
  'sidepane: sidepane'
  'spaces: space'
  'sync: sync peer pairing unpair mdns transport device'
)

AREAS_OF=()
areas_of() { # <path> → sets AREAS_OF
  local path entry word
  path=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  AREAS_OF=()
  for entry in "${AREA_WORDS[@]}"; do
    for word in ${entry#*:}; do
      if [[ "$path" == *"$word"* ]]; then
        AREAS_OF+=("${entry%%:*}")
        break
      fi
    done
  done
}

# The specs among <files> (a glob or a word list, from the current directory)
# that carry one of the areas given. grep exits 1 on no match and 2 on an error
# (a glob that matched no file), which must fail.
tagged_specs() { # <files> <area...>
  local files=$1 alternation
  shift
  alternation=$(
    IFS='|'
    echo "$*"
  )
  # shellcheck disable=SC2086 # the glob or list expands to the spec files
  grep -lE "[\"'\` ]@($alternation)[\"'\` ]" -- $files || [ $? -eq 1 ]
}
