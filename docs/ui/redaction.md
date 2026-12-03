# Marking screen: hide personal information before the AI

User Story 5.2.1 (AB#552), tasks AB#553 to AB#556. Feature 5.2: student-controlled redaction.

The student marks what must not be sent to the AI. Only what they mark is hidden: nothing is detected automatically, and the student is responsible for anything left unmarked. Nothing leaves the browser on this screen.

## Wireframe

```
┌──────────────────────────────────────────────────────────┐
│ Hide personal information               Back to my tasks │
│ Mark everything that must not be sent to the AI ...      │
│ [ File ] [ Paste text ]                                  │
├──────────────────────────────────────────────────────────┤
│ File tab                                                 │
│ Choose a PDF, scan or image [Choose file]                │
│ [Previous page]       Page 1 of 3         [Next page]    │
│ ┌──────────────────────────────────────────┐             │
│ │  ███████████████████████(×)               │  drag to    │
│ │  Exercise 3 - answer to question 1        │  black out  │
│ │  ...                                      │             │
│ └──────────────────────────────────────────┘             │
├──────────────────────────────────────────────────────────┤
│ Paste text tab                                           │
│ ┌ textarea ───────────────────────────────┐              │
│ [Hide selected text]  Edit the text (removes all marks)  │
│ What will be sent:  הערת בודק: [הוסתר](×), ...            │
├──────────────────────────────────────────────────────────┤
│ 2 areas marked                              [Continue]   │
└──────────────────────────────────────────────────────────┘
```

## Rules

| Rule | How |
|---|---|
| Files | PDF (typed, scanned or handwritten), PNG and JPG, up to 20 MB. Other types get a clear message |
| Pages are drawn in the browser | PDFs with pdf.js (`pdfjs-dist`), loaded only when a PDF is picked. Each page is drawn as an image, so the screen never uses the PDF's text layer |
| A mark is opaque black | `background: #000`, never a blur. A drag smaller than 1% of the page is treated as a click and ignored |
| Marks stay on the right spot | Stored as fractions of the page (0 to 1), so they do not move when the page is shown at another size |
| Removing a mark | Every mark has a × button. In text, × shows the part again |
| Pasted text | Selected parts become the fixed word `[הוסתר]`, whatever their length. Overlapping parts merge. While there are marks the text is read-only; editing it removes all marks, because they point at positions in the old text |
| Continue | Flattens the pages (below) and hands `{ kind: 'file', pages: [{ name, type, blob, url, width, height }] }` or `{ kind: 'text', text }` to the next step. The marks and the file name are never passed on. While the pages are prepared ("Preparing pages…"), the marks, the file picker and the File / Paste text tabs are locked, so the images match what is on screen |

## Flattening (US 5.2.2, AB#557)

Continue turns every marked page into one plain PNG, in the browser (`frontend/src/redaction/flatten.js`):

| Rule | How |
|---|---|
| Marks burned into the pixels | The page is drawn on a canvas and every pixel under a mark is overwritten with opaque black (RGBA 0,0,0,255). Mark edges are rounded outward to whole pixels, so no original pixel survives at the edge. Pixels are written directly rather than drawn as a rectangle, so there is no anti-aliased edge that blends in the original |
| No text layer | PDF pages were already drawn as images when the file was opened; the result is a PNG, never a PDF |
| No metadata | Only the chunks a picture needs are kept: `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`, `sRGB`, `gAMA`, `cHRM`, `pHYs`. Text, EXIF, time, ICC profile, unknown chunks and bytes after the end are dropped. A phone photo's EXIF (device, GPS, time) does not survive the canvas either |
| Neutral file name | `page-01.png`, `page-02.png`, ... |
| Size | At most 20 pages and 10 MB per page, the AI Gateway's limits (US 5.2.4). A larger page is drawn smaller until it fits, keeping its proportions, but never narrower than 600 px |

The receiver owns the page URLs and frees them with `releaseFlattened()`.

## Next steps (other stories)

1. Confirm screen with the responsibility statement (US 5.2.3, AB#562).
2. The AI Gateway accepts only confirmed, flattened content (US 5.2.4, AB#567).

Until these are done, Continue flattens the pages and says they are ready. Nothing is sent.

## Deployment note

The pdf.js worker is a `.mjs` file. nginx's type list has no `.mjs`, so `frontend/nginx.conf` serves it as `application/javascript`; without that, PDFs do not open in the Docker build.
