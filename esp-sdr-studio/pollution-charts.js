'use strict';

/**
 * ESP-SDR Studio — Yüksek Çözünürlüklü 4 Panelli Kanal Kirlilik Grafikleri Üreticisi
 * Koyu (Ekran) ve Açık (Word/Sunum Raporu) temalarını destekler.
 */
(function (global) {
  const THEMES = {
    dark: {
      bg: '#070b11',
      card: '#0d131d',
      border: '#223247',
      grid: 'rgba(148, 163, 184, 0.16)',
      text0: '#e7effa',
      text1: '#9fb1c8',
      text2: '#687c96',
      accent: '#22d3ee',
      peak: '#ef4444',
      mean: '#38bdf8',
      noise: '#94a3b8',
      fillRange: 'rgba(56, 189, 248, 0.14)',
      compDuty: '#22d3ee',
      compMean: '#f59e0b',
      compPeak: '#ef4444',
    },
    light: {
      bg: '#f8fafc',
      card: '#ffffff',
      border: '#cbd5e1',
      grid: 'rgba(100, 116, 139, 0.2)',
      text0: '#0f172a',
      text1: '#334155',
      text2: '#64748b',
      accent: '#0284c7',
      peak: '#dc2626',
      mean: '#0284c7',
      noise: '#64748b',
      fillRange: 'rgba(2, 132, 199, 0.12)',
      compDuty: '#0284c7',
      compMean: '#d97706',
      compPeak: '#dc2626',
    },
  };

  function drawCard(ctx, x, y, w, h, title, subtitle, T) {
    ctx.fillStyle = T.card;
    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = T.text0;
    ctx.font = '700 15px "Inter", "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(title, x + 16, y + 14);

    if (subtitle) {
      ctx.fillStyle = T.text2;
      ctx.font = '500 11.5px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(subtitle, x + w - 16, y + 16);
    }
  }

  /**
   * 1600x1040 4-panelli kirlilik rapor grafiğini verilen canvas'a çizer.
   */
  function renderPollutionReportCanvas(canvas, results, meta, themeName = 'dark') {
    const T = THEMES[themeName] || THEMES.dark;
    const W = 1600;
    const H = 1040;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, W, H);

    const sorted = [...results].sort((a, b) => a.freq - b.freq);
    if (!sorted.length) return;

    const byClean = [...sorted].sort((a, b) => a.pollutionIndex - b.pollutionIndex);
    const best = byClean[0];
    const worst = byClean[byClean.length - 1];
    const avgIdx = (sorted.reduce((s, r) => s + r.pollutionIndex, 0) / sorted.length).toFixed(1);
    const avgDuty = (sorted.reduce((s, r) => s + r.dutyCyclePct, 0) / sorted.length).toFixed(1);

    // Üst Başlık ve Karar Özeti Şeridi
    ctx.fillStyle = T.card;
    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(24, 18, W - 48, 86, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = T.text0;
    ctx.font = '700 22px "Inter", "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('ESP-SDR Studio · Kablosuz Kanal Kirlilik Analizi & Karar Raporu', 42, 32);

    ctx.fillStyle = T.text1;
    ctx.font = '500 12.5px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(
      `Cihaz: ${meta.device || 'ESP32-C5'}  |  Anten: ${meta.antennaText || 'Harici'}  |  Dinleme: ${
        meta.dwellSec || 1
      } sn/kanal  |  Kanal: ${sorted.length}  |  Tarih: ${new Date().toLocaleString('tr-TR')}`,
      42,
      64,
    );

    // Sağ üst karar rozetleri
    const pills = [
      { title: 'EN TEMİZ (ÖNERİLEN)', val: `${best.channel} (${best.pollutionIndex}/100)`, col: '#10b981' },
      { title: 'EN KİRLİ KANAL', val: `${worst.channel} (${worst.pollutionIndex}/100)`, col: '#ef4444' },
      { title: 'ORT. KİRLİLİK / DOLULUK', val: `${avgIdx}/100 · %${avgDuty}`, col: T.accent },
    ];
    let px = W - 40;
    for (let i = pills.length - 1; i >= 0; i--) {
      const p = pills[i];
      const pw = 215;
      px -= pw;
      ctx.fillStyle = themeName === 'dark' ? 'rgba(15, 23, 42, 0.9)' : '#f1f5f9';
      ctx.strokeStyle = p.col;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.roundRect(px, 31, pw, 58, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = T.text2;
      ctx.font = '700 9.5px "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(p.title, px + 12, 41);

      ctx.fillStyle = p.col;
      ctx.font = '700 14.5px "JetBrains Mono", Consolas, monospace';
      ctx.fillText(p.val, px + 12, 59);
      px -= 12;
    }

    const padX = 24;
    const gap = 18;
    const cardW = (W - padX * 2 - gap) / 2;
    const cardH = 442;
    const row1Y = 122;
    const row2Y = row1Y + cardH + gap;

    // 1) SOL ÜST: Kanal Bazlı Kirlilik İndeksi (0-100) + Karar Sınırları
    drawCard(
      ctx,
      padX,
      row1Y,
      cardW,
      cardH,
      '1. Kanal Kirlilik İndeksi (0–100) ve Karar Bölgeleri',
      '0–25 Temiz · 26–50 Orta · 51–75 Kirli · 76–100 Çok Kirli',
      T,
    );
    drawPollutionIndexChart(ctx, padX + 54, row1Y + 52, cardW - 76, cardH - 102, sorted, best, T);

    // 2) SAĞ ÜST: Zaman-Frekans Doluluk Oranı (%) + Dar Bant Sinyal Sayısı
    drawCard(
      ctx,
      padX + cardW + gap,
      row1Y,
      cardW,
      cardH,
      '2. Kanal Doluluk Oranı (%) ve Dar Bant Sinyal Tespiti',
      `Filtre: ${meta.bwLabel || '≤ 2 MHz'}`,
      T,
    );
    drawOccupancyChart(ctx, padX + cardW + gap + 54, row1Y + 52, cardW - 76, cardH - 102, sorted, T);

    // 3) SOL ALT: Kanal Güç Profili (Tepe · Ortalama · Gürültü Tabanı)
    drawCard(
      ctx,
      padX,
      row2Y,
      cardW,
      cardH,
      '3. Kanal RF Güç Profili (Tepe / Ortalama / Gürültü Tabanı)',
      sorted[0].unit || 'dBFS',
      T,
    );
    drawPowerProfileChart(ctx, padX + 58, row2Y + 52, cardW - 80, cardH - 106, sorted, T);

    // 4) SAĞ ALT: Kirlilik İndeksi Bileşen Dağılımı (%50 Doluluk + %30 Enerji + %20 Tepe)
    drawCard(
      ctx,
      padX + cardW + gap,
      row2Y,
      cardW,
      cardH,
      '4. Kirlilik İndeksi Bileşen Katkısı (Yığılmış Analiz)',
      '50% Doluluk + 30% Ort. Enerji + 20% Tepe',
      T,
    );
    drawBreakdownChart(ctx, padX + cardW + gap + 54, row2Y + 52, cardW - 76, cardH - 106, sorted, T);
  }

  function drawAxesGrid(ctx, x, y, w, h, yTicks, fmtY, T) {
    ctx.font = '11px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of yTicks) {
      const py = y + h - t.norm * h;
      ctx.strokeStyle = T.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, py);
      ctx.lineTo(x + w, py);
      ctx.stroke();
      ctx.fillStyle = T.text2;
      ctx.fillText(fmtY(t.val), x - 8, py);
    }
    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x, y, w, h);
  }

  function drawChannelXLabels(ctx, x, y, w, h, sorted, T) {
    const n = sorted.length;
    const step = w / n;
    const skip = n > 18 ? 2 : 1;
    ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < n; i += skip) {
      const cx = x + (i + 0.5) * step;
      ctx.fillStyle = T.text1;
      ctx.fillText(sorted[i].channel.replace('Ch ', 'C'), cx, y + h + 7);
      if (n <= 15) {
        ctx.fillStyle = T.text2;
        ctx.font = '9.5px "JetBrains Mono", Consolas, monospace';
        ctx.fillText(`${sorted[i].freq}`, cx, y + h + 21);
        ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
      }
    }
  }

  function drawPollutionIndexChart(ctx, x, y, w, h, sorted, best, T) {
    const ticks = [0, 25, 50, 75, 100].map((v) => ({ val: v, norm: v / 100 }));
    drawAxesGrid(ctx, x, y, w, h, ticks, (v) => String(v), T);

    // Karar eşik çizgileri (25, 50, 75)
    const zones = [
      { v: 25, col: 'rgba(16, 185, 129, 0.55)', lbl: 'TEMİZ ≤25' },
      { v: 50, col: 'rgba(234, 179, 8, 0.55)', lbl: 'ORTA ≤50' },
      { v: 75, col: 'rgba(239, 68, 68, 0.55)', lbl: 'ÇOK KİRLİ >75' },
    ];
    for (const z of zones) {
      const py = y + h - (z.v / 100) * h;
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = z.col;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, py);
      ctx.lineTo(x + w, py);
      ctx.stroke();
      ctx.fillStyle = z.col;
      ctx.font = '700 9.5px "Inter", sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(z.lbl, x + w - 5, py - 2);
      ctx.restore();
    }

    const n = sorted.length;
    const slot = w / n;
    const barW = Math.max(8, Math.min(34, slot * 0.62));

    for (let i = 0; i < n; i++) {
      const r = sorted[i];
      const cx = x + (i + 0.5) * slot;
      const bh = Math.max(3, (r.pollutionIndex / 100) * h);
      const bx = cx - barW / 2;
      const by = y + h - bh;

      ctx.fillStyle = r.decision.color;
      ctx.beginPath();
      ctx.roundRect(bx, by, barW, bh, [4, 4, 0, 0]);
      ctx.fill();

      // Değer etiketi
      ctx.fillStyle = T.text0;
      ctx.font = '700 11px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(r.pollutionIndex), cx, by - 4);

      if (r.channel === best.channel) {
        ctx.fillStyle = '#10b981';
        ctx.font = '700 10px "Inter", sans-serif';
        ctx.fillText('★ EN TEMİZ', cx, Math.max(y + 12, by - 18));
      }
    }
    drawChannelXLabels(ctx, x, y, w, h, sorted, T);
  }

  function drawOccupancyChart(ctx, x, y, w, h, sorted, T) {
    const ticks = [0, 25, 50, 75, 100].map((v) => ({ val: v, norm: v / 100 }));
    drawAxesGrid(ctx, x, y, w, h, ticks, (v) => `%${v}`, T);

    const n = sorted.length;
    const slot = w / n;
    const barW = Math.max(8, Math.min(32, slot * 0.56));

    // Doluluk çubukları
    for (let i = 0; i < n; i++) {
      const r = sorted[i];
      const cx = x + (i + 0.5) * slot;
      const bh = Math.max(2, (r.dutyCyclePct / 100) * h);
      const bx = cx - barW / 2;
      const by = y + h - bh;

      const grad = ctx.createLinearGradient(0, by, 0, y + h);
      grad.addColorStop(0, T.accent);
      grad.addColorStop(1, 'rgba(34, 211, 238, 0.22)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(bx, by, barW, bh, [4, 4, 0, 0]);
      ctx.fill();

      ctx.fillStyle = T.text1;
      ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`%${r.dutyCyclePct.toFixed(0)}`, cx, by - 3);

      // Dar bant sinyal sayısı rozeti
      if (r.narrowCount > 0) {
        const pillY = Math.max(y + 14, by - 22);
        ctx.fillStyle = '#10b981';
        ctx.beginPath();
        ctx.arc(cx, pillY, 8.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#041219';
        ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(r.narrowCount), cx, pillY + 0.5);
      }
    }

    // Açıklama
    ctx.fillStyle = T.accent;
    ctx.fillRect(x + 10, y + 10, 10, 10);
    ctx.fillStyle = T.text1;
    ctx.font = '600 11px "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('Doluluk Oranı (%)', x + 25, y + 15);

    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.arc(x + 155, y + 15, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = T.text1;
    ctx.fillText('Dar Bant Sinyal Sayısı', x + 165, y + 15);

    drawChannelXLabels(ctx, x, y, w, h, sorted, T);
  }

  function drawPowerProfileChart(ctx, x, y, w, h, sorted, T) {
    let minDb = Infinity;
    let maxDb = -Infinity;
    for (const r of sorted) {
      if (r.noiseFloorDb < minDb) minDb = r.noiseFloorDb;
      if (r.peakDb > maxDb) maxDb = r.peakDb;
    }
    minDb = Math.floor((minDb - 5) / 10) * 10;
    maxDb = Math.ceil((maxDb + 5) / 10) * 10;
    if (maxDb - minDb < 30) maxDb = minDb + 30;
    const span = maxDb - minDb;

    const step = span <= 50 ? 10 : 20;
    const ticks = [];
    for (let db = minDb; db <= maxDb; db += step) {
      ticks.push({ val: db, norm: (db - minDb) / span });
    }
    drawAxesGrid(ctx, x, y, w, h, ticks, (v) => `${v}`, T);

    const n = sorted.length;
    const slot = w / n;
    const cxOf = (i) => x + (i + 0.5) * slot;
    const cyOf = (db) => y + h - ((Math.max(minDb, Math.min(maxDb, db)) - minDb) / span) * h;

    // Tepe - Gürültü tabanı aralığını gölgelendir
    if (n > 1) {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const px = cxOf(i);
        const py = cyOf(sorted[i].peakDb);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = n - 1; i >= 0; i--) {
        ctx.lineTo(cxOf(i), cyOf(sorted[i].noiseFloorDb));
      }
      ctx.closePath();
      ctx.fillStyle = T.fillRange;
      ctx.fill();
    }

    const drawSeries = (getter, color, dashed, radius) => {
      ctx.save();
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = dashed ? 1.5 : 2.2;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const px = cxOf(i);
        const py = cyOf(getter(sorted[i]));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = color;
      for (let i = 0; i < n; i++) {
        ctx.beginPath();
        ctx.arc(cxOf(i), cyOf(getter(sorted[i])), radius, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    drawSeries((r) => r.noiseFloorDb, T.noise, true, 2.5);
    drawSeries((r) => r.meanDb, T.mean, false, 3.2);
    drawSeries((r) => r.peakDb, T.peak, false, 3.8);

    // Lejant
    const items = [
      ['Tepe Güç (Peak)', T.peak],
      ['Ortalama Güç', T.mean],
      ['Gürültü Tabanı', T.noise],
    ];
    let lx = x + 12;
    ctx.font = '600 11px "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const [label, col] of items) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, y + 10, 12, 4);
      ctx.fillStyle = T.text1;
      ctx.fillText(label, lx + 17, y + 12);
      lx += ctx.measureText(label).width + 36;
    }

    drawChannelXLabels(ctx, x, y, w, h, sorted, T);
  }

  function drawBreakdownChart(ctx, x, y, w, h, sorted, T) {
    const ticks = [0, 25, 50, 75, 100].map((v) => ({ val: v, norm: v / 100 }));
    drawAxesGrid(ctx, x, y, w, h, ticks, (v) => String(v), T);

    const n = sorted.length;
    const slot = w / n;
    const barW = Math.max(8, Math.min(34, slot * 0.6));

    for (let i = 0; i < n; i++) {
      const r = sorted[i];
      const cx = x + (i + 0.5) * slot;
      const bx = cx - barW / 2;

      const cDuty = 0.5 * r.dutyCyclePct;
      const cMean = 0.3 * Math.max(0, Math.min(1, (r.meanDb - -90) / 50)) * 100;
      const cPeak = 0.2 * Math.max(0, Math.min(1, (r.peakDb - -85) / 55)) * 100;

      const hDuty = (cDuty / 100) * h;
      const hMean = (cMean / 100) * h;
      const hPeak = (cPeak / 100) * h;

      let curY = y + h;
      ctx.fillStyle = T.compDuty;
      ctx.fillRect(bx, curY - hDuty, barW, hDuty);
      curY -= hDuty;

      ctx.fillStyle = T.compMean;
      ctx.fillRect(bx, curY - hMean, barW, hMean);
      curY -= hMean;

      ctx.fillStyle = T.compPeak;
      ctx.beginPath();
      ctx.roundRect(bx, curY - hPeak, barW, hPeak, [3, 3, 0, 0]);
      ctx.fill();
    }

    // Lejant
    const items = [
      ['Doluluk (%50)', T.compDuty],
      ['Ort. Enerji (%30)', T.compMean],
      ['Tepe Şiddeti (%20)', T.compPeak],
    ];
    let lx = x + 12;
    ctx.font = '600 11px "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const [label, col] of items) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, y + 10, 10, 10);
      ctx.fillStyle = T.text1;
      ctx.fillText(label, lx + 15, y + 15);
      lx += ctx.measureText(label).width + 34;
    }

    drawChannelXLabels(ctx, x, y, w, h, sorted, T);
  }

  function exportPollutionChartsPng(results, meta, themeName = 'dark') {
    const off = document.createElement('canvas');
    renderPollutionReportCanvas(off, results, meta, themeName);
    return new Promise((resolve) => {
      off.toBlob((blob) => resolve(blob), 'image/png');
    });
  }

  global.PollutionCharts = {
    renderPollutionReportCanvas,
    exportPollutionChartsPng,
  };
})(window);
