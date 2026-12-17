# Third-party notices

Five libraries are vendored (copied, unmodified, into `vendor/`) so the app has
no CDN dependency and works offline. Nothing else is bundled; there is no
`package.json`.

| File | Library | Version | Licence | Used for |
|---|---|---|---|---|
| `vendor/supabase.min.js` | @supabase/supabase-js | 2.112.3 (from the file's banner) | MIT | Auth, database, storage and function calls |
| `vendor/html2pdf.bundle.min.js` | html2pdf.js (bundles jsPDF and html2canvas) | see the file's own banner / LICENSE.txt reference | MIT (bundle and its parts) | Turning the report into a PDF to email |
| `vendor/jsqr.min.js` | jsQR | 1.4.0 (from the file's banner) | Apache-2.0 | Scanning asset QR stickers |
| `vendor/qrcode.min.js` | qrcodejs (davidshimjs) | version not stated in file | MIT | Drawing QR stickers and the client-link QR |
| `vendor/pdfjs/pdf.min.js`, `vendor/pdfjs/pdf.worker.min.js` | pdf.js (Mozilla, npm package pdfjs-dist), legacy build | 6.5.438 | Apache-2.0 (`vendor/pdfjs/LICENSE`, kept from the package) | Showing one page of a builder's PDF plan to mark up (v243). Loaded only when a PDF is chosen |

pdf.js (v243) was fetched with `npm pack pdfjs-dist@6.5.438` on 18 Dec 2026 and the tarball checked against the
registry's published integrity (sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==,
matched). The two files are `legacy/build/pdf.min.mjs` and `legacy/build/pdf.worker.min.mjs` byte for byte, renamed
`.js` only so every server sends them as JavaScript (sha256 522ad2c8...0f42 and b4c8353d...7f31).
They are not in the offline list (`sw.js`, 1.9 MB): each is kept on the phone the first time a PDF is opened.

v243 review (R1-1): from the same checked tarball, `wasm/jbig2_nowasm_fallback.js` and `wasm/openjpeg_nowasm_fallback.js`
(byte for byte, same names, in `vendor/pdfjs/`; sha256 70150223...7494 and 2855f159...b4f3), with their licences
`LICENSE_JBIG2` (PDFium, BSD-3-Clause), `LICENSE_OPENJPEG` (OpenJPEG, BSD-2-Clause), `LICENSE_PDFJS_JBIG2` and
`LICENSE_PDFJS_OPENJPEG` (Mozilla, Apache-2.0). pdf.js uses them to decode the pictures a scanned plan is made of
(CCITT fax, JBIG2, JPEG 2000), run as plain JavaScript (`useWasm: false`), so the security policy needs no change.
They are fetched only when a PDF holds such a picture, and not in the offline list either (0.5 MB).

Reviewer note: the other four were not hand-verified against upstream checksums. If that
matters to you, re-download each from the original package at the stated version
and diff. Licence texts are the upstream ones; add them here before any
redistribution outside this repository.

Server side, the Edge Functions import from `esm.sh` / `jsr` at deploy time (see
the `import` lines at the top of each `supabase/functions/*/index.ts`).
