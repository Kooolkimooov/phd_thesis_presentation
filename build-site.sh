#!/usr/bin/env bash
# Build one GitHub Pages site that hosts the presentation of every branch.
#
#   _site/index.html        list of the hosted presentations
#   _site/<branch>/         the presentation of <branch>
#
# Every branch of `origin` holding a presentation.html is built, except the
# ones in SKIP_BRANCHES. Run from a checkout of this repository.
set -euo pipefail

SKIP_BRANCHES="${SKIP_BRANCHES:-deploy}"
SITE="${SITE:-_site}"
WORK="${WORK:-_work}"

# Files of a branch that the page loads (media/ is handled separately)
SOURCES=(presentation.html init.js theme.css macros.tex scripts data vendor)

# Only the parts of node_modules the page loads
NODE_PATHS=(
    reveal.js/dist
    reveal.js/plugin
    plotly.js/dist/plotly.min.js
    chart.js/dist
    @sgratzl/chartjs-chart-boxplot/build
    reveal.js-plugins/chart
    @fontsource/jetbrains-mono
    mathjax/es5
)

rm -rf "$SITE" "$WORK"
mkdir -p "$SITE" "$WORK"

branches=()
for b in $(git ls-remote --heads origin | sed 's|.*refs/heads/||' | sort); do
    [[ " $SKIP_BRANCHES " == *" $b "* ]] && continue
    branches+=("$b")
done

built=()
for b in "${branches[@]}"; do
    slug="${b//\//-}"
    src="$WORK/$slug"
    out="$SITE/$slug"

    git fetch --quiet --depth 1 origin "refs/heads/$b"
    git worktree add --quiet --detach "$src" FETCH_HEAD

    if [[ ! -f "$src/presentation.html" ]]; then
        echo "skip $b: no presentation.html"
        continue
    fi
    echo "::group::build $b -> /$slug/"

    (cd "$src" && npm ci --ignore-scripts --no-audit --no-fund)

    mkdir -p "$out"
    for f in "${SOURCES[@]}"; do
        [[ -e "$src/$f" ]] && cp -rL "$src/$f" "$out/"
    done
    cp -L "$src/presentation.html" "$out/index.html"

    # Only the media files the presentation references: hosting every
    # branch's whole media folder would pass the 1 GB limit of Pages.
    (cd "$src" && grep -rhoE "media/[A-Za-z0-9_./-]+" \
        --include='*.html' --include='*.js' --include='*.css' --include='*.json' \
        --exclude-dir=node_modules . || true) |
        sed 's/[.]*$//' | sort -u |
        while read -r m; do
            if [[ -f "$src/$m" ]]; then
                mkdir -p "$out/$(dirname "$m")"
                cp "$src/$m" "$out/$m"
            fi
        done

    for p in "${NODE_PATHS[@]}"; do
        if [[ -e "$src/node_modules/$p" ]]; then
            mkdir -p "$out/node_modules/$(dirname "$p")"
            cp -rL "$src/node_modules/$p" "$out/node_modules/$p"
        else
            echo "::warning::$b: node_modules/$p not found"
        fi
    done

    du -sh "$out"
    echo "::endgroup::"
    built+=("$b")
done

if [[ ${#built[@]} -eq 0 ]]; then
    echo "::error::no branch with a presentation.html"
    exit 1
fi

{
    cat <<'EOF'
<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Presentations</title>
    <style>
        body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; padding: 0 1rem; }
        li { margin: .5rem 0; font-size: 1.2rem; }
    </style>
</head>
<body>
    <h1>Presentations</h1>
    <ul>
EOF
    for b in "${built[@]}"; do
        echo "        <li><a href=\"./${b//\//-}/\">$b</a></li>"
    done
    cat <<'EOF'
    </ul>
</body>
</html>
EOF
} > "$SITE/index.html"

du -sh "$SITE"
