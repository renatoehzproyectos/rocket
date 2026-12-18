/* Early page flags (was the second inline script of the single-file page).
   In the single file, game.js was embedded as text and turned into a blob URL. In this repository the glue is a
   normal file produced by `npm run build` (build/game.js); window.UEW_GAME_URL may point elsewhere. */
(() => {
  "use strict";
  window.uewGameUrl = window.UEW_GAME_URL || "build/game.js";
  window.uewNeedsJSPI = true;   // every build here is the cooperative one: its threads are switched with JSPI
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
