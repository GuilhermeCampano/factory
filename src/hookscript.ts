// The git hook the factory puts in each card's worktree (installed by limits.ts). No imports, so a test can load it.
/** A git hook that refuses when a read-only agent runs it, and otherwise runs the repo's own hook of that name. */
export const hookScript = (name: string, readOnly: string[], original: string) => `#!/bin/sh
# Installed by the factory (src/limits.ts): read-only agents may not ${name.replace('pre-', '')}.
case "$FACTORY_AGENT" in
  ${readOnly.join('|') || '__none__'})
    echo "factory: the $FACTORY_AGENT is read-only and may not ${name.replace('pre-', '')}." >&2
    exit 1 ;;
esac
if [ -x "${original}/${name}" ]; then exec "${original}/${name}" "$@"; fi
exit 0
`;
