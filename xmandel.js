/*
 * xmandel — Faithful browser port of X11R6 contrib/programs/xmandel
 *
 * Original C implementation:
 *    Copyright (c) 1994 Cray Research Inc.
 *    Author: John L. Freeman (jlf@cray.com)
 *    Licensed under the X Consortium license (see LICENSE).
 */

(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // State matching xmandel.c / mandel.c / julia.c
  // ---------------------------------------------------------------------------
  const depth = 8; // 8-bit PseudoColor display
  const bias = 1;  // bias into color table (mandel.c:44, julia.c:53)
  let iter = depth > 1 ? 256 : 64;

  // Linked-list zoom stack (struct zoomd)
  // { zp: prev | null, lx, ux, ly, uy }
  let zoomp = null;

  // Interactive selection mode: null | "zoom" | "julia"
  let mode = null;

  // Active scanline render token so a new render cancels an in-flight one
  let mandelRenderId = 0;
  let juliaRenderId = 0;

  // Last Julia constant (for resize/redraw if needed)
  let lastJuliaC = null;

  // ---------------------------------------------------------------------------
  // DOM elements
  // ---------------------------------------------------------------------------
  const xmandelWin = document.getElementById("xmandel-window");
  const juliaWin = document.getElementById("julia-window");
  const relaunchBox = document.getElementById("relaunch-box");
  const relaunchBtn = document.getElementById("relaunch-btn");

  const hostLabel = document.getElementById("hostlabel");
  const detailLabel = document.getElementById("detaillabel");
  const xLabel = document.getElementById("xlabel");
  const yLabel = document.getElementById("ylabel");

  const btnMandel = document.getElementById("btn-mandel");
  const btnZoom = document.getElementById("btn-mandelzoom");
  const btnUnzoom = document.getElementById("btn-unzoom");
  const btnRedo = document.getElementById("btn-redo");
  const btnJulia = document.getElementById("btn-julia");
  const btnClear = document.getElementById("btn-clear");
  const btnQuit = document.getElementById("btn-quit");
  const btnDetail = document.getElementById("btn-detail");
  const btnReset = document.getElementById("btn-reset");

  const drawCanvas = document.getElementById("drawform");
  const drawCtx = drawCanvas.getContext("2d");
  const rbCanvas = document.getElementById("rubberband");
  const rbCtx = rbCanvas.getContext("2d");

  const juliaTitle = document.getElementById("julia-title");
  const juliaClose = document.getElementById("julia-close");
  const juliaBody = document.getElementById("julia-body");
  const juliaCanvas = document.getElementById("julia-canvas");
  const juliaCtx = juliaCanvas.getContext("2d");

  // ---------------------------------------------------------------------------
  // 8-bit X11 PseudoColor Colormap (256 entries, RGBA)
  //
  // In original xmandel (mandel.c:159, julia.c:159):
  //   dp[ix] = i + bias;  (unsigned 8-bit index into X11 hardware colormap)
  // On SunOS / X11R6 8-bit PseudoColor default colormap:
  //   - Pixel 1 is BlackPixel (so i == 0 outside |z|>2 and i == 256 inside set
  //     wrap to (256 + 1) & 0xFF == 1 -> black!)
  //   - Pixel 0 is WhitePixel
  //   - Pixels 2..255 cycle through classic X11 PseudoColor spectrum ramps.
  // ---------------------------------------------------------------------------
  const colormap = new Uint8ClampedArray(256 * 4);
  (function initColormap() {
    // Index 0: WhitePixel (0xFFFFFF)
    colormap[0] = 255; colormap[1] = 255; colormap[2] = 255; colormap[3] = 255;
    // Index 1: BlackPixel (0x000000) — exterior (i=0) & interior (i=256)
    colormap[4] = 0;   colormap[5] = 0;   colormap[6] = 0;   colormap[7] = 255;

    // Indices 2..255: vivid classic X11 PseudoColor HSV spectrum ramp
    for (let idx = 2; idx < 256; idx++) {
      // Smooth rainbow cycling with slight luminance modulation for crisp bands
      const t = (idx - 2) / 254;
      const hue = (t * 6.0) % 6.0;
      const c = 1.0;
      const x = 1.0 - Math.abs((hue % 2.0) - 1.0);
      let r = 0, g = 0, b = 0;
      if (hue < 1)      { r = c; g = x; b = 0; }
      else if (hue < 2) { r = x; g = c; b = 0; }
      else if (hue < 3) { r = 0; g = c; b = x; }
      else if (hue < 4) { r = 0; g = x; b = c; }
      else if (hue < 5) { r = x; g = 0; b = c; }
      else              { r = c; g = 0; b = x; }

      // Subtle 16-step value sawtooth reminiscent of X11 default PseudoColor cubes
      const shade = 0.72 + 0.28 * (((idx * 7) % 16) / 15);
      colormap[idx * 4 + 0] = Math.round(r * shade * 255);
      colormap[idx * 4 + 1] = Math.round(g * shade * 255);
      colormap[idx * 4 + 2] = Math.round(b * shade * 255);
      colormap[idx * 4 + 3] = 255;
    }
  })();

  // ---------------------------------------------------------------------------
  // Helpers: XBell, %.14g formatting, hostname, labels
  // ---------------------------------------------------------------------------
  let audioCtx = null;
  function xBell() {
    // Classic short 400Hz X11 terminal beep
    try {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
      }
      if (audioCtx) {
        if (audioCtx.state === "suspended") audioCtx.resume();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "square";
        osc.frequency.value = 400;
        gain.gain.setValueAtTime(0.05, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.08);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.08);
      }
    } catch (_) {
      // Ignore audio restrictions
    }
    // Brief visual bell fallback
    drawCanvas.classList.add("xbell-flash");
    setTimeout(() => drawCanvas.classList.remove("xbell-flash"), 70);
  }

  // Approximate C printf("%.14g", v)
  function format14g(v) {
    if (Object.is(v, -0)) v = 0;
    const s = v.toPrecision(14);
    if (s.includes("e")) {
      const [mant, exp] = s.split("e");
      return mant.replace(/\.?0+$/, "") + "e" + exp;
    }
    return s.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
  }

  function setIterLabel() {
    detailLabel.textContent = `${iter} iterations`;
  }

  function setXYLabels() {
    if (!zoomp) {
      xLabel.innerHTML = "&nbsp;";
      yLabel.innerHTML = "&nbsp;";
      return;
    }
    xLabel.textContent = `${format14g(zoomp.lx)} < x < ${format14g(zoomp.ux)}`;
    yLabel.textContent = `${format14g(zoomp.ly)} < y < ${format14g(zoomp.uy)}`;
  }

  function setMode(nextMode) {
    mode = nextMode;
    btnZoom.classList.toggle("is-active", mode === "zoom");
    btnJulia.classList.toggle("is-active", mode === "julia");
    clearRubberband();
  }

  function clearCanvas(ctx, canvas) {
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  function clearRubberband() {
    rbCtx.clearRect(0, 0, rbCanvas.width, rbCanvas.height);
  }

  // ---------------------------------------------------------------------------
  // mandel.c: resetmandel(), mandel(), zoom(), mooz(), redo(), detail(), reset()
  // ---------------------------------------------------------------------------
  function resetmandel() {
    setMode(null);
    if (zoomp) {
      // Pop stack back to root (mandel.c:69-72)
      while (zoomp.zp) {
        zoomp = zoomp.zp;
      }
    } else {
      // Initial bounds (mandel.c:76-77)
      zoomp = { zp: null, lx: -2.25, ux: 0.75, ly: -1.5, uy: 1.5 };
    }
    setXYLabels();
    setIterLabel();
    mandel(0);
  }

  function mandel(closure) {
    if (!zoomp) return;
    const renderId = ++mandelRenderId;
    const wwidth = drawCanvas.width;
    const wheight = drawCanvas.height;

    const incrx = (zoomp.ux - zoomp.lx) / wwidth;
    const incry = (zoomp.uy - zoomp.ly) / wheight;

    // mandel.c:128 — if (closure == 0) XClearWindow(...)
    if (closure === 0) {
      clearCanvas(drawCtx, drawCanvas);
    }

    const rowImg = drawCtx.createImageData(wwidth, 1);
    const data = rowImg.data;
    const maxIter = iter;
    const lx = zoomp.lx;
    const uy = zoomp.uy;

    let iy = 0;
    const rowsPerFrame = 16; // Progressive XPutImage scanline feel

    function drawChunk() {
      if (renderId !== mandelRenderId) return;

      const endY = Math.min(iy + rowsPerFrame, wheight);
      for (; iy < endY; iy++) {
        const y = uy - iy * incry;
        let x = lx;
        let p = 0;

        for (let ix = 0; ix < wwidth; ix++, x += incrx) {
          let wx = x;
          let wy = y;
          let i = 0;
          for (; i < maxIter; i++) {
            const wx2 = wx * wx;
            const wy2 = wy * wy;
            if (wx2 + wy2 > 4) break;
            wy = 2 * wx * wy + y;
            wx = wx2 - wy2 + x;
          }
          // mandel.c:159 — dp[ix] = i + bias (8-bit unsigned wrap)
          const cidx = ((i + bias) & 0xff) * 4;
          data[p++] = colormap[cidx];
          data[p++] = colormap[cidx + 1];
          data[p++] = colormap[cidx + 2];
          data[p++] = 255;
        }
        drawCtx.putImageData(rowImg, 0, iy);
      }

      if (iy < wheight) {
        requestAnimationFrame(drawChunk);
      }
    }

    requestAnimationFrame(drawChunk);
  }

  function startZoom() {
    if (zoomp === null) {
      xBell();
      return;
    }
    setMode(mode === "zoom" ? null : "zoom");
  }

  function mooz() {
    setMode(null);
    if (zoomp === null || zoomp.zp === null) {
      xBell();
      return;
    }
    zoomp = zoomp.zp;
    setXYLabels();
    mandel(0);
  }

  function redo() {
    setMode(null);
    if (zoomp === null) {
      xBell();
      return;
    }
    // mandel.c:286 — closure = 1 (redraw without clearing first)
    mandel(1);
  }

  function detail() {
    iter += depth > 1 ? 256 : 64;
    setIterLabel();
  }

  function resetIter() {
    iter = depth > 1 ? 256 : 64;
    setIterLabel();
  }

  function clearCallback() {
    setMode(null);
    mandelRenderId++;
    clearCanvas(drawCtx, drawCanvas);
  }

  function quitCallback() {
    setMode(null);
    mandelRenderId++;
    juliaRenderId++;
    xmandelWin.classList.add("hidden");
    juliaWin.classList.add("hidden");
    relaunchBox.classList.remove("hidden");
  }

  function relaunchXmandel() {
    relaunchBox.classList.add("hidden");
    xmandelWin.classList.remove("hidden");
    zoomp = null;
    iter = depth > 1 ? 256 : 64;
    setIterLabel();
    setXYLabels();
    clearCanvas(drawCtx, drawCanvas);
  }

  // ---------------------------------------------------------------------------
  // julia.c: julia()
  // ---------------------------------------------------------------------------
  function startJulia() {
    if (zoomp === null) {
      xBell();
      return;
    }
    setMode(mode === "julia" ? null : "julia");
  }

  function drawJulia(a, b) {
    lastJuliaC = { a, b };

    // Show separate Julia window if hidden
    const wasHidden = juliaWin.classList.contains("hidden");
    if (wasHidden) {
      juliaWin.classList.remove("hidden");
      // Keep inside viewport on smaller screens
      const rect = xmandelWin.getBoundingClientRect();
      const desiredLeft = rect.right + 16;
      if (desiredLeft + 264 > window.innerWidth) {
        juliaWin.style.left = `${Math.max(16, window.innerWidth - 280)}px`;
        juliaWin.style.top = `${Math.max(24, rect.top + 40)}px`;
      } else {
        juliaWin.style.left = `${desiredLeft}px`;
        juliaWin.style.top = `${rect.top}px`;
      }
    }

    // Sync canvas pixel resolution to Julia window size (julia.c:126-142)
    const width = Math.max(1, juliaBody.clientWidth);
    const height = Math.max(1, juliaBody.clientHeight);
    if (juliaCanvas.width !== width || juliaCanvas.height !== height) {
      juliaCanvas.width = width;
      juliaCanvas.height = height;
    }

    // julia.c:122-124 — XStoreName("%f + %fi") & XClearWindow
    juliaTitle.textContent = `${a.toFixed(6)} + ${b.toFixed(6)}i`;
    clearCanvas(juliaCtx, juliaCanvas);

    const renderId = ++juliaRenderId;
    const rowTop = juliaCtx.createImageData(width, 1);
    const rowBot = juliaCtx.createImageData(width, 1);
    const d1 = rowTop.data;
    const d2 = rowBot.data;

    const sx = -1.5;
    const sy = -1.5;
    const incrx = (-sx / width) * 2;
    const incry = (-sy / height) * 2;
    const maxIter = iter;
    const halfY = 1 + Math.floor(height / 2);

    let iy = 0;
    const rowsPerFrame = 8; // Top + bottom symmetric scanlines (16 rows/frame)

    function drawChunk() {
      if (renderId !== juliaRenderId) return;

      const endY = Math.min(iy + rowsPerFrame, halfY);
      for (; iy < endY; iy++) {
        const y = sy + iy * incry;
        let x = sx;

        for (let ix = 0; ix < width; ix++, x += incrx) {
          let wx = x;
          let wy = y;
          let i = 0;
          for (; i < maxIter; i++) {
            const wx2 = wx * wx;
            const wy2 = wy * wy;
            if (wx2 + wy2 > 4) break;
            wy = 2 * wx * wy + b;
            wx = wx2 - wy2 + a;
          }
          const cidx = ((i + bias) & 0xff) * 4;
          const r = colormap[cidx];
          const g = colormap[cidx + 1];
          const bl = colormap[cidx + 2];

          // Top scanline dp1[ix]
          const p1 = ix * 4;
          d1[p1] = r; d1[p1 + 1] = g; d1[p1 + 2] = bl; d1[p1 + 3] = 255;

          // Mirrored bottom scanline dp2[width - ix - 1] (julia.c:160)
          const p2 = (width - ix - 1) * 4;
          d2[p2] = r; d2[p2 + 1] = g; d2[p2 + 2] = bl; d2[p2 + 3] = 255;
        }

        juliaCtx.putImageData(rowTop, 0, iy);
        const mirrorY = height - iy;
        if (iy !== mirrorY && mirrorY < height) {
          juliaCtx.putImageData(rowBot, 0, mirrorY);
        }
      }

      if (iy < halfY) {
        requestAnimationFrame(drawChunk);
      }
    }

    requestAnimationFrame(drawChunk);
  }

  // ---------------------------------------------------------------------------
  // Pointer interaction on drawform (mandelzoom rubberband & julia point pick)
  // ---------------------------------------------------------------------------
  let draggingZoom = false;
  let winx0 = 0, winy0 = 0;
  let boxX0 = 0, boxY0 = 0, boxW = 0;

  function getCanvasCoords(e) {
    const rect = drawCanvas.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * drawCanvas.width);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * drawCanvas.height);
    return { x, y };
  }

  function computeSquareBox(x0, y0, x1, y1) {
    // Exact square rubberband logic from mandel.c:214-223 & 248-255
    let width = Math.abs(x1 - x0);
    const height = Math.abs(y1 - y0);
    if (width < height) width = height;
    const rx0 = x1 > x0 ? x0 : x0 - width;
    const ry0 = y1 > y0 ? y0 : y0 - width;
    return { x0: rx0, y0: ry0, width };
  }

  function drawXorRubberband(x0, y0, w) {
    clearRubberband();
    if (w <= 0) return;
    // High-contrast dashed/inverted X11 XOR-like outline
    rbCtx.save();
    rbCtx.strokeStyle = "#ffffff";
    rbCtx.lineWidth = 1;
    rbCtx.strokeRect(x0 + 0.5, y0 + 0.5, w, w);
    rbCtx.strokeStyle = "#000000";
    rbCtx.setLineDash([4, 4]);
    rbCtx.strokeRect(x0 + 0.5, y0 + 0.5, w, w);
    rbCtx.restore();
  }

  drawCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (mode === "zoom" && zoomp) {
      drawCanvas.setPointerCapture(e.pointerId);
      const pt = getCanvasCoords(e);
      winx0 = pt.x;
      winy0 = pt.y;
      boxX0 = winx0;
      boxY0 = winy0;
      boxW = 0;
      draggingZoom = true;
    }
  });

  drawCanvas.addEventListener("pointermove", (e) => {
    if (!draggingZoom || mode !== "zoom") return;
    const pt = getCanvasCoords(e);
    const sq = computeSquareBox(winx0, winy0, pt.x, pt.y);
    boxX0 = sq.x0;
    boxY0 = sq.y0;
    boxW = sq.width;
    drawXorRubberband(boxX0, boxY0, boxW);
  });

  drawCanvas.addEventListener("pointerup", (e) => {
    if (e.button !== 0) return;
    const pt = getCanvasCoords(e);

    if (mode === "zoom" && draggingZoom && zoomp) {
      draggingZoom = false;
      clearRubberband();

      const sq = computeSquareBox(winx0, winy0, pt.x, pt.y);
      if (sq.width < 2) {
        // Ignore zero-width click
        xBell();
        setMode(null);
        return;
      }

      const x0 = sq.x0;
      const y0 = sq.y0;
      const x1 = x0 + sq.width;
      const y1 = y0 + sq.width;

      const wwidth = drawCanvas.width;
      const wheight = drawCanvas.height;
      const tw = zoomp.ux - zoomp.lx;
      const th = zoomp.uy - zoomp.ly;

      // mandel.c:231-237 — push new zoomd onto stack
      zoomp = {
        zp: zoomp,
        lx: zoomp.lx + (x0 / wwidth) * tw,
        ux: zoomp.lx + (x1 / wwidth) * tw,
        ly: zoomp.uy - (y1 / wheight) * th,
        uy: zoomp.uy - (y0 / wheight) * th,
      };
      setMode(null);
      setXYLabels();
      mandel(0);
      return;
    }

    if (mode === "julia" && zoomp) {
      // julia.c:91-105 — validate click is inside drawform
      const wwidth = drawCanvas.width;
      const wheight = drawCanvas.height;
      if (pt.x <= 0 || pt.y <= 0 || pt.x > wwidth || pt.y > wheight) {
        xBell();
        return;
      }
      const a = (pt.x / wwidth) * (zoomp.ux - zoomp.lx) + zoomp.lx;
      const b = zoomp.uy - (pt.y / wheight) * (zoomp.uy - zoomp.ly);
      setMode(null);
      drawJulia(a, b);
    }
  });

  // ---------------------------------------------------------------------------
  // Draggable twm windows & focus z-order
  // ---------------------------------------------------------------------------
  let zTop = 10;
  function bringToFront(winEl) {
    winEl.style.zIndex = String(++zTop);
  }

  [xmandelWin, juliaWin].forEach((winEl) => {
    winEl.addEventListener("pointerdown", () => bringToFront(winEl));
  });

  document.querySelectorAll(".twm-titlebar[data-drag-target]").forEach((bar) => {
    const target = document.getElementById(bar.dataset.dragTarget);
    let dragging = false;
    let offsetX = 0, offsetY = 0;

    bar.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      bringToFront(target);
      bar.setPointerCapture(e.pointerId);
      const rect = target.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      dragging = true;
    });

    bar.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const left = Math.max(0, e.clientX - offsetX + window.scrollX);
      const top = Math.max(0, e.clientY - offsetY + window.scrollY);
      target.style.left = `${left}px`;
      target.style.top = `${top}px`;
    });

    bar.addEventListener("pointerup", () => {
      dragging = false;
    });
  });

  juliaClose.addEventListener("click", () => {
    juliaRenderId++;
    juliaWin.classList.add("hidden");
  });

  // ---------------------------------------------------------------------------
  // Wire up Xaw Command buttons
  // ---------------------------------------------------------------------------
  btnMandel.addEventListener("click", resetmandel);
  btnZoom.addEventListener("click", startZoom);
  btnUnzoom.addEventListener("click", mooz);
  btnRedo.addEventListener("click", redo);
  btnJulia.addEventListener("click", startJulia);
  btnClear.addEventListener("click", clearCallback);
  btnQuit.addEventListener("click", quitCallback);
  btnDetail.addEventListener("click", detail);
  btnReset.addEventListener("click", resetIter);
  relaunchBtn.addEventListener("click", relaunchXmandel);

  // Escape cancels zoom/julia selection mode
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && mode !== null) {
      setMode(null);
    }
  });

  // ---------------------------------------------------------------------------
  // Initial setup (xmandel.c:138, 180-184, 196-226)
  // ---------------------------------------------------------------------------
  hostLabel.textContent = (window.location.hostname || "localhost").slice(0, 20);
  setIterLabel();
  setXYLabels();
  clearCanvas(drawCtx, drawCanvas);
})();
