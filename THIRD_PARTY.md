# What the MIT licence does not cover

The MIT licence of this project (file `LICENSE`) covers the code written for it: tools, scripts, tests, build hooks and their technical documentation. The items below are not covered.

## All rights reserved, Romain Giboreau

The novels and the essay (`novels/`), and the plot of *Marine* used as the example of the writing workshop (`writing/`).

## Third-party software and artwork, under their own licences

| Component | Where (on the site) | Licence |
|---|---|---|
| Stockfish.js 19.0.1 (Nathan Rugg), build of Stockfish 19 | `chess/sf/stockfish-19-lite-single.*` | GPL-3.0, `chess/sf/Copying-GPL-3.0.txt` |
| chess.js 1.4.0 (Jeff Hlywa) | `chess/sf/chess.mjs` | BSD-2-Clause, `chess/sf/LICENSE-chess.js.txt` |
| "staunty" chess pieces (sadsnake1) | `chess/pieces/staunty/` | CC BY-NC-SA 4.0: no commercial use |
| MathJax 3.2.2 | `javascripts/mathjax/` | Apache-2.0 |
| PptxGenJS 4.0.1 (Brent Ely), with JSZip 3.10.1 inside | `workflow/vendor/` | MIT; JSZip is MIT or GPL-3.0, used here under MIT |
| GoatCounter `count.js` (Martin Tournoij) | `javascripts/count.js` | ISC, `javascripts/LICENSE-count.js.txt` |
| Inter, Space Grotesk, JetBrains Mono | `assets/fonts/` | SIL OFL 1.1 |
| Photo of the Gullfaks A platform (JanChr, Flickr, through Wikimedia Commons), reduced in size | `case-studies/gullfaks/photo/` | CC BY-SA 2.0 |
| Photo of a drilling island in the Beaufort Sea (Bureau of Safety and Environmental Enforcement, through the USGS), reduced in size | `case-studies/mukluk/photo/` | Public domain |
| Material for MkDocs 9.7.6 (theme of the built pages) | `assets/javascripts/`, `assets/stylesheets/` | MIT |

The skills in `.claude/skills/` of the source repository also keep their own licences.

## Data, figures and quoted material

Each source keeps its own terms: see the citations of the Basin wiki, `scripts/basinwiki_stamp_sources.py` (terms, page and date read for every source) and the provenance sheets in `data/`. Review of 24 December 2026; it is a reading of the published terms, not legal advice.

| Terms | Data of the Basin wiki | To keep when reusing |
|---|---|---|
| Public domain or CC0 | USGS, EIA/ARI, BOEM and BSEE, Natural Earth, EMAG2 (NCEI), Wikidata | Source named |
| CC BY (4.0 unless noted) | GPlates GeoData (EarthByte), igneous provinces, World Bank WGI, wells of Colombia (SGC), Ireland, Schleswig-Holstein, NOPTA, Western Australia, Queensland, South Australia, Northern Territory (version not stated), Geoscience Australia, NETL GOGI (also ODC-By) | Credit line of the source |
| NLOD 2.0, Open Government Licence (Ontario, Nova Scotia), NLOG.NL disclaimer, Crown copyright of New Zealand, Brazilian open data | Wells and fields of Norway, Ontario, Nova Scotia, the Netherlands, New Zealand, Brazil | Credit line of the source |
| Share-alike: ODbL 1.0, CC BY-SA | OpenStreetMap wells; ICONS polygons, Wikipedia, SEG Wiki | Credit and same licence |
| **Non-commercial use only** | UK wells (NSTA Open User Licence), Nova Scotia offshore atlases, Global Energy Monitor (CC BY-NC-SA 4.0), Zuo et al. 2022 (CC BY-NC-ND 4.0), Philippine DOE | Credit line; not usable in a commercial product |
| **Reproduction restricted by the publisher** | Wells and fields of Mexico (CNH), wells of Colombia from the ANH geovisor; single facts from company sites and the trade press | Not reusable from here: go to the publisher |
| No reuse terms found | Wells of Guyana, Colorado and Bolivia (unverified copy), scientific drilling holes (IODP3); single facts from GeoExpro, ANCAP, Staatsolie and others | Facts only; removal on request |

Data of the forward stratigraphic model (`data/fsm/`, and the copies embedded in the page `fsm/`). The MIT licence covers the scripts that read them, not these files:

| Terms | Data | To keep when reusing |
|---|---|---|
| Open Government Licence v3.0 | Tops and fan sands of the British wells in `viking_basin.csv` and `viking_new.csv`; shelf and coast limits in `gde_viking_frigg.csv`, `gde_viking_heimdal.csv`, `gde_viking_south.csv`, `gde_viking_newnorth.csv`, `gde_viking_newsouth.csv` | "Contains public sector information licensed under the Open Government Licence v3.0", © 2019 Oil & Gas Authority |
| **Non-commercial use only** (NSTA Open User Licence) | Water depths of the British wells in `viking_basin.csv` and `viking_new.csv` | "Contains information provided by the North Sea Transition Authority and/or other third parties" |
| NLOD | Norwegian wells: `sodir_*.csv`, and the wells without the prefix "UK" in `viking_basin.csv` and `viking_new.csv` | Norwegian Offshore Directorate named |
| Own reading of published papers, sources in each header | `gde_horda_bathy*.csv`, `gde_viking_bathy.csv` | Roberts et al. 2019 (CC BY 3.0) credited for the shallow and combined tables |
