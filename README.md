# NKPI Browser Pentacam Extractor

A static, no-install browser tool for converting Continuum Pentacam ZIP exports into the deidentified JSON accepted by the NKPI Streamlit calculator.

## What it does

- Opens one Continuum ZIP for a baseline analysis or two ZIPs for a longitudinal analysis.
- Reads the ZIP archives in browser memory using JSZip.
- Detects studies by Continuum timestamp and OD/OS.
- Extracts:
  - A / ARC (3-mm zone)
  - B / PRC (3-mm zone)
  - C / thinnest pachymetry
  - Kmax
  - BAD-D
  - ARTmax
- Shows all values in editable fields.
- Requires human confirmation.
- Exports only deidentified JSON.

## What the output excludes

- Patient name
- MRN / patient ID
- Date of birth
- Exact scan date and time
- Original filenames
- Pentacam images

For longitudinal cases, the output includes only `interval_days`.

## Deploy with GitHub Pages

1. Create a new GitHub repository, for example `nkpi-browser-extractor`.
2. Upload these files to the repository root:
   - `index.html`
   - `styles.css`
   - `app.js`
3. Open **Settings → Pages**.
4. Under **Build and deployment**, choose:
   - Source: **Deploy from a branch**
   - Branch: **main**
   - Folder: **/(root)**
5. Click **Save**.
6. GitHub will provide a URL similar to:
   `https://YOUR-USERNAME.github.io/nkpi-browser-extractor/`

## Use

1. Open the GitHub Pages link in Edge or Chrome.
2. Select baseline or longitudinal mode.
3. Choose the original Continuum ZIP file(s).
4. Click **Initialize OCR and process ZIP**.
5. Review every extracted value against the Pentacam report.
6. Confirm.
7. Copy or download the generated JSON.
8. Paste/upload only the JSON to the NKPI Streamlit website.
9. Click **Clear session** or close the tab.

## Privacy design

This application has no patient-file upload endpoint. The selected ZIP content is read by browser JavaScript. The page downloads pinned versions of JSZip and Tesseract.js plus the English OCR model. The application code does not send the selected ZIP or report images to a server.

This remains a research prototype. Confirm the proposed workflow with Northwestern information security, privacy, and the study IRB before routine use with PHI.

## Technical dependencies

Loaded from pinned CDNs:

- JSZip 3.10.1
- Tesseract.js 7.0.0
- Tesseract.js Core 7.0.0
- English fast OCR data

The first OCR run may be slower because the browser downloads and caches OCR assets.


## Version 1.1 filename support

The extractor now supports both Continuum export styles:

- Original filenames such as `20260728162957.PdfReport.0000-0006.jpg`
- Anonymized sequential filenames such as `test-0001.jpg`, `test-0002.jpg`, etc.

When filenames are anonymized, the extractor scans the report headers, identifies
the Topometric/KC-Staging and Belin/Ambrósio pages, pairs them by eye and page
order, and uses the ZIP filename date locally for visit ordering when available.
