# JEDI Galaxy Map

A static, zoomable Leaflet map of the galaxy. There's no server code and no database, and visitors can't edit anything.

```
galaxy-map/
  index.html          the public map (embed this in WordPress)
  editor.html         the editor (use it on your own computer only)
  data/galaxy-data.js ALL map content: planets, factions, territories, labels, routes
  assets/             map code and styles
```

## Viewing and editing on your computer

You can double-click `index.html` or `editor.html` to open them in a browser. You need an internet connection, because the pages load
Leaflet (and, in the editor, Geoman and SheetJS) from public CDNs.

## Map fonts

- **Planet names:** *Oxanium* (`assets/fonts/Oxanium-*.ttf`, SIL Open Font License, see `Oxanium-OFL.txt`).
- **Faction, region and grid labels:** *Aurebesh English* (`assets/fonts/Aurebesh-English.ttf`,
  from https://www.dafont.com/aurebesh-english.font; no licence stated, so confirm web use with the author).

If a font file is missing, the map falls back to an ordinary font. The search box and info panels use a normal font.

## Editor workflow

1. Open `editor.html` and make your changes:
   - **Planet tab:** click any planet to edit its stats, Recent Timeline, links and tier.
   - **Move planets:** drag dots into place.
   - **Move territories:** drag whole territory shapes.
   - **Add planet / Add label:** click the map where the new item should go.
   - **Territories tab:** the single list of everything that holds space. Each entry is either
     - a **faction** (name, colour, capital, government, description), or
     - a **contested area** (striped in the colours of the two factions it lies between).

     Select an entry and use **+ Draw shape** to give it space; an entry can own several shapes. A faction's
     shapes are *Controlled* or *Sphere of influence* (dotted outline). **Edit points** reshapes a shape.
     **Appearance of all territories** sets the fill opacity, border opacity and glow; each territory can
     override its own fill opacity and glow. Planet Faction dropdowns also have **+ New faction…**.
   - **Regions tab:** see-through background circles or shapes for areas of space (Deep Core, Mid Rim…).
     They sit beneath everything else and can't be clicked on the live map. Name them on the map with the Labels tab.
   - **Labels** and **Routes** tabs: edit those items.
2. Click **Export galaxy-data.js**.
3. Upload the downloaded file over `data/galaxy-data.js` on the web host. The live map changes only at this point.

The editor saves a draft in your browser as you work. If you close the tab, it offers to restore the draft next time.

## Mass planet edits (Excel / Google Sheets)

Go to **Import / Export**, then **Download planets.xlsx**. Edit the file and import it again. You can use either:
- the `.xlsx` or `.csv` file, or
- a Google Sheet link, if the sheet is shared as *Anyone with the link can view*.

Then export as above. How the import works:

- Planets are matched by **Name**. New names are added as new planets.
- Only the columns present in the sheet are changed. Recognised columns:
  - Name
  - Coordinates (e.g. `L-9`)
  - Tier (1–3)
  - Faction (name; unknown names create a new faction)
  - Government Type, Population, Atmosphere, Climate, Gravity
  - Primary Terrain, Major Settlements, Points of Interest (separate items with `;`)
  - Region
  - Timeline (one entry per line: `date | text | link`)
  - Links (one per line: `label | url`)
  - X, Y (exact position in grid units)
  - Notes / Flags (editor only, never shown publicly)
- If a planet's Coordinates change and the sheet has no X/Y, the planet is placed inside its new grid square.

You can also edit `data/galaxy-data.js` by hand. Everything after `window.GALAXY_DATA =` is plain JSON.

## Putting it on jediholo.net

The WordPress Media Library refuses `.html` and `.js` files, so upload the map another way:

1. Use the host's File Manager, FTP or SFTP. Copy `index.html`, `assets/` (including `assets/fonts/`) and `data/` into a folder such as
   `wp-content/uploads/galaxy-map/`. `editor.html` and `README.md` don't need to go online.
2. On the homepage, add a **Custom HTML** block containing:

```html
<iframe src="/wp-content/uploads/galaxy-map/index.html"
        title="Galaxy map" loading="lazy"
        style="width:100%;height:80vh;min-height:520px;border:0;border-radius:8px"></iframe>
```

The iframe keeps the theme's CSS and the map's CSS from interfering with each other.
