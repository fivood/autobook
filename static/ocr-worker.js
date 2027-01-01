// PaddleOCR runs in this worker rather than on the page: OpenCV's embind
// builds functions with `new Function` and ONNX Runtime compiles WASM, and
// the page CSP forbids both. Tauri sends that CSP only with .html, so a
// worker loaded from a plain .js URL runs without it. Through 1.63.0 OCR ran
// on the page and every page of every book failed in the installed app
// (dev serves no CSP, so it never showed there).
//
// The one thing added on top of PaddleOCR's own worker is download progress:
// the model tarballs are now fetched here, out of the page's sight, so stream
// a clone and post the byte counts to the page (models-registry.ts).
import './vendor/paddleocr/worker-entry.js';

const MODEL = /(?:PP-OCRv(?:5|6)|korean_PP-OCRv5).*_onnx_infer\.tar/;
const origFetch = self.fetch.bind(self);

self.fetch = async (input, init) => {
  const res = await origFetch(input, init);
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!MODEL.test(url) || !res.ok || !res.body) return res;
  const name = url.slice(url.lastIndexOf('/') + 1);
  const total = Number(res.headers.get('content-length')) || 0;
  let loaded = 0;
  const post = (state) => self.postMessage({ kind: 'autobook-ocr-download', name, loaded, total, state });
  post('progress');
  // A clone, so PaddleOCR still reads the original body untouched.
  const reader = res.clone().body.getReader();
  (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        loaded += value.byteLength;
        post('progress');
      }
      post('done');
    } catch {
      // Only the progress read failed (e.g. cancelled); PaddleOCR's own read
      // reports any real download error.
      post('failed');
    }
  })();
  return res;
};
