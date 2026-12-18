# DD-06 local recognition experiment

Decision for this release is manual entry. No OCR code or models ship.

A local Node 22 worker running [Tesseract.js](https://github.com/naptha/tesseract.js) 6.0.1 (Apache 2.0) used the packaged English 4.0.0_best_int data and disabled cache. Chromium generated white 650 × 500 test cards using 32 px Arial with 52 px line spacing. Exact case-sensitive reference codes in order were Z3865, AB972, B5200, 310, ECRU, 08, BLANC and 3865. No customer photos were used.

| Input | Exact tokens | Mean confidence reported by engine | Recognition wall time |
|---|---:|---:|---:|
| One column | 8/8 | 91 | 178 ms |
| Rotated 0.12 rad | 7/8 | 76 | 106 ms |
| #ddd text, 2 px blur | 6/8 | 79 | 120 ms |
| Two columns of four | 8/8, columns interleaved | 91 | 130 ms |

The blurred sample changed Z to 2 and B to 8. High page confidence did not guarantee row order. These single runs measure the development host only. Whole-process resident memory ranged from 154 to 188 MiB. One LSTM WebAssembly file was 2.8 MiB and the compressed model 2.9 MiB, before worker glue and compatibility variants. Offline use needs bundled worker, engine and language resources with no default CDN loading. Model redistribution terms need separate review.

[ML Kit Android](https://developers.google.com/ml-kit/vision/text-recognition/v2/android) has a bundled option suitable for offline testing on API 24+. It needs Android library packaging and a licence and data handling review. The current javac/d8 build has no dependency resolver. No native accuracy comparison was run.

Before choosing either engine, test permissioned real legends across brands and lighting, including crops, skew, multiple columns and repeated symbols. Measure exact fields, row association, rejected rows, cold start, memory and CPU on a low-memory phone in airplane mode. Require editable proposals with uncertain fields singled out and explicit review before replacing anything. No inferred symbol mappings.
