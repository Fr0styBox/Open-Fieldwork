# Embedded PDF fonts

Downloaded on 2026-10-15 from the official [Noto font repository](https://github.com/notofonts/noto-fonts/tree/main/hinted/ttf). Files are redistributed under the included SIL Open Font License (`OFL.txt`). No operating-system font dependency is needed at runtime.

| File | Upstream directory | SHA-256 |
| --- | --- | --- |
| NotoSans-Regular.ttf | NotoSans | b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5 |
| NotoSans-Bold.ttf | NotoSans | c976e4b1b99edc88775377fcc21692ca4bfa46b6d6ca6522bfda505b28ff9d6a |
| NotoSansDevanagari-Regular.ttf | NotoSansDevanagari | 385e78e6359a9d88a0f243d53b1209d7548361ba2194e2b9ec779bcaa7e8949d |
| NotoSansTamil-Regular.ttf | NotoSansTamil | 6532db33b8b264abe3a098a40619feb489b5ddf5ab1d2b46e72b51eeb548001b |

The renderer chooses a font for each complete grapheme cluster, then lets PDFKit/fontkit shape the run. Coverage includes Latin, Greek, Cyrillic, Devanagari and Tamil. Unsupported characters produce a clear HTTP 422 response containing Unicode code points; they are not silently replaced. Other scripts, emoji and right-to-left layouts require additional fonts/layout work. Indic shaping can reorder code points in text extraction; these files are not tagged PDF/UA documents. Font coverage and sample visual QA are documented in `docs/architecture/pdf-documents.md`.
