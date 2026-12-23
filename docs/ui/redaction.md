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
| More files, fewer pages (Bug AB#640) | Choosing another file adds its pages after the ones already open, instead of replacing them; the chosen files are listed by name, in the browser only. "Remove this page" (and × on the confirm screen) takes a page out at once, with its marks. Fewer pages sent means fewer AI tokens |
| Pages are drawn in the browser | PDFs with pdf.js (`pdfjs-dist`), loaded only when a PDF is picked. Each page is drawn as an image, so the screen never uses the PDF's text layer |
| A mark is opaque black | `background: #000`, never a blur. A drag smaller than 1% of the page is treated as a click and ignored |
| Marks stay on the right spot | Stored as fractions of the page (0 to 1), so they do not move when the page is shown at another size |
| Removing a mark | Every mark has a × button. In text, × shows the part again |
| Pasted text | Selected parts become the fixed word `[הוסתר]`, whatever their length. Overlapping parts merge. While there are marks the text is read-only; editing it removes all marks, because they point at positions in the old text |
| Continue | Flattens the pages (below), or replaces marked text with `[הוסתר]`, and opens the confirm screen (below). Only after the student confirms is `{ kind: 'file', pages: [{ name, type, blob, url, width, height }], confirmed: true }` or `{ kind: 'text', text, confirmed: true }` handed to `onSend`. The marks and the file name are never passed on. While the pages are prepared ("Preparing pages…"), the marks, the file picker and the File / Paste text tabs are locked, so the images match what is on screen |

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

## Confirm before sending (US 5.2.3, AB#562)

One shared screen, `frontend/src/components/ConfirmSend.jsx`, used here and on the appeal page (`docs/ui/appeal.md`):

| Rule | How |
|---|---|
| Exactly what will be sent | The flattened page images themselves (the same `blob:` URLs that are sent), named `page-01.png` ... with their size, or the text with `[הוסתר]`. Never the original file or the marks |
| Responsibility statement | "I checked everything above. I am responsible for marking all personal information (names, ID numbers, emails), and anything I did not mark will be sent to the AI as it is." The confirm button stays disabled until it is ticked |
| Confirmation flag | Confirming hands the result on with `confirmed: true`. Requests that carry the student's content (`api.js`, the appeal endpoints) refuse to leave the browser without it, and the backend refuses them too (422; for pages, `content_guard.py`, US 5.2.4) |
| Cancelling | "Back to marking" returns to this screen with the pages and every mark kept; the flattened images are thrown away. A new review always starts unticked |
| Today on `/redact` | Nothing on this page sends pages yet, so confirming only says so. The features that send the student's own content (the appeal, US 5.4) use the same screen |

## Deployment note

The pdf.js worker is a `.mjs` file. nginx's type list has no `.mjs`, so `frontend/nginx.conf` serves it as `application/javascript`; without that, PDFs do not open in the Docker build.
