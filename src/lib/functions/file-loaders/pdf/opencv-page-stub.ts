// Stands in for @techstark/opencv-js on the page (alias in vite.config.js).
// PaddleOCR.js imports OpenCV at the top of its entry even in worker mode,
// and OpenCV runs `new Function` the moment it loads, which the page CSP
// refuses: importing the SDK alone failed every OCR in the installed app.
// The real OpenCV lives in the worker bundle (static/ocr-worker.js); the
// page side only ever talks to it.
export default new Proxy(
  {},
  {
    get() {
      throw new Error('OpenCV is only loaded inside the OCR worker (static/ocr-worker.js).');
    }
  }
);
