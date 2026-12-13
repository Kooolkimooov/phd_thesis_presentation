#!/usr/bin/env bash
# Build one GitHub Pages site that hosts the presentation of every branch.
#
#   _site/index.html        index.html of this branch, linking to each presentation
#   _site/<branch>/         the presentation of <branch>
#
# Every branch of `origin` holding a presentation.html is built, except the
# ones in SKIP_BRANCHES. Run from a checkout of this repository.
set -euo pipefail

SKIP_BRANCHES="${SKIP_BRANCHES:-deploy}"
SITE="${SITE:-_site}"     # output, uploaded to Pages
WORK="${WORK:-_work}"     # scratch: one checkout per branch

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

# 1. List the branches of origin
branches=()
for b in $(git ls-remote --heads origin | sed 's|.*refs/heads/||' | sort); do
    [[ " $SKIP_BRANCHES " == *" $b "* ]] && continue
    branches+=("$b")
done

built=()
for b in "${branches[@]}"; do
    slug="${b//\//-}"         # a branch like feat/x is served at /feat-x/
    src="$WORK/$slug"
    out="$SITE/$slug"

    # 2. Check the branch out (latest commit only) into _work/<branch>
    git fetch --quiet --depth 1 origin "refs/heads/$b"
    git worktree add --quiet --detach "$src" FETCH_HEAD

    if [[ ! -f "$src/presentation.html" ]]; then
        echo "skip $b: no presentation.html"
        continue
    fi
    echo "::group::build $b -> /$slug/"

    # 3. Install its dependencies exactly as locked in its package-lock.json
    (cd "$src" && npm ci --ignore-scripts --no-audit --no-fund)

    # 4. Copy the presentation's own files; presentation.html is also served
    #    as index.html so /<branch>/ opens it
    mkdir -p "$out"
    for f in "${SOURCES[@]}"; do
        [[ -e "$src/$f" ]] && cp -rL "$src/$f" "$out/"
    done
    cp -L "$src/presentation.html" "$out/index.html"

    # 5. Copy only the media files the presentation references: hosting every
    #    branch's whole media folder would pass the 1 GB limit of Pages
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

    # 6. Copy only the parts of node_modules the page loads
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
    built+=("$slug")
done

if [[ ${#built[@]} -eq 0 ]]; then
    echo "::error::no branch with a presentation.html"
    exit 1
fi

# 7. Add the root page, and point out presentations it does not link to
cp "$(dirname "$0")/index.html" "$SITE/index.html"
for slug in "${built[@]}"; do
    grep -q "href=\"./$slug/\"" "$SITE/index.html" ||
        echo "::warning::index.html has no link to ./$slug/"
done

du -sh "$SITE"
