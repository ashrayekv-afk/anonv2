# Data Flow and Privacy Notes

## Data flow

1. GitHub Pages serves static HTML, CSS, and JavaScript.
2. The user selects a local Continuum ZIP.
3. JSZip opens the ZIP in browser memory.
4. Tesseract.js performs OCR in a browser Web Worker.
5. The application renders editable extracted values.
6. After human confirmation, the application generates a JSON object containing only NKPI model inputs.
7. The browser copies or downloads the JSON.

## No patient-file upload code

The application contains:

- no HTML form submission;
- no `fetch()` or `XMLHttpRequest` call containing selected-file bytes;
- no database;
- no analytics script;
- no server API.

The OCR library, OCR core, and language model are fetched from pinned external locations. The selected image pixels are passed to the in-browser OCR worker and are not intentionally sent by the application.

## Deidentified JSON structure

Baseline:

```json
{
  "nkpi_import_version": "1.0",
  "case_id": "NKPI-A1B2C3D4",
  "mode": "baseline",
  "age": 25,
  "eyes": {
    "OD": {
      "A": 7.49,
      "B": 6.06,
      "C": 533,
      "Kmax": 46.5,
      "BAD_D": 1.97,
      "ARTmax": 330
    }
  }
}
```

Longitudinal additionally includes:

- `interval_days`
- `baseline`
- `followup`

It does not include either exact exam date.


## Anonymized Continuum filenames

The extractor does not require original Continuum filenames. Sequential
anonymized names such as `test-0001.jpg` are supported. Original image filenames
are never included in the generated JSON.
