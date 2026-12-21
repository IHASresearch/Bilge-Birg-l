'use strict';

/**
 * ESP-SDR Studio — Yüksek Performanslı Canvas Görselleştirme Motoru
 * Spektrum, Şelale (Waterfall), I/Q Osiloskop ve Takımyıldız çizimleri.
 */
(function (global) {
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function buildPalette(stops) {
    const lut = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let s = 0;
      while (s < stops.length - 2 && t > stops[s + 1][0]) s++;
      const [t0, c0] = stops[s];
      const [t1, c1] = stops[s + 1];
      const u = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
      lut[i * 3] = Math.round(lerp(c0[0], c1[0], u));
      lut[i * 3 + 1] = Math.round(lerp(c0[1], c1[1], u));
      lut[i * 3 + 2] = Math.round(lerp(c0[2], c1[2], u));
    }
    return lut;
  }

  const COLORMAPS = {
    turbo: buildPalette([
      [0.0, [10, 14, 28]],
      [0.2, [28, 68, 168]],
      [0.42, [20, 184, 200]],
      [0.62, [120, 232, 92]],
      [0.8, [248, 186, 36]],
      [0.93, [238, 68, 34]],
      [1.0, [255, 240, 220]],
    ]),
    viridis: buildPalette([
      [0.0, [13, 10, 32]],
      [0.25, [59, 44, 114]],
      [0.5, [33, 128, 140]],
      [0.75, [94, 201, 98]],
      [1.0, [253, 231, 37]],
    ]),
    inferno: buildPalette([
      [0.0, [5, 4, 12]],
      [0.25, [68, 15, 118]],
      [0.5, [182, 54, 121]],
      [0.75, [251, 136, 97]],
      [1.0, [252, 255, 164]],
    ]),
    radar: buildPalette([
      [0.0, [5, 12, 10]],
      [0.3, [8, 48, 36]],
      [0.6, [16, 148, 100]],
      [0.85, [62, 235, 165]],
      [1.0, [225, 255, 240]],
    ]),
  };

  // Yaygın RF kanalları (kanal rehberi için)
  const CHANNEL_GUIDES = [
    ...Array.from({ length: 13 }, (_, i) => ({
      f: 2412 + i * 5,
      bw: 20,
      label: `Ch ${i + 1}`,
    })),
    { f: 5180, bw: 20, label: 'Ch 36' },
    { f: 5220, bw: 20, label: 'Ch 44' },
    { f: 5260, bw: 20, label: 'Ch 52' },
    { f: 5300, bw: 20, label: 'Ch 60' },
    { f: 5500, bw: 20, label: 'Ch 100' },
    { f: 5580, bw: 20, label: 'Ch 116' },
    { f: 5660, bw: 20, label: 'Ch 132' },
    { f: 5745, bw: 20, label: 'Ch 149' },
    { f: 5785, bw: 20, label: 'Ch 157' },
    { f: 5825, bw: 20, label: 'Ch 165' },
  ];

  class SdrRenderer {
    constructor(els) {
      this.specCanvas = els.spectrumCanvas;
      this.wfCanvas = els.waterfallCanvas;
      this.flowCanvas = els.flowCanvas;
      this.cbCanvas = els.colorbarCanvas;
      this.timeCanvas = els.timeCanvas;
      this.constCanvas = els.constellationCanvas;

      this.specCtx = this.specCanvas.getContext('2d');
      this.wfCtx = this.wfCanvas.getContext('2d');
      this.flowCtx = this.flowCanvas ? this.flowCanvas.getContext('2d') : null;
      this.cbCtx = this.cbCanvas.getContext('2d');
      this.timeCtx = this.timeCanvas.getContext('2d');
      this.constCtx = this.constCanvas.getContext('2d');

      this.minDb = -100;
      this.maxDb = -10;
      this.thresholdDb = -45;
      this.dbUnit = 'dBFS';
      this.colormapName = 'turbo';
      this.showMaxHold = true;
      this.showChannels = true;
      this.showPeakLabels = true;
      this.maxPeakLabels = 6;
      // Sinyal bant genişliği filtresi (MHz): null = tümü, 2 = <= 2 MHz dar bant
      this.maxSignalBwMhz = 2.0;
      this.activeChannelLabel = '';
      this.detectedPeaks = [];

      this.startMhz = 2402;
      this.endMhz = 2482;
      this.lastLive = null;
      this.lastMaxHold = null;

      this.cursor = null; // { x, y, freqMhz, db }
      this.pad = { left: 48, right: 14, top: 22, bottom: 26 };

      // Şelale kaydırma için offscreen tampon + zaman damgası
      this.wfSpeed = 2;
      this.wfStrip = document.createElement('canvas');
      this.wfStrip.width = 512;
      this.wfStrip.height = 240;
      this.wfStripCtx = this.wfStrip.getContext('2d');
      this.wfRowImg = null;
      this.wfFrameCount = 0;
      this.wfTimeMarks = []; // { y, label }

      // Spektral Akış (DPX fosfor yoğunluk) matrisi
      this.flowCols = 256;
      this.flowRows = 128;
      this.flowGrid = new Float32Array(this.flowCols * this.flowRows);
      this.flowOff = document.createElement('canvas');
      this.flowOff.width = this.flowCols;
      this.flowOff.height = this.flowRows;
      this.flowOffCtx = this.flowOff.getContext('2d');
      this.flowImg = this.flowOffCtx.createImageData(this.flowCols, this.flowRows);

      this._setupResize();
      this.drawColorbar();
      this.clearWaterfall();
    }

    _setupResize() {
      const resizeAll = () => {
        this._fitCanvas(this.specCanvas);
        this._fitCanvas(this.wfCanvas);
        if (this.flowCanvas) this._fitCanvas(this.flowCanvas);
        this._fitCanvas(this.timeCanvas);
        this._fitCanvas(this.constCanvas);
        if (this.lastLive) {
          this.drawSpectrum(this.lastLive, this.lastMaxHold, this.startMhz, this.endMhz);
        } else {
          this.drawEmptySpectrum();
        }
        this._renderWaterfallDisplay();
        this._renderFlowDisplay();
      };
      const ro = new ResizeObserver(resizeAll);
      ro.observe(this.specCanvas.parentElement);
      ro.observe(this.wfCanvas.parentElement);
      if (this.flowCanvas) ro.observe(this.flowCanvas.parentElement);
      ro.observe(this.timeCanvas.parentElement);
      ro.observe(this.constCanvas.parentElement);
      resizeAll();
    }

    _fitCanvas(canvas, preserve = false) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = preserve ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width === w && canvas.height === h) return;

      let snapshot = null;
      if (preserve && canvas.width > 0 && canvas.height > 0) {
        snapshot = document.createElement('canvas');
        snapshot.width = canvas.width;
        snapshot.height = canvas.height;
        snapshot.getContext('2d').drawImage(canvas, 0, 0);
      }
      canvas.width = w;
      canvas.height = h;
      if (snapshot) {
        canvas.getContext('2d').drawImage(snapshot, 0, 0, w, h);
      }
    }

    setRange(minDb, maxDb) {
      this.minDb = minDb;
      this.maxDb = Math.max(minDb + 10, maxDb);
      if (this.lastLive) this.drawSpectrum(this.lastLive, this.lastMaxHold, this.startMhz, this.endMhz);
      else this.drawEmptySpectrum();
    }

    setColormap(name) {
      this.colormapName = COLORMAPS[name] ? name : 'turbo';
      this.drawColorbar();
    }

    drawColorbar() {
      const w = this.cbCanvas.width;
      const h = this.cbCanvas.height;
      const img = this.cbCtx.createImageData(w, h);
      const lut = COLORMAPS[this.colormapName];
      for (let x = 0; x < w; x++) {
        const idx = Math.round((x / (w - 1)) * 255) * 3;
        for (let y = 0; y < h; y++) {
          const p = (y * w + x) * 4;
          img.data[p] = lut[idx];
          img.data[p + 1] = lut[idx + 1];
          img.data[p + 2] = lut[idx + 2];
          img.data[p + 3] = 255;
        }
      }
      this.cbCtx.putImageData(img, 0, 0);
    }

    clearWaterfall() {
      this.wfStripCtx.fillStyle = '#05080f';
      this.wfStripCtx.fillRect(0, 0, this.wfStrip.width, this.wfStrip.height);
      this.wfTimeMarks = [];
      this.wfFrameCount = 0;
      this.flowGrid.fill(0);
      this._renderWaterfallDisplay();
      this._renderFlowDisplay();
    }

    getWaterfallFreq(clientX) {
      const rect = this.wfCanvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const left = 46;
      const right = 10;
      const pw = rect.width - left - right;
      if (pw <= 0 || x < left || x > rect.width - right) return null;
      return this.startMhz + ((x - left) / pw) * (this.endMhz - this.startMhz);
    }

    updateCursor(clientX, clientY) {
      const rect = this.specCanvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const pw = rect.width - this.pad.left - this.pad.right;
      const ph = rect.height - this.pad.top - this.pad.bottom;
      if (x < this.pad.left || x > rect.width - this.pad.right || y < this.pad.top || y > rect.height - this.pad.bottom) {
        this.cursor = null;
        return null;
      }
      const fx = (x - this.pad.left) / pw;
      const fy = (y - this.pad.top) / ph;
      const freqMhz = this.startMhz + fx * (this.endMhz - this.startMhz);
      const db = this.maxDb - fy * (this.maxDb - this.minDb);
      this.cursor = { x, y, freqMhz, db };
      if (this.lastLive) this.drawSpectrum(this.lastLive, this.lastMaxHold, this.startMhz, this.endMhz);
      else this.drawEmptySpectrum();
      return this.cursor;
    }

    clearCursor() {
      this.cursor = null;
      if (this.lastLive) this.drawSpectrum(this.lastLive, this.lastMaxHold, this.startMhz, this.endMhz);
    }

    drawEmptySpectrum() {
      this.drawSpectrum(null, null, this.startMhz, this.endMhz);
    }

    drawSpectrum(live, maxHold, startMhz, endMhz) {
      this.lastLive = live;
      this.lastMaxHold = maxHold;
      this.startMhz = startMhz;
      this.endMhz = endMhz;

      const ctx = this.specCtx;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = this.specCanvas.width / dpr;
      const H = this.specCanvas.height / dpr;
      if (W < 20 || H < 20) return;

      const { left, right, top, bottom } = this.pad;
      const pw = W - left - right;
      const ph = H - top - bottom;
      const span = Math.max(0.1, endMhz - startMhz);

      ctx.save();
      ctx.scale(dpr, dpr);

      // Arka plan
      ctx.fillStyle = '#070b11';
      ctx.fillRect(0, 0, W, H);

      // Kanal rehberi (arka katman)
      if (this.showChannels) {
        ctx.font = '10px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'center';
        for (const ch of CHANNEL_GUIDES) {
          if (ch.f < startMhz || ch.f > endMhz) continue;
          const cx = left + ((ch.f - startMhz) / span) * pw;
          ctx.strokeStyle = 'rgba(34, 211, 238, 0.14)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx, top);
          ctx.lineTo(cx, top + ph);
          ctx.stroke();
          ctx.fillStyle = 'rgba(159, 177, 200, 0.55)';
          ctx.fillText(ch.label, cx, top - 6);
        }
      }

      // Yatay dB ızgarası
      const dbSpan = this.maxDb - this.minDb;
      const dbStep = dbSpan <= 40 ? 5 : dbSpan <= 80 ? 10 : 20;
      const firstDb = Math.ceil(this.minDb / dbStep) * dbStep;
      ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let db = firstDb; db <= this.maxDb; db += dbStep) {
        const y = top + ((this.maxDb - db) / dbSpan) * ph;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.13)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left + pw, y);
        ctx.stroke();
        ctx.fillStyle = '#7b90aa';
        ctx.fillText(`${db}`, left - 7, y);
      }

      // Dikey frekans ızgarası
      const targetTicks = Math.max(4, Math.min(10, Math.floor(pw / 90)));
      const rawStep = span / targetTicks;
      const niceSteps = [0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200];
      const fStep = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep);
      const firstF = Math.ceil(startMhz / fStep) * fStep;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let f = firstF; f <= endMhz + 0.001; f += fStep) {
        const x = left + ((f - startMhz) / span) * pw;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.11)';
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + ph);
        ctx.stroke();
        ctx.fillStyle = '#7b90aa';
        ctx.fillText(fStep < 1 ? f.toFixed(1) : f.toFixed(0), x, top + ph + 7);
      }

      // Eşik (Threshold) çizgisi
      const threshY = top + ((this.maxDb - this.thresholdDb) / dbSpan) * ph;
      if (threshY >= top && threshY <= top + ph) {
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.65)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(left, threshY);
        ctx.lineTo(left + pw, threshY);
        ctx.stroke();
        ctx.fillStyle = '#fca5a5';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`EŞİK ${this.thresholdDb} dB`, left + 6, threshY - 3);
        ctx.restore();
      }

      const dbToY = (db) => {
        const clamped = Math.max(this.minDb, Math.min(this.maxDb, db));
        return top + ((this.maxDb - clamped) / dbSpan) * ph;
      };

      // Çizim bölgesini kırp
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, pw, ph);
      ctx.clip();

      // Max-Hold izi
      if (this.showMaxHold && maxHold && maxHold.length > 1) {
        ctx.beginPath();
        for (let i = 0; i < maxHold.length; i++) {
          const x = left + (i / (maxHold.length - 1)) * pw;
          const y = dbToY(maxHold[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // Canlı spektrum izi
      if (live && live.length > 1) {
        let peakIdx = 0;
        let peakVal = -Infinity;
        ctx.beginPath();
        for (let i = 0; i < live.length; i++) {
          const v = live[i];
          if (v > peakVal) {
            peakVal = v;
            peakIdx = i;
          }
          const x = left + (i / (live.length - 1)) * pw;
          const y = dbToY(v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        // Dolgu gradyanı
        const grad = ctx.createLinearGradient(0, top, 0, top + ph);
        grad.addColorStop(0, 'rgba(34, 211, 238, 0.36)');
        grad.addColorStop(0.65, 'rgba(16, 185, 129, 0.12)');
        grad.addColorStop(1, 'rgba(16, 185, 129, 0.01)');

        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.lineTo(left + pw, top + ph);
        ctx.lineTo(left, top + ph);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        // Çoklu Tepe Tespiti ve İlgili Bölgeye Etiketleme (P1..P6)
        // Canlı izde eşik üstü tepe yoksa (kısa patlamalı RF sinyallerinde olduğu gibi) Max-Hold izini de analiz et
        let peaks = this._detectPeaks(live, startMhz, endMhz);
        if (this.showMaxHold && maxHold && maxHold.length === live.length && !peaks.some((p) => p.aboveThreshold)) {
          const mhPeaks = this._detectPeaks(maxHold, startMhz, endMhz);
          if (mhPeaks.length) peaks = mhPeaks;
        }
        this.detectedPeaks = peaks;
        if (this.showPeakLabels && this.detectedPeaks.length) {
          this._drawPeakAnnotations(ctx, this.detectedPeaks, live.length, left, top, pw, ph, dbToY);
        }
      }

      // İmleç artı çizgisi
      if (this.cursor) {
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(this.cursor.x, top);
        ctx.lineTo(this.cursor.x, top + ph);
        ctx.moveTo(left, this.cursor.y);
        ctx.lineTo(left + pw, this.cursor.y);
        ctx.stroke();
      }
      ctx.restore();

      // Çerçeve
      ctx.strokeStyle = '#223247';
      ctx.lineWidth = 1;
      ctx.strokeRect(left, top, pw, ph);

      ctx.restore();
    }

    _classifyArea(freqMhz) {
      if (freqMhz >= 2400 && freqMhz <= 2485) {
        if (Math.abs(freqMhz - 2402) < 1.2 || Math.abs(freqMhz - 2426) < 1.2 || Math.abs(freqMhz - 2480) < 1.2) {
          return 'BLE / 2.4G';
        }
        const ch = Math.round((freqMhz - 2412) / 5) + 1;
        return ch >= 1 && ch <= 13 ? `Wi-Fi Ch ${ch}` : '2.4G ISM';
      }
      if (freqMhz >= 5150 && freqMhz <= 5350) return '5G Wi-Fi';
      if (freqMhz >= 5470 && freqMhz <= 5725) return '5G DFS';
      if (freqMhz >= 5725 && freqMhz <= 5895) return '5.8G FPV/ISM';
      if (freqMhz >= 2500 && freqMhz <= 2690) return '2.6G LTE';
      return 'RF Tepe';
    }

    _detectPeaks(values, startMhz, endMhz) {
      const n = values.length;
      if (n < 8) return [];
      const span = Math.max(0.1, endMhz - startMhz);

      // Gürültü tabanı tahmini (35. yüzdelik)
      const sample = [];
      const step = Math.max(1, Math.floor(n / 128));
      for (let i = 0; i < n; i += step) sample.push(values[i]);
      sample.sort((a, b) => a - b);
      const noiseFloor = sample[Math.floor(sample.length * 0.35)] ?? -100;

      const minSep = Math.max(8, Math.floor(n * 0.055));
      const winR = Math.max(3, Math.floor(minSep / 3));
      const minProminence = 5;
      const cutoff = Math.max(this.thresholdDb, noiseFloor + minProminence);

      // Yerel maksimumları topla
      const candidates = [];
      let bestIdx = 0;
      let bestVal = -Infinity;
      for (let i = 0; i < n; i++) {
        const v = values[i];
        if (v > bestVal) {
          bestVal = v;
          bestIdx = i;
        }
        if (i < 2 || i >= n - 2 || v < cutoff) continue;
        let isMax = true;
        const lo = Math.max(0, i - winR);
        const hi = Math.min(n - 1, i + winR);
        for (let k = lo; k <= hi; k++) {
          if (k !== i && values[k] > v) {
            isMax = false;
            break;
          }
        }
        if (isMax) candidates.push({ idx: i, db: v });
      }

      // Her aday için gerçek -6 dB sinyal bant genişliğini ölç (OFDM iç çukurlarını atlayan zarf ile)
      const bridgeBins = Math.max(2, Math.round((0.35 / span) * (n - 1)));
      const measurePeak = (idx, db) => {
        const dropLevel = Math.max(noiseFloor + 2.5, db - 6);
        const maxHalfW = Math.floor(n * 0.45);
        let l = idx;
        let r = idx;
        while (l > Math.max(0, idx - maxHalfW)) {
          let localMax = -Infinity;
          const from = Math.max(0, l - bridgeBins);
          for (let k = from; k < l; k++) if (values[k] > localMax) localMax = values[k];
          if (localMax <= dropLevel) break;
          l--;
        }
        while (r < Math.min(n - 1, idx + maxHalfW)) {
          let localMax = -Infinity;
          const to = Math.min(n - 1, r + bridgeBins);
          for (let k = r + 1; k <= to; k++) if (values[k] > localMax) localMax = values[k];
          if (localMax <= dropLevel) break;
          r++;
        }
        const freqMhz = startMhz + (idx / (n - 1)) * span;
        const bwMhz = Math.max(span / (n - 1), ((r - l) / (n - 1)) * span);
        const matchesBw = this.maxSignalBwMhz === null || bwMhz <= this.maxSignalBwMhz;
        return {
          idx,
          leftIdx: l,
          rightIdx: r,
          freqMhz,
          bwMhz,
          db,
          snrDb: db - noiseFloor,
          aboveThreshold: db >= this.thresholdDb,
          matchesBw,
          area: this.activeChannelLabel || this._classifyArea(freqMhz),
        };
      };

      candidates.sort((a, b) => b.db - a.db);
      const selected = [];
      const maxN = Math.max(1, this.maxPeakLabels);
      for (const c of candidates) {
        if (selected.length >= maxN) break;
        if (!selected.every((p) => Math.abs(p.idx - c.idx) >= minSep)) continue;
        const measured = measurePeak(c.idx, c.db);
        if (this.maxSignalBwMhz !== null && !measured.matchesBw) continue;
        selected.push(measured);
      }

      // Bant genişliği filtresi açıkken eşleşen sinyal yoksa, yalnızca filtre kapalıysa genel P1 göster
      if (!selected.length && this.maxSignalBwMhz === null) {
        selected.push(measurePeak(bestIdx, bestVal));
      }

      return selected.map((p, rank) => ({ ...p, rank: rank + 1 }));
    }

    _formatBw(bwMhz) {
      return bwMhz < 1 ? `${(bwMhz * 1000).toFixed(0)} kHz` : `${bwMhz.toFixed(2)} MHz`;
    }

    _drawPeakAnnotations(ctx, peaks, n, left, top, pw, ph, dbToY) {
      const placedBoxes = [];
      const badgeH = 34;

      for (const p of peaks) {
        const px = left + (p.idx / (n - 1)) * pw;
        const py = dbToY(p.db);
        const lx = left + (p.leftIdx / (n - 1)) * pw;
        const rx = left + (p.rightIdx / (n - 1)) * pw;
        const isNarrowHit = this.maxSignalBwMhz !== null && p.matchesBw && p.aboveThreshold;
        const color = isNarrowHit ? '#10b981' : p.aboveThreshold ? '#ef4444' : '#f59e0b';
        const areaFill = isNarrowHit
          ? 'rgba(16, 185, 129, 0.14)'
          : p.aboveThreshold
            ? 'rgba(239, 68, 68, 0.11)'
            : 'rgba(245, 158, 11, 0.08)';
        const borderCol = isNarrowHit
          ? 'rgba(16, 185, 129, 0.85)'
          : p.aboveThreshold
            ? 'rgba(239, 68, 68, 0.8)'
            : 'rgba(245, 158, 11, 0.72)';

        // 1. İlgili sinyal bölgesini vurgula
        const regionW = Math.max(6, rx - lx);
        ctx.fillStyle = areaFill;
        ctx.fillRect(lx, py, regionW, top + ph - py);

        // 2. Tepe dikey referans çizgisi
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = isNarrowHit
          ? 'rgba(16, 185, 129, 0.5)'
          : p.aboveThreshold
            ? 'rgba(239, 68, 68, 0.45)'
            : 'rgba(245, 158, 11, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px, py + 4);
        ctx.lineTo(px, top + ph);
        ctx.stroke();
        ctx.restore();

        // 3. Tepe noktası işareti
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(px, py, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#070b11';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // 4. Etiket metinleri (Satır 1: P# · Alan · BW, Satır 2: Frekans | Güç)
        const bwText = this._formatBw(p.bwMhz);
        const line1 = `P${p.rank} · ${p.area} · BW ${bwText}`;
        const line2 = `${p.freqMhz.toFixed(2)} MHz  |  ${p.db.toFixed(1)} ${this.dbUnit}`;

        ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
        const w1 = ctx.measureText(line1).width;
        ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
        const w2 = ctx.measureText(line2).width;
        const bw = Math.max(w1, w2) + 16;

        let bx = Math.min(Math.max(left + 4, px - bw / 2), left + pw - bw - 4);
        let by = Math.max(top + 4, py - badgeH - 12);

        for (let tries = 0; tries < 8; tries++) {
          const hit = placedBoxes.find(
            (b) => !(bx + bw + 4 < b.x || bx > b.x + b.w + 4 || by + badgeH + 3 < b.y || by > b.y + b.h + 3),
          );
          if (!hit) break;
          const upY = hit.y - badgeH - 4;
          if (upY >= top + 3) {
            by = upY;
          } else {
            by = Math.min(top + ph - badgeH - 4, hit.y + hit.h + 4);
          }
        }
        placedBoxes.push({ x: bx, y: by, w: bw, h: badgeH });

        // 5. Etiket ile tepe noktası arasında bağlantı çizgisi
        const anchorX = Math.min(Math.max(bx + 6, px), bx + bw - 6);
        const anchorY = by + badgeH <= py ? by + badgeH : by;
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(anchorX, anchorY);
        ctx.lineTo(px, py);
        ctx.stroke();

        // 6. Etiket kutusu
        ctx.fillStyle = 'rgba(10, 16, 26, 0.93)';
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, badgeH, 5);
        ctx.fill();
        ctx.stroke();

        ctx.font = '700 10px "Inter", "Segoe UI", sans-serif';
        ctx.fillStyle = isNarrowHit ? '#6ee7b7' : p.aboveThreshold ? '#fca5a5' : '#fcd34d';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(line1, bx + bw / 2, by + 10.5);

        ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(line2, bx + bw / 2, by + 24);
      }
    }

    pushWaterfallRow(spectrum) {
      if (!spectrum || !spectrum.length) return;
      const sw = this.wfStrip.width;
      const sh = this.wfStrip.height;
      const speed = Math.max(1, Math.min(4, this.wfSpeed | 0));

      // Offscreen şelale bandını aşağı kaydır
      this.wfStripCtx.drawImage(this.wfStrip, 0, 0, sw, sh - speed, 0, speed, sw, sh - speed);

      if (!this.wfRowImg || this.wfRowImg.width !== sw) {
        this.wfRowImg = this.wfStripCtx.createImageData(sw, 1);
      }
      const data = this.wfRowImg.data;
      const lut = COLORMAPS[this.colormapName];
      const n = spectrum.length;
      const dbSpan = this.maxDb - this.minDb;

      for (let x = 0; x < sw; x++) {
        const idx = Math.min(n - 1, Math.floor((x / sw) * n));
        const norm = Math.max(0, Math.min(1, (spectrum[idx] - this.minDb) / dbSpan));
        const ci = Math.round(norm * 255) * 3;
        const p = x * 4;
        data[p] = lut[ci];
        data[p + 1] = lut[ci + 1];
        data[p + 2] = lut[ci + 2];
        data[p + 3] = 255;
      }
      for (let r = 0; r < speed; r++) {
        this.wfStripCtx.putImageData(this.wfRowImg, 0, r);
      }

      // Zaman işaretlerini kaydır ve periyodik olarak ekle
      for (const m of this.wfTimeMarks) m.y += speed;
      this.wfTimeMarks = this.wfTimeMarks.filter((m) => m.y < sh);
      if (this.wfFrameCount % Math.max(12, Math.round(36 / speed)) === 0) {
        const label = new Date().toLocaleTimeString('tr-TR', { hour12: false });
        this.wfTimeMarks.unshift({ y: 4, label });
      }
      this.wfFrameCount++;

      // Spektral Akış (DPX Fosfor Yoğunluk) matrisini güncelle
      this._updateSpectralFlow(spectrum);

      this._renderWaterfallDisplay();
      this._renderFlowDisplay();
    }

    _updateSpectralFlow(spectrum) {
      const cols = this.flowCols;
      const rows = this.flowRows;
      const grid = this.flowGrid;
      const decay = 0.92;
      for (let i = 0; i < grid.length; i++) {
        grid[i] *= decay;
      }

      const n = spectrum.length;
      const dbSpan = this.maxDb - this.minDb;
      for (let x = 0; x < cols; x++) {
        const i0 = Math.floor((x / cols) * n);
        const i1 = Math.max(i0 + 1, Math.floor(((x + 1) / cols) * n));
        let vMax = -Infinity;
        for (let i = i0; i < i1 && i < n; i++) {
          if (spectrum[i] > vMax) vMax = spectrum[i];
        }
        const norm = Math.max(0, Math.min(1, (vMax - this.minDb) / dbSpan));
        const yf = (1 - norm) * (rows - 1);
        const y = Math.round(yf);
        const idx = y * cols + x;
        grid[idx] = Math.min(1, grid[idx] + 0.48);
        if (y > 0) grid[idx - cols] = Math.min(1, grid[idx - cols] + 0.22);
        if (y < rows - 1) grid[idx + cols] = Math.min(1, grid[idx + cols] + 0.22);
      }
    }

    _renderWaterfallDisplay() {
      const ctx = this.wfCtx;
      if (!ctx || !this.wfCanvas.width || !this.wfCanvas.height) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = this.wfCanvas.width / dpr;
      const H = this.wfCanvas.height / dpr;
      if (W < 30 || H < 30) return;

      const left = 46;
      const right = 10;
      const top = 22;
      const bottom = 22;
      const pw = W - left - right;
      const ph = H - top - bottom;
      const span = Math.max(0.1, this.endMhz - this.startMhz);

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#05080f';
      ctx.fillRect(0, 0, W, H);

      // Şelale görüntüsünü çiz
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.wfStrip, left, top, pw, ph);

      // Frekans ekseni ve dikey ızgara
      const targetTicks = Math.max(4, Math.min(8, Math.floor(pw / 85)));
      const rawStep = span / targetTicks;
      const niceSteps = [0.5, 1, 2, 5, 10, 20, 25, 50, 100];
      const fStep = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep);
      const firstF = Math.ceil(this.startMhz / fStep) * fStep;

      ctx.font = '10px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let f = firstF; f <= this.endMhz + 0.001; f += fStep) {
        const x = left + ((f - this.startMhz) / span) * pw;
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + ph);
        ctx.stroke();
        ctx.fillStyle = '#7b90aa';
        ctx.fillText(fStep < 1 ? f.toFixed(1) : f.toFixed(0), x, top + ph + 5);
      }

      // Sol zaman damgaları
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.font = '9.5px "JetBrains Mono", Consolas, monospace';
      const scaleY = ph / this.wfStrip.height;
      for (const m of this.wfTimeMarks) {
        const y = top + m.y * scaleY;
        if (y < top + 6 || y > top + ph - 6) continue;
        ctx.fillStyle = '#687c96';
        ctx.fillText(m.label.slice(3), left - 5, y);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
        ctx.beginPath();
        ctx.moveTo(left - 2, y);
        ctx.lineTo(left + 4, y);
        ctx.stroke();
      }

      // Tespit edilen tepeler için şelale üzerinde ince dikey kılavuz çizgisi
      for (const p of this.detectedPeaks || []) {
        if (!p.aboveThreshold) continue;
        const px = left + ((p.freqMhz - this.startMhz) / span) * pw;
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = p.matchesBw ? 'rgba(16, 185, 129, 0.7)' : 'rgba(239, 68, 68, 0.5)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px, top);
        ctx.lineTo(px, top + ph);
        ctx.stroke();
        ctx.restore();
      }

      ctx.strokeStyle = '#223247';
      ctx.lineWidth = 1;
      ctx.strokeRect(left, top, pw, ph);
      ctx.restore();
    }

    _renderFlowDisplay() {
      const ctx = this.flowCtx;
      if (!ctx || !this.flowCanvas || !this.flowCanvas.width || !this.flowCanvas.height) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = this.flowCanvas.width / dpr;
      const H = this.flowCanvas.height / dpr;
      if (W < 30 || H < 30) return;

      const left = 40;
      const right = 10;
      const top = 22;
      const bottom = 22;
      const pw = W - left - right;
      const ph = H - top - bottom;
      const span = Math.max(0.1, this.endMhz - this.startMhz);
      const dbSpan = this.maxDb - this.minDb;

      // Yoğunluk matrisini RGBA görüntüye çevir
      const lut = COLORMAPS[this.colormapName];
      const imgData = this.flowImg.data;
      const grid = this.flowGrid;
      for (let i = 0; i < grid.length; i++) {
        const v = grid[i];
        const p = i * 4;
        if (v < 0.02) {
          imgData[p] = 5;
          imgData[p + 1] = 8;
          imgData[p + 2] = 15;
          imgData[p + 3] = 255;
        } else {
          // Gama eğrisi: kısa süreli dar bant sinyaller parlak görünsün
          const g = Math.min(1, Math.pow(v, 0.65));
          const ci = Math.round(g * 255) * 3;
          imgData[p] = lut[ci];
          imgData[p + 1] = lut[ci + 1];
          imgData[p + 2] = lut[ci + 2];
          imgData[p + 3] = 255;
        }
      }
      this.flowOffCtx.putImageData(this.flowImg, 0, 0);

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#05080f';
      ctx.fillRect(0, 0, W, H);

      // DPX fosfor yoğunluk katmanını çiz
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.flowOff, left, top, pw, ph);

      // Yatay dB ızgarası
      const dbStep = dbSpan <= 50 ? 10 : 20;
      const firstDb = Math.ceil(this.minDb / dbStep) * dbStep;
      ctx.font = '9.5px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let db = firstDb; db <= this.maxDb; db += dbStep) {
        const y = top + ((this.maxDb - db) / dbSpan) * ph;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.13)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left + pw, y);
        ctx.stroke();
        ctx.fillStyle = '#687c96';
        ctx.fillText(`${db}`, left - 5, y);
      }

      // Dikey MHz ekseni
      const targetTicks = Math.max(3, Math.min(7, Math.floor(pw / 85)));
      const rawStep = span / targetTicks;
      const niceSteps = [0.5, 1, 2, 5, 10, 20, 25, 50, 100];
      const fStep = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep);
      const firstF = Math.ceil(this.startMhz / fStep) * fStep;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let f = firstF; f <= this.endMhz + 0.001; f += fStep) {
        const x = left + ((f - this.startMhz) / span) * pw;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + ph);
        ctx.stroke();
        ctx.fillStyle = '#7b90aa';
        ctx.fillText(fStep < 1 ? f.toFixed(1) : f.toFixed(0), x, top + ph + 5);
      }

      // Eşik çizgisi
      const ty = top + ((this.maxDb - this.thresholdDb) / dbSpan) * ph;
      if (ty >= top && ty <= top + ph) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
        ctx.beginPath();
        ctx.moveTo(left, ty);
        ctx.lineTo(left + pw, ty);
        ctx.stroke();
        ctx.restore();
      }

      // Anlık beyaz-camgöbeği akış izi (canlı iz)
      if (this.lastLive && this.lastLive.length > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, pw, ph);
        ctx.clip();
        ctx.beginPath();
        for (let i = 0; i < this.lastLive.length; i++) {
          const x = left + (i / (this.lastLive.length - 1)) * pw;
          const c = Math.max(this.minDb, Math.min(this.maxDb, this.lastLive[i]));
          const y = top + ((this.maxDb - c) / dbSpan) * ph;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(224, 247, 255, 0.65)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }

      ctx.strokeStyle = '#223247';
      ctx.lineWidth = 1;
      ctx.strokeRect(left, top, pw, ph);
      ctx.restore();
    }

    drawIQ(iq) {
      this._drawTimeDomain(iq);
      this._drawConstellation(iq);
    }

    _drawTimeDomain(iq) {
      const ctx = this.timeCtx;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = this.timeCanvas.width / dpr;
      const H = this.timeCanvas.height / dpr;
      if (W < 10 || H < 10) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#070b11';
      ctx.fillRect(0, 0, W, H);

      const mid = H / 2;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(W, mid);
      ctx.stroke();

      if (!iq || iq.length < 4) {
        ctx.fillStyle = '#687c96';
        ctx.font = '11px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Burst I/Q modunda canlı I/Q dalga formu gösterilir', W / 2, mid);
        ctx.restore();
        return;
      }

      const count = Math.min(256, iq.length >> 1);
      const amp = H * 0.42;

      // I kanalı
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const x = (i / (count - 1)) * W;
        const y = mid - iq[i * 2] * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Q kanalı
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const x = (i / (count - 1)) * W;
        const y = mid - iq[i * 2 + 1] * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.restore();
    }

    _drawConstellation(iq) {
      const ctx = this.constCtx;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = this.constCanvas.width / dpr;
      const H = this.constCanvas.height / dpr;
      if (W < 10 || H < 10) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#070b11';
      ctx.fillRect(0, 0, W, H);

      const cx = W / 2;
      const cy = H / 2;
      const r = Math.min(W, H) * 0.42;

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
      ctx.beginPath();
      ctx.moveTo(cx - r, cy);
      ctx.lineTo(cx + r, cy);
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx, cy + r);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      if (iq && iq.length >= 4) {
        const total = iq.length >> 1;
        const step = Math.max(1, Math.floor(total / 800));
        ctx.fillStyle = 'rgba(34, 211, 238, 0.55)';
        for (let i = 0; i < total; i += step) {
          const x = cx + iq[i * 2] * r;
          const y = cy - iq[i * 2 + 1] * r;
          ctx.fillRect(x - 1, y - 1, 2, 2);
        }
      }
      ctx.restore();
    }
  }

  global.SdrRenderer = SdrRenderer;
})(window);
