# Ontario NOx: interactive 3-D views

- `nox3d.qmd` / `nox3d.html`: one-slide reveal.js deck; the slide is the WebGL viewer as an interactive
  background (all maps, plume times and views are switched inside the tool).
- `web3d/viewer.html`: the viewer on its own. URL parameters: `map=roads|emissions|sources|flux20|flux100|terrain`,
  `plume=1`, `time=5400|7200|9000|10800`, `levels=0,1,2`, `zexag=2`, `view=overview|district|top`,
  `stacks=1`, `labels=0`, `ui=0`, `title=0`, `legend=0`.
- `web3d/lib`: three.js r160 (MIT licence, vendored, so it works offline). `web3d/data`: model data (~66 MB).

The pages load their data with fetch, so they must be served over http, not opened as local files:

    quarto preview presentations/nox3d/nox3d.qmd      # also works in RStudio Server (Viewer or new window)
    # or: cd presentations/nox3d && python3 -m http.server 8000   ->  http://localhost:8000/nox3d.html

Rebuild the data after a new run:

    pipeline/.venv-data/bin/python pipeline/models/udales/realistic/viz3d/drape_maps.py work/ontario_nox_301 results/ontario_nox_301/fig3d/drape --flux-maps results/ontario_nox_301/les/flux_maps.nc
    # one plume volume per output time (5400, 7200, 9000, 10800):
    u-dales/tools/python/.venv/bin/python pipeline/models/udales/realistic/viz3d/plume_volume.py work/ontario_nox_301/run_run results/ontario_nox_301/les results/ontario_nox_301/fig3d/data/plume_tracers_t10800.npz --time 10800
    pipeline/.venv-data/bin/python pipeline/models/udales/realistic/viz3d/web3d_export.py . ontario_nox_301 presentations/nox3d/web3d
    u-dales/tools/python/.venv/bin/python pipeline/models/udales/realistic/viz3d/web3d_plume.py presentations/nox3d/web3d results/ontario_nox_301/fig3d/data/plume_tracers_t*.npz
    quarto render presentations/nox3d/nox3d.qmd

Publish on GitHub Pages (static site, ~66 MB; every file is below GitHub's 100 MB limit):

    presentations/nox3d/publish_ghpages.sh                    # assemble _site/ only (index.html = the deck)
    presentations/nox3d/publish_ghpages.sh --push git@github.com:<user>/<repo>.git   # force-push to gh-pages
    presentations/nox3d/publish_ghpages.sh --out <repo>/docs   # or publish from main /docs

Then Settings -> Pages -> Deploy from a branch -> gh-pages / (root). Pages on a free account are public.
