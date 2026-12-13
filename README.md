# deploy

This branch holds only the GitHub Pages deployment. It hosts the presentation
of every other branch of this repository:

- `https://kooolkimooov.github.io/phd_thesis_presentation/` lists them
- `https://kooolkimooov.github.io/phd_thesis_presentation/<branch>/` is the presentation of `<branch>`

`build-site.sh` builds the site into `_site/`; `.github/workflows/pages.yml`
runs it and deploys the result. The root page is `index.html`, written by hand:
add a card there when you add a branch.

Each presentation branch has a small `.github/workflows/trigger-pages.yml` that
starts the deployment when the branch is pushed. A new branch is hosted once it
has a `presentation.html` and that trigger file.

To rebuild by hand: `gh workflow run pages.yml --ref deploy`.
