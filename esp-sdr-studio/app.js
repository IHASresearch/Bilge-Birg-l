'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = 'esp_sdr_studio_ext_ant_v1';

  const WIFI_CHANNELS_24 = Array.from({ length: 13 }, (_, i) => ({
    ch: i + 1,
    freq: 2412 + i * 5,
    band: '2.4G',
    label: `Ch ${i + 1}`,
  }));

  const WIFI_CHANNELS_5 = [
    36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 149, 153, 157, 161, 165,
  ].map((ch) => ({
    ch,
    freq: 5000 + ch * 5,
    band: '5G',
    label: `Ch ${ch}`,
  }));

  const engine = new EspSdrEngine();
  const renderer = new SdrRenderer({
    spectrumCanvas: $('spectrumCanvas'),
    waterfallCanvas: $('waterfallCanvas'),
    flowCanvas: $('flowCanvas'),
    colorbarCanvas: $('colorbarCanvas'),
    timeCanvas: $('timeCanvas'),
    constellationCanvas: $('constellationCanvas'),
  });

  const state = {
    connected: false,
    paused: false,
    running: false,
    abortSpec: false,
    pendingGpioOps: [],
    frequency: 2442,
    bandwidth: 0,
    // Harici antende yüksek kazanç nedeniyle ADC doyumunu engellemek için varsayılan Manuel 35
    gainMode: 'MANUAL',
    gainIndex: 35,
    mode: 'iq', // 'iq' | 'spec'
    rate: 80000000,
    fft: 2048,
    bits: 8,
    windowType: 'hann',
    suppressDc: true,
    smoothAlpha: 0.35,
    thresholdDb: -45,
    // Harici anten profili
    antType: 'external-direct',
    antGainDbi: 5.0,
    cableLossDb: 0.5,
    antCompEnabled: true,
    swEnPin: '',
    swEnVal: '0',
    swSelPin: '',
    swSelVal: '1',
    // Geniş bant tarama
    sweepEnabled: false,
    sweepStart: 2400,
    sweepEnd: 2484,
    // Wireless kanal tarama & dar bant filtresi
    wifiBand: '24', // '24' | '5' | 'both'
    maxSignalBwMhz: 2.0, // null = tümü
    selectedChIdx: 0,
    autoChScan: false,
    singleChScanPending: false,
    scanDwellFrames: 4,
    narrowHits: [],
    channelHitCounts: new Map(), // label -> count
    lastNarrowLogAt: new Map(),
    // 1 sn Kanal Kirliliği & Excel / I/Q kayıt durumu
    surveyDwellSec: 1.0,
    pollutionSurveyActive: false,
    quickDecisionPending: false,
    pollutionResults: new Map(), // label -> result + iq Float32Array
    chartTheme: 'dark',
    // İzler & günlükler
    smoothed: null,
    maxHold: null,
    lastStartMhz: 2402,
    lastEndMhz: 2482,
    fpsTimes: [],
    peaks: [],
    lastPeakLogAt: new Map(),
  };

  function getActiveChannels() {
    if (state.wifiBand === '24') return WIFI_CHANNELS_24;
    if (state.wifiBand === '5') return WIFI_CHANNELS_5;
    return [...WIFI_CHANNELS_24, ...WIFI_CHANNELS_5];
  }

  function formatBw(bwMhz) {
    return bwMhz < 1 ? `${(bwMhz * 1000).toFixed(0)} kHz` : `${bwMhz.toFixed(2)} MHz`;
  }

  function loadAntennaPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!saved) return;
      if (['external-direct', 'external-gpio'].includes(saved.antType)) state.antType = saved.antType;
      if (Number.isFinite(saved.antGainDbi)) state.antGainDbi = saved.antGainDbi;
      if (Number.isFinite(saved.cableLossDb)) state.cableLossDb = saved.cableLossDb;
      if (typeof saved.antCompEnabled === 'boolean') state.antCompEnabled = saved.antCompEnabled;
      if (saved.swEnPin !== undefined) state.swEnPin = String(saved.swEnPin);
      if (saved.swEnVal !== undefined) state.swEnVal = String(saved.swEnVal);
      if (saved.swSelPin !== undefined) state.swSelPin = String(saved.swSelPin);
      if (saved.swSelVal !== undefined) state.swSelVal = String(saved.swSelVal);
    } catch {}
  }

  function saveAntennaPrefs() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          antType: state.antType,
          antGainDbi: state.antGainDbi,
          cableLossDb: state.cableLossDb,
          antCompEnabled: state.antCompEnabled,
          swEnPin: state.swEnPin,
          swEnVal: state.swEnVal,
          swSelPin: state.swSelPin,
          swSelVal: state.swSelVal,
        }),
      );
    } catch {}
  }

  function netAntennaOffsetDb() {
    const netGain = state.antGainDbi - state.cableLossDb;
    return state.antCompEnabled ? -netGain : 0;
  }

  function currentDbUnit() {
    return state.antCompEnabled ? 'dB (Ant)' : 'dBFS';
  }

  function syncAntennaUI() {
    $('antTypeSelect').value = state.antType;
    $('antGainDbi').value = String(state.antGainDbi);
    $('cableLossDb').value = String(state.cableLossDb);
    $('chkAntComp').checked = state.antCompEnabled;
    $('rfSwitchBox').hidden = state.antType !== 'external-gpio';

    const net = state.antGainDbi - state.cableLossDb;
    const sign = net >= 0 ? '+' : '';
    const modeTag = state.antType === 'external-gpio' ? 'GPIO' : 'SMA/IPEX';
    $('metaAntenna').textContent = `Harici (${modeTag}) · ${sign}${net.toFixed(1)} dB`;
    $('antBadge').textContent = state.antType === 'external-gpio' ? 'HARİCİ · GPIO' : 'HARİCİ';
    renderer.dbUnit = currentDbUnit();
    updateRangeUI();
  }

  function syncChannelListUI() {
    const channels = getActiveChannels();
    if (state.selectedChIdx >= channels.length) state.selectedChIdx = 0;

    const sel = $('singleChSelect');
    sel.innerHTML = '';
    channels.forEach((c, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `${c.label} (${c.freq} MHz)`;
      sel.appendChild(opt);
    });
    sel.value = String(state.selectedChIdx);
    renderChannelStrip();
  }

  function renderChannelStrip() {
    const channels = getActiveChannels();
    const strip = $('channelStrip');
    strip.innerHTML = '';
    channels.forEach((c, idx) => {
      const cnt = state.channelHitCounts.get(c.label) || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ch-pill${idx === state.selectedChIdx ? ' active' : ''}${cnt > 0 ? ' has-hit' : ''}`;
      btn.title = `${c.label} · ${c.freq} MHz (${c.band})`;
      btn.innerHTML = `${c.label}${cnt > 0 ? ` <span class="ch-cnt">${cnt}</span>` : ''}`;
      btn.addEventListener('click', () => {
        if (!state.connected) return;
        selectSingleChannel(idx, true);
      });
      strip.appendChild(btn);
    });
  }

  function selectSingleChannel(idx, triggerScan = false) {
    const channels = getActiveChannels();
    if (!channels.length) return;
    const wrapped = ((idx % channels.length) + channels.length) % channels.length;
    state.selectedChIdx = wrapped;
    const ch = channels[wrapped];

    // Otomatik taramayı durdurup seçilen tek kanala odaklan
    if (state.autoChScan) setAutoChannelScan(false);
    state.sweepEnabled = false;
    $('chkSweep').checked = false;

    $('singleChSelect').value = String(wrapped);
    renderer.activeChannelLabel = ch.label;
    setFrequency(ch.freq);
    $('scanStatusBadge').textContent = `${ch.label} · ${ch.freq} MHz`;
    renderChannelStrip();

    if (triggerScan && state.connected) {
      state.singleChScanPending = true;
      state.abortSpec = true;
      if (state.paused) {
        state.paused = false;
        $('btnPause').textContent = 'Duraklat';
        acquisitionLoop();
      }
    }
  }

  function setAutoChannelScan(enabled) {
    state.autoChScan = enabled;
    state.abortSpec = true;
    $('btnAutoChScan').textContent = enabled ? 'Taramayı Durdur' : 'Kanalları Tara';
    $('btnAutoChScan').classList.toggle('connected', enabled);
    $('scanProgressWrap').hidden = !enabled;
    if (enabled) {
      state.sweepEnabled = false;
      $('chkSweep').checked = false;
      $('scanStatusBadge').textContent = 'TARIYOR…';
      if (state.paused && state.connected) {
        state.paused = false;
        $('btnPause').textContent = 'Duraklat';
        acquisitionLoop();
      }
    } else {
      $('scanStatusBadge').textContent = 'HAZIR';
      renderer.activeChannelLabel = '';
    }
  }

  function updateBwFilterUI() {
    const selVal = $('sigBwFilterSelect').value;
    const isCustom = selVal === 'custom';
    $('sigBwCustom').disabled = !isCustom;
    if (selVal === 'all') {
      state.maxSignalBwMhz = null;
    } else if (isCustom) {
      state.maxSignalBwMhz = Math.max(0.1, Number($('sigBwCustom').value) || 2.0);
    } else {
      state.maxSignalBwMhz = Number(selVal);
      $('sigBwCustom').value = String(state.maxSignalBwMhz);
    }
    renderer.maxSignalBwMhz = state.maxSignalBwMhz;
    if (renderer.lastLive) {
      renderer.drawSpectrum(renderer.lastLive, renderer.lastMaxHold, renderer.startMhz, renderer.endMhz);
    }
    renderNarrowTable();
  }

  function showAlert(msg) {
    if (!msg) {
      $('alertBanner').hidden = true;
      return;
    }
    $('alertText').textContent = msg;
    $('alertBanner').hidden = false;
  }

  function setStatus(kind, text) {
    $('statusPill').dataset.state = kind;
    $('statusText').textContent = text;
  }

  function bandLabel(freqMhz) {
    if (freqMhz >= 2400 && freqMhz <= 2485) {
      const ch = Math.round((freqMhz - 2412) / 5) + 1;
      return ch >= 1 && ch <= 13 ? `Ch ${ch} (2.4G)` : '2.4G ISM';
    }
    if (freqMhz >= 5150 && freqMhz <= 5895) {
      const ch = Math.round((freqMhz - 5000) / 5);
      return `Ch ${ch} (5G)`;
    }
    return 'Özel Bant';
  }

  function resetTraces() {
    state.smoothed = null;
    state.maxHold = null;
  }

  function setControlsEnabled(enabled) {
    const ids = [
      'btnPause',
      'freqInput',
      'btnApplyFreq',
      'chkSweep',
      'sweepStart',
      'sweepEnd',
      'btnGainAgc',
      'btnGainManual',
      'gainSlider',
      'bwSelect',
      'modeSelect',
      'rateSelect',
      'fftSelect',
      'bitsSelect',
      'btnExportIq',
      'swEnPin',
      'swEnVal',
      'swSelPin',
      'swSelVal',
      'btnApplyRfSwitch',
      'wifiBandSelect',
      'btnPrevCh',
      'singleChSelect',
      'btnNextCh',
      'btnScanCurrentCh',
      'scanDwellSelect',
      'btnAutoChScan',
      'surveyDwellSecSelect',
      'btnQuickDecision',
      'btnRunPollutionSurvey',
      'btnTabQuickDecide',
      'btnTabSurveyAll',
    ];
    for (const id of ids) $(id).disabled = !enabled;
    $('btnOpenPollutionCharts').disabled = state.pollutionResults.size === 0;
    $('btnExportExcel').disabled = state.pollutionResults.size === 0;
    $('btnExportIqZip').disabled = state.pollutionResults.size === 0;
    document.querySelectorAll('.step-btn, .btn-preset, .sweep-preset, .gain-preset').forEach((b) => {
      b.disabled = !enabled;
    });
    $('btnBaudToggle').disabled = !enabled || engine.transport !== 'UART';
  }

  function renderGpioControls(pins) {
    const list = $('gpioList');
    const enSel = $('swEnPin');
    const selSel = $('swSelPin');

    enSel.innerHTML = '<option value="">Yok</option>';
    selSel.innerHTML = '<option value="">Seçiniz</option>';

    if (!pins || !pins.length) {
      list.innerHTML = '<span class="muted-note">Bu cihazda kontrol edilebilir ek GPIO pini raporlanmadı.</span>';
      return;
    }

    for (const p of pins) {
      const o1 = document.createElement('option');
      o1.value = String(p.pin);
      o1.textContent = `GPIO ${p.pin}`;
      enSel.appendChild(o1);

      const o2 = document.createElement('option');
      o2.value = String(p.pin);
      o2.textContent = `GPIO ${p.pin}`;
      selSel.appendChild(o2);
    }

    if (state.swEnPin && pins.some((p) => String(p.pin) === state.swEnPin)) enSel.value = state.swEnPin;
    if (state.swSelPin && pins.some((p) => String(p.pin) === state.swSelPin)) selSel.value = state.swSelPin;
    $('swEnVal').value = state.swEnVal;
    $('swSelVal').value = state.swSelVal;

    list.innerHTML = '';
    for (const p of pins) {
      const row = document.createElement('div');
      row.className = 'gpio-row';
      row.innerHTML = `<span>GPIO ${p.pin}</span>`;
      const grp = document.createElement('div');
      grp.className = 'gpio-btns';
      for (const st of ['Z', '0', '1']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `gpio-btn${p.state === st ? ' active' : ''}`;
        b.textContent = st;
        b.addEventListener('click', () => queueGpioChange(p.pin, st));
        grp.appendChild(b);
      }
      row.appendChild(grp);
      list.appendChild(row);
    }
  }

  function queueGpioChange(pin, level) {
    if (!state.connected || !engine.hasGpio) return;
    state.pendingGpioOps.push({ pin: Number(pin), state: level });
    state.abortSpec = true;
    if (state.paused && !state.running) {
      flushPendingGpio().catch((e) => showAlert(`GPIO hatası: ${e.message}`));
    }
  }

  async function flushPendingGpio() {
    while (state.pendingGpioOps.length && state.connected) {
      const op = state.pendingGpioOps.shift();
      await engine.setGpio(op.pin, op.state);
    }
    renderGpioControls(engine.gpioPins);
    updateDeviceInfoTab(engine.getInfo());
  }

  async function applyExternalRfSwitch() {
    if (!state.connected || !engine.hasGpio) return;
    const ops = [];
    if (state.swEnPin !== '') ops.push({ pin: Number(state.swEnPin), state: state.swEnVal });
    if (state.swSelPin !== '') ops.push({ pin: Number(state.swSelPin), state: state.swSelVal });
    if (!ops.length) {
      showAlert('RF Switch uygulamak için en az bir GPIO pini seçin.');
      return;
    }
    showAlert('');
    for (const op of ops) state.pendingGpioOps.push(op);
    state.abortSpec = true;
    if (state.paused && !state.running) {
      await flushPendingGpio();
    }
  }

  function updateDeviceInfoTab(info) {
    const [gMin, gMax, gStep] = info.gainRange;
    const activePins = (info.gpioPins || [])
      .filter((p) => p.state !== 'Z')
      .map((p) => `GPIO${p.pin}=${p.state}`)
      .join(', ');
    const net = state.antGainDbi - state.cableLossDb;

    $('deviceInfoGrid').innerHTML = [
      ['Çip / Kimlik', info.identity],
      ['Bağlantı', `${info.transport} (${info.baudRate.toLocaleString('tr-TR')} baud)`],
      [
        'Harici Anten Profili',
        `${state.antType === 'external-gpio' ? 'GPIO RF Switch' : 'Doğrudan SMA/IPEX'} · ${state.antGainDbi} dBi − ${
          state.cableLossDb
        } dB (${net >= 0 ? '+' : ''}${net.toFixed(1)} dB net)`,
      ],
      ['Aktif RF Switch / GPIO', activePins || (info.hasGpio ? 'Tümü Z (yüksek empedans)' : 'Destek yok')],
      ['Frekans Aralığı', `${info.tuneRange[0]} – ${info.tuneRange[1]} MHz`],
      ['Kazanç İndeksi', `${gMin} – ${gMax} (adım ${gStep})`],
      ['On-Chip Spektrum', info.canSpec ? `Destekli (${info.specProfiles.length} profil)` : 'Yalnızca Burst I/Q'],
      ['Firmware Sürümü', info.version ? `${info.version.revision.slice(0, 8)} (${info.version.build_date})` : 'Bilinmiyor'],
    ]
      .map(([k, v]) => `<div class="info-item"><span>${k}</span><strong>${v}</strong></div>`)
      .join('');
  }

  function populateDeviceCapabilities(info) {
    const rateSel = $('rateSelect');
    rateSel.innerHTML = '';
    for (const r of info.rates) {
      const opt = document.createElement('option');
      opt.value = String(r);
      opt.textContent = `${(r / 1e6).toFixed(r % 1e6 === 0 ? 0 : 1)} MS/s`;
      rateSel.appendChild(opt);
    }
    state.rate = info.rates.includes(state.rate) ? state.rate : info.rates[0];
    rateSel.value = String(state.rate);

    const bwSel = $('bwSelect');
    bwSel.innerHTML = '<option value="0">Otomatik (En Geniş)</option>';
    if (info.bandwidthRange) {
      const [bMin, bMax, bStep] = info.bandwidthRange;
      for (let b = bMin; b <= bMax; b += bStep) {
        const opt = document.createElement('option');
        opt.value = String(b);
        opt.textContent = `${b} MHz`;
        bwSel.appendChild(opt);
      }
    }
    state.bandwidth = 0;
    bwSel.value = '0';

    const [gMin, gMax, gStep] = info.gainRange;
    $('gainSlider').min = String(gMin);
    $('gainSlider').max = String(gMax);
    $('gainSlider').step = String(gStep);
    state.gainIndex = Math.max(gMin, Math.min(gMax, state.gainIndex));
    $('gainSlider').value = String(state.gainIndex);
    $('gainVal').textContent = String(state.gainIndex);
    $('gainReadout').textContent = state.gainMode === 'MANUAL' ? `MAN ${state.gainIndex}` : 'AGC';

    $('freqInput').min = String(info.tuneRange[0]);
    $('freqInput').max = String(info.tuneRange[1]);

    const specOpt = $('modeSelect').querySelector('option[value="spec"]');
    specOpt.disabled = !info.canSpec;
    if (!info.canSpec && state.mode === 'spec') {
      state.mode = 'iq';
      $('modeSelect').value = 'iq';
    }

    $('metaDevice').textContent = `${info.deviceName} · ${info.transport}${
      info.transport === 'UART' ? ` ${(info.baudRate / 1e6).toFixed(0)}M` : ''
    }`;
    $('btnBaudToggle').textContent = info.baudRate > 1000000 ? '1 MBaud' : '2 MBaud';

    renderGpioControls(info.gpioPins);
    updateDeviceInfoTab(info);
  }

  function recordNarrowHit(dp, channelObj) {
    const now = performance.now();
    const chLabel = channelObj ? channelObj.label : bandLabel(dp.freqMhz);
    const chFreq = channelObj ? channelObj.freq : Math.round(dp.freqMhz);
    const key = `${chLabel}:${Math.round(dp.freqMhz * 2)}`; // 0.5 MHz dilim bazlı
    const prev = state.lastNarrowLogAt.get(key) || 0;
    if (now - prev < 1500) return;
    state.lastNarrowLogAt.set(key, now);

    const timeStr = new Date().toLocaleTimeString('tr-TR', { hour12: false });
    state.narrowHits.unshift({
      time: timeStr,
      channel: chLabel,
      chFreq,
      freqMhz: dp.freqMhz,
      db: dp.db,
      bwMhz: dp.bwMhz,
      snrDb: dp.snrDb ?? 0,
      unit: currentDbUnit(),
    });
    if (state.narrowHits.length > 200) state.narrowHits.pop();

    if (channelObj) {
      state.channelHitCounts.set(channelObj.label, (state.channelHitCounts.get(channelObj.label) || 0) + 1);
      renderChannelStrip();
    }
    $('narrowCount').textContent = String(state.narrowHits.length);
    renderNarrowTable();
  }

  function renderNarrowTable() {
    const tbody = $('narrowTableBody');
    const bwDesc = state.maxSignalBwMhz === null ? 'tüm bant genişlikleri' : `≤ ${state.maxSignalBwMhz} MHz`;
    if (!state.narrowHits.length) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="7">Seçili filtre (${bwDesc}) için henüz sinyal tespit edilmedi.</td></tr>`;
      return;
    }
    tbody.innerHTML = state.narrowHits
      .slice(0, 60)
      .map(
        (h) => `<tr>
          <td>${h.time}</td>
          <td>${h.channel} (${h.chFreq})</td>
          <td><strong>${h.freqMhz.toFixed(2)}</strong></td>
          <td>${h.db.toFixed(1)} ${h.unit}</td>
          <td><span class="bw-pill">${formatBw(h.bwMhz)}</span></td>
          <td>+${h.snrDb.toFixed(1)} dB</td>
          <td><button class="btn-goto" data-freq="${Math.round(h.freqMhz)}">Git</button></td>
        </tr>`,
      )
      .join('');

    tbody.querySelectorAll('.btn-goto').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.connected) return;
        if (state.autoChScan) setAutoChannelScan(false);
        state.sweepEnabled = false;
        $('chkSweep').checked = false;
        setFrequency(Number(btn.dataset.freq));
      });
    });
  }

  function applyFrame(rawSpectrum, startMhz, endMhz, iq, clipped, channelObj = null) {
    const n = rawSpectrum.length;
    const offset = netAntennaOffsetDb();
    const spectrum = offset === 0 ? rawSpectrum : Float32Array.from(rawSpectrum, (v) => v + offset);

    if (!state.smoothed || state.smoothed.length !== n) {
      state.smoothed = Float32Array.from(spectrum);
      state.maxHold = Float32Array.from(spectrum);
    } else {
      const a = 1 - state.smoothAlpha;
      for (let i = 0; i < n; i++) {
        state.smoothed[i] = state.smoothed[i] * (1 - a) + spectrum[i] * a;
        if (spectrum[i] > state.maxHold[i]) state.maxHold[i] = spectrum[i];
      }
    }

    state.lastStartMhz = startMhz;
    state.lastEndMhz = endMhz;

    let peakIdx = 0;
    let peakVal = -Infinity;
    for (let i = 0; i < n; i++) {
      if (state.smoothed[i] > peakVal) {
        peakVal = state.smoothed[i];
        peakIdx = i;
      }
    }
    const span = endMhz - startMhz;
    const peakFreq = startMhz + (peakIdx / (n - 1)) * span;

    const now = performance.now();
    state.fpsTimes.push(now);
    while (state.fpsTimes.length && now - state.fpsTimes[0] > 1500) state.fpsTimes.shift();
    const fps = state.fpsTimes.length > 1 ? ((state.fpsTimes.length - 1) * 1000) / (now - state.fpsTimes[0]) : 0;

    $('metaPeakFreq').textContent = `${peakFreq.toFixed(2)} MHz`;
    $('metaPeakDb').textContent = `${peakVal.toFixed(1)} ${currentDbUnit()}`;
    $('metaFps').textContent = `${fps.toFixed(1)} fps`;
    $('metaHealth').textContent = `${(clipped * 100).toFixed(1)}% · CRC:${engine.crcErrors}`;

    const isClipping = clipped >= 0.01;
    $('clipWarn').hidden = !isClipping;
    $('metaHealth').style.color = isClipping ? '#ef4444' : '';

    const centerMhz = (startMhz + endMhz) / 2;
    const rbwKhz = ((span * 1000) / n).toFixed(1);
    const bwTag = state.maxSignalBwMhz === null ? 'BW: Tümü' : `BW ≤ ${state.maxSignalBwMhz} MHz`;
    const chTag = channelObj ? ` · ${channelObj.label}` : '';
    $('spectrumMeta').textContent = `Merkez: ${centerMhz.toFixed(1)} MHz · Span: ${span.toFixed(
      1,
    )} MHz · RBW: ${rbwKhz} kHz · ${bwTag}${chTag}`;

    renderer.drawSpectrum(state.smoothed, state.maxHold, startMhz, endMhz);
    renderer.pushWaterfallRow(state.smoothed);
    renderer.drawIQ(iq);

    const detected = renderer.detectedPeaks || [];
    for (const dp of detected) {
      if (!dp.aboveThreshold) continue;
      // Dar bant / seçili BW filtresine uyan sinyali Wireless Dar Bant tablosuna bas
      if (dp.matchesBw) {
        recordNarrowHit(dp, channelObj);
      }
      // Tüm eşik üstü tepeleri genel günlüğe kaydet
      const bucket = Math.round(dp.freqMhz / 2);
      const prev = state.lastPeakLogAt.get(bucket) || 0;
      if (now - prev > 2000) {
        state.lastPeakLogAt.set(bucket, now);
        logPeak(dp.freqMhz, dp.db, dp.bwMhz);
      }
    }
  }

  function logPeak(freqMhz, db, bwMhz = null) {
    const timeStr = new Date().toLocaleTimeString('tr-TR', { hour12: false });
    state.peaks.unshift({
      time: timeStr,
      freq: freqMhz,
      db,
      delta: db - state.thresholdDb,
      band: `${bandLabel(freqMhz)}${bwMhz ? ` · ${formatBw(bwMhz)}` : ''}`,
    });
    if (state.peaks.length > 100) state.peaks.pop();
    $('peakCount').textContent = String(state.peaks.length);
    renderPeakTable();
  }

  function renderPeakTable() {
    const tbody = $('peakTableBody');
    if (!state.peaks.length) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="5">Henüz eşik üstü sinyal kaydedilmedi.</td></tr>';
      return;
    }
    tbody.innerHTML = state.peaks
      .slice(0, 40)
      .map(
        (p) =>
          `<tr>
            <td>${p.time}</td>
            <td>${p.freq.toFixed(2)}</td>
            <td>${p.db.toFixed(1)}</td>
            <td>+${p.delta.toFixed(1)} dB</td>
            <td>${p.band}</td>
          </tr>`,
      )
      .join('');
  }

  function classifyPollution(index) {
    if (index <= 25) return { label: 'TEMİZ (Önerilir)', short: 'TEMİZ', cls: 'dec-clean', color: '#10b981' };
    if (index <= 50) return { label: 'ORTA (Kullanılabilir)', short: 'ORTA', cls: 'dec-moderate', color: '#eab308' };
    if (index <= 75) return { label: 'KİRLİ (Girişimli)', short: 'KİRLİ', cls: 'dec-dirty', color: '#f97316' };
    return { label: 'ÇOK KİRLİ (Kaçının)', short: 'ÇOK KİRLİ', cls: 'dec-severe', color: '#ef4444' };
  }

  function switchBottomTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
    $('btnClearPeaks').hidden = tabName !== 'peaks';
    $('btnClearNarrow').hidden = tabName !== 'wireless';
    $('btnExportNarrowCsv').hidden = tabName !== 'wireless';
    const isPol = tabName === 'pollution';
    $('btnTabQuickDecide').hidden = !isPol;
    $('btnTabSurveyAll').hidden = !isPol;
    $('btnOpenPollutionCharts').hidden = !isPol;
    $('btnExportExcel').hidden = !isPol;
    $('btnExportIqZip').hidden = !isPol;
  }

  function getPollutionMeta() {
    const net = state.antGainDbi - state.cableLossDb;
    return {
      device: `${engine.deviceName || 'ESP32-C5'} (${engine.transport || 'USB'})`,
      antennaText: `Harici ${state.antGainDbi} dBi (${net >= 0 ? '+' : ''}${net.toFixed(1)} dB net)`,
      dwellSec: state.surveyDwellSec,
      bwLabel: state.maxSignalBwMhz === null ? 'Tümü' : `≤ ${state.maxSignalBwMhz} MHz`,
    };
  }

  function openPollutionChartsModal() {
    const results = Array.from(state.pollutionResults.values());
    if (!results.length) {
      showAlert('Kirlilik grafiği oluşturmak için önce en az bir kanal ölçümü yapın.');
      return;
    }
    $('chartModal').hidden = false;
    PollutionCharts.renderPollutionReportCanvas(
      $('pollutionReportCanvas'),
      results,
      getPollutionMeta(),
      state.chartTheme,
    );
  }

  async function downloadPollutionChartsPng(themeName = state.chartTheme) {
    const results = Array.from(state.pollutionResults.values());
    if (!results.length) return;
    const blob = await PollutionCharts.exportPollutionChartsPng(results, getPollutionMeta(), themeName);
    if (!blob) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    ExportUtils.downloadBlob(blob, `esp-sdr-kirlilik-grafikleri-${themeName}-${stamp}.png`);
  }

  function renderPollutionPanel() {
    const results = Array.from(state.pollutionResults.values()).sort((a, b) => a.freq - b.freq);
    $('pollutionCount').textContent = String(results.length);
    $('btnOpenPollutionCharts').disabled = results.length === 0;
    $('btnExportExcel').disabled = results.length === 0;
    $('btnExportIqZip').disabled = results.length === 0;

    // Karar özeti
    if (!results.length) {
      $('decisionMainText').textContent =
        '1 sn dinleme başlatın — her kanal için Kirlilik İndeksi hesaplanıp en temiz kanal önerilir.';
    } else {
      const sortedByClean = [...results].sort((a, b) => a.pollutionIndex - b.pollutionIndex);
      const best = sortedByClean[0];
      const worst = sortedByClean[sortedByClean.length - 1];
      const avgIdx = Math.round(results.reduce((s, r) => s + r.pollutionIndex, 0) / results.length);
      if (results.length === 1) {
        const r = results[0];
        $('decisionMainText').innerHTML =
          `<strong>${r.channel} (${r.freq} MHz)</strong> → İndeks: <span style="color:${r.decision.color}">${r.pollutionIndex}/100</span> · ` +
          `<span class="dec-pill ${r.decision.cls}">${r.decision.label}</span> (Doluluk %${r.dutyCyclePct.toFixed(0)})`;
      } else {
        $('decisionMainText').innerHTML =
          `Önerilen: <strong style="color:${best.decision.color}">${best.channel} (${best.freq} MHz · ${best.pollutionIndex}/100 ${best.decision.short})</strong> · ` +
          `En Kirli: <span style="color:${worst.decision.color}">${worst.channel} (${worst.pollutionIndex}/100)</span> · Ort: ${avgIdx}/100`;
      }
    }

    // Çubuk grafik
    const barsEl = $('pollutionBars');
    barsEl.innerHTML = '';
    for (const r of results) {
      const col = document.createElement('div');
      col.className = 'pbar-col';
      col.title = `${r.channel} (${r.freq} MHz)\nKirlilik İndeksi: ${r.pollutionIndex}/100 (${r.decision.label})\nDoluluk: %${r.dutyCyclePct.toFixed(1)} | Tepe: ${r.peakDb.toFixed(1)} ${r.unit}`;
      col.innerHTML =
        `<span class="pbar-val">${r.pollutionIndex}</span>` +
        `<div class="pbar-track"><div class="pbar-fill" style="height:${Math.max(6, r.pollutionIndex)}%;background:${r.decision.color}"></div></div>` +
        `<span class="pbar-lbl">${r.channel.replace('Ch ', 'C')}</span>`;
      col.addEventListener('click', () => {
        if (!state.connected) return;
        const idx = getActiveChannels().findIndex((c) => c.label === r.channel);
        if (idx >= 0) selectSingleChannel(idx, false);
        else setFrequency(r.freq);
      });
      barsEl.appendChild(col);
    }

    // Tablo
    const tbody = $('pollutionTableBody');
    if (!results.length) {
      tbody.innerHTML =
        '<tr class="empty-row"><td colspan="10">Henüz ölçüm yapılmadı. "Tümünü 1 sn Tara" veya "Aktif Kanal 1 sn" düğmesine basın.</td></tr>';
      return;
    }

    tbody.innerHTML = results
      .map(
        (r) => `<tr>
          <td><strong>${r.channel}</strong></td>
          <td>${r.freq} MHz</td>
          <td>${(r.durationMs / 1000).toFixed(2)}s / ${r.frames}</td>
          <td>
            <span class="idx-bar-inline">
              <strong>${r.pollutionIndex}</strong>
              <span class="idx-mini-track"><span class="idx-mini-fill" style="width:${r.pollutionIndex}%;background:${r.decision.color}"></span></span>
            </span>
          </td>
          <td><span class="dec-pill ${r.decision.cls}">${r.decision.short}</span></td>
          <td>%${r.dutyCyclePct.toFixed(1)}</td>
          <td>${r.meanDb.toFixed(1)}</td>
          <td>${r.peakDb.toFixed(1)} (${r.peakFreqMhz.toFixed(1)})</td>
          <td>${r.narrowCount}</td>
          <td><button class="btn-goto btn-dl-iq" data-ch="${r.channel}">I/Q</button></td>
        </tr>`,
      )
      .join('');

    tbody.querySelectorAll('.btn-dl-iq').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = state.pollutionResults.get(btn.dataset.ch);
        if (!r || !r.iq || !r.iq.length) return;
        ExportUtils.downloadBlob(new Blob([r.iq.buffer], { type: 'application/octet-stream' }), r.iqFilename);
      });
    });
  }

  function exportPollutionExcel() {
    const results = Array.from(state.pollutionResults.values()).sort((a, b) => a.freq - b.freq);
    if (!results.length) {
      showAlert('Excel oluşturmak için önce en az bir kanal kirlilik ölçümü yapın.');
      return;
    }
    const sortedByClean = [...results].sort((a, b) => a.pollutionIndex - b.pollutionIndex);
    const best = sortedByClean[0];
    const worst = sortedByClean[sortedByClean.length - 1];

    const sheet1Rows = [
      [
        'Kanal',
        'Merkez Frekans (MHz)',
        'Dinleme Suresi (ms)',
        'Kare Sayisi',
        'Kirlilik Indeksi (0-100)',
        'Karar',
        'Doluluk Orani (%)',
        'Ortalama Guc (dB)',
        'Tepe Guc (dB)',
        'Tepe Frekansi (MHz)',
        'Gurultu Tabani (dB)',
        'Dar Bant Sinyal Sayisi',
        'Birim',
        'IQ Dosya Adi',
      ],
      ...results.map((r) => [
        r.channel,
        r.freq,
        Math.round(r.durationMs),
        r.frames,
        r.pollutionIndex,
        r.decision.label,
        Number(r.dutyCyclePct.toFixed(2)),
        Number(r.meanDb.toFixed(2)),
        Number(r.peakDb.toFixed(2)),
        Number(r.peakFreqMhz.toFixed(3)),
        Number(r.noiseFloorDb.toFixed(2)),
        r.narrowCount,
        r.unit,
        r.iqFilename,
      ]),
      [],
      ['OZET KARAR', 'En Temiz Kanal', best.channel, best.freq, best.pollutionIndex, best.decision.label],
      ['OZET KARAR', 'En Kirli Kanal', worst.channel, worst.freq, worst.pollutionIndex, worst.decision.label],
    ];

    const sheet2Rows = [
      ['Saat', 'Kanal', 'Kanal MHz', 'Tepe Frekans (MHz)', 'Sinyal Gucu', 'Birim', 'Bant Genisligi (MHz)', 'SNR (dB)'],
      ...state.narrowHits.map((h) => [
        h.time,
        h.channel,
        h.chFreq,
        Number(h.freqMhz.toFixed(4)),
        Number(h.db.toFixed(2)),
        h.unit,
        Number(h.bwMhz.toFixed(4)),
        Number(h.snrDb.toFixed(2)),
      ]),
    ];

    const sheet3Rows = [
      [
        'Kanal',
        'Frekans (MHz)',
        'Ornekleme Hizi (MS/s)',
        'Kaydedilen IQ Ornek Sayisi',
        'I RMS',
        'Q RMS',
        'Maks Genlik',
        'Clipping (%)',
        'IQ Dosya Adi',
        'Ilk 4 (I,Q) Ornek Onizleme',
      ],
      ...results.map((r) => [
        r.channel,
        r.freq,
        Number((r.sampleRate / 1e6).toFixed(2)),
        r.iqSamples,
        Number(r.iqStats.iRms.toFixed(5)),
        Number(r.iqStats.qRms.toFixed(5)),
        Number(r.iqStats.maxAmp.toFixed(5)),
        Number((r.maxClip * 100).toFixed(2)),
        r.iqFilename,
        r.iqStats.preview,
      ]),
    ];

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const xlsxBlob = ExportUtils.buildXlsx([
      { name: 'Kanal_Kirlilik_Raporu', rows: sheet1Rows },
      { name: 'Dar_Bant_Sinyaller', rows: sheet2Rows },
      { name: 'IQ_Veri_Ozeti', rows: sheet3Rows },
    ]);
    ExportUtils.downloadBlob(xlsxBlob, `esp-sdr-kirlilik-raporu-${stamp}.xlsx`);
  }

  async function exportPollutionIqZip() {
    const results = Array.from(state.pollutionResults.values()).sort((a, b) => a.freq - b.freq);
    if (!results.length) {
      showAlert('I/Q arşivi oluşturmak için önce en az bir kanal kirlilik ölçümü yapın.');
      return;
    }
    const files = [];
    const meta = {
      generatedAt: new Date().toISOString(),
      device: engine.deviceName,
      antenna: {
        type: state.antType,
        gainDbi: state.antGainDbi,
        cableLossDb: state.cableLossDb,
        compEnabled: state.antCompEnabled,
      },
      dwellSeconds: state.surveyDwellSec,
      channels: [],
    };
    for (const r of results) {
      if (r.iq && r.iq.length) {
        files.push({ name: `iq/${r.iqFilename}`, data: r.iq });
      }
      meta.channels.push({
        channel: r.channel,
        freqMhz: r.freq,
        sampleRateHz: r.sampleRate,
        iqSamples: r.iqSamples,
        iqFile: `iq/${r.iqFilename}`,
        durationMs: Math.round(r.durationMs),
        frames: r.frames,
        pollutionIndex: r.pollutionIndex,
        decision: r.decision.label,
        dutyCyclePct: Number(r.dutyCyclePct.toFixed(2)),
        meanDb: Number(r.meanDb.toFixed(2)),
        peakDb: Number(r.peakDb.toFixed(2)),
        peakFreqMhz: Number(r.peakFreqMhz.toFixed(3)),
        noiseFloorDb: Number(r.noiseFloorDb.toFixed(2)),
        narrowCount: r.narrowCount,
      });
    }
    // Kirlilik grafiklerini (Koyu + Açık Rapor Teması) ZIP arşivine ekle
    const chartMeta = getPollutionMeta();
    const darkPng = await PollutionCharts.exportPollutionChartsPng(results, chartMeta, 'dark');
    const lightPng = await PollutionCharts.exportPollutionChartsPng(results, chartMeta, 'light');
    if (darkPng) files.push({ name: 'grafikler/kirlilik_grafikleri_koyu.png', data: new Uint8Array(await darkPng.arrayBuffer()) });
    if (lightPng) files.push({ name: 'grafikler/kirlilik_grafikleri_rapor.png', data: new Uint8Array(await lightPng.arrayBuffer()) });

    files.push({ name: 'kirlilik_ozet.json', data: JSON.stringify(meta, null, 2) });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    ExportUtils.downloadBlob(ExportUtils.buildZip(files), `esp-sdr-iq-ve-grafikler-${stamp}.zip`);
  }

  // Bir kanalı tam dwellMs (örn. 1000 ms = 1 sn) boyunca dinler, Kirlilik İndeksi + Karar üretir ve ham I/Q'yu saklar
  async function measureChannelPollution(ch, dwellMs) {
    const scanRate = engine.rates.includes(40000000) ? Math.min(state.rate, 40000000) : state.rate;
    const scanFft = Math.max(2048, state.fft);
    const halfSpan = scanRate / 2e6;
    const startMhz = ch.freq - halfSpan;
    const endMhz = ch.freq + halfSpan;
    const offset = netAntennaOffsetDb();

    state.frequency = ch.freq;
    $('freqInput').value = String(ch.freq);
    renderer.activeChannelLabel = ch.label;
    resetTraces();

    // 20 MHz'lik kanal penceresine karşılık gelen FFT indeks aralığı [ch.freq - 10, ch.freq + 10]
    const chLow = ch.freq - 10;
    const chHigh = ch.freq + 10;
    const idxLo = Math.max(0, Math.floor(((chLow - startMhz) / (endMhz - startMhz)) * (scanFft - 1)));
    const idxHi = Math.min(scanFft - 1, Math.ceil(((chHigh - startMhz) / (endMhz - startMhz)) * (scanFft - 1)));
    const chBinCount = Math.max(1, idxHi - idxLo + 1);

    let sumSpec = null;
    let maxSpec = null;
    let frames = 0;
    let totalActiveBins = 0;
    let totalCheckedBins = 0;
    let maxClip = 0;
    let lastIq = null;

    // Kanal başına en fazla 131.072 karmaşık I/Q örneği (~1 MB Float32) sakla
    const MAX_IQ_FLOATS = 131072 * 2;
    const iqChunks = [];
    let collectedFloats = 0;

    const tStart = performance.now();
    while ((performance.now() - tStart < dwellMs || frames < 2) && state.connected && !state.paused) {
      if (state.pendingGpioOps.length) await flushPendingGpio();
      const frame = await engine.captureBurst({
        frequency: ch.freq,
        bandwidth: state.bandwidth,
        gainMode: state.gainMode,
        gainIndex: state.gainIndex,
        rate: scanRate,
        fft: scanFft,
        bits: state.bits,
        windowType: state.windowType,
        suppressDc: state.suppressDc,
      });

      const sp = offset === 0 ? frame.spectrum : Float32Array.from(frame.spectrum, (v) => v + offset);
      if (!sumSpec) {
        sumSpec = new Float64Array(sp.length);
        maxSpec = Float32Array.from(sp);
      }
      // Gürültü tabanı tahmini (bu kare için)
      const sample = [];
      for (let i = idxLo; i <= idxHi; i += Math.max(1, Math.floor(chBinCount / 64))) sample.push(sp[i]);
      sample.sort((a, b) => a - b);
      const frameNoise = sample[Math.floor(sample.length * 0.25)] ?? -95;
      const activeCut = Math.max(state.thresholdDb, frameNoise + 6);

      for (let i = 0; i < sp.length; i++) {
        sumSpec[i] += sp[i];
        if (sp[i] > maxSpec[i]) maxSpec[i] = sp[i];
        if (i >= idxLo && i <= idxHi) {
          totalCheckedBins++;
          if (sp[i] >= activeCut) totalActiveBins++;
        }
      }

      if (frame.clipped > maxClip) maxClip = frame.clipped;
      lastIq = frame.iq;
      if (frame.iq && collectedFloats < MAX_IQ_FLOATS) {
        const take = Math.min(frame.iq.length, MAX_IQ_FLOATS - collectedFloats);
        iqChunks.push(take === frame.iq.length ? frame.iq : frame.iq.slice(0, take));
        collectedFloats += take;
      }
      frames++;
    }

    const durationMs = performance.now() - tStart;
    if (!frames || !sumSpec) return null;

    const meanSpec = new Float32Array(sumSpec.length);
    for (let i = 0; i < sumSpec.length; i++) meanSpec[i] = sumSpec[i] / frames;

    // Kanal içi özet istatistikler
    let meanSum = 0;
    let peakDb = -Infinity;
    let peakIdx = idxLo;
    const chVals = [];
    for (let i = idxLo; i <= idxHi; i++) {
      meanSum += meanSpec[i];
      chVals.push(meanSpec[i]);
      if (maxSpec[i] > peakDb) {
        peakDb = maxSpec[i];
        peakIdx = i;
      }
    }
    chVals.sort((a, b) => a - b);
    const meanDb = meanSum / chBinCount;
    const noiseFloorDb = chVals[Math.floor(chVals.length * 0.25)] ?? -95;
    const peakFreqMhz = startMhz + (peakIdx / (scanFft - 1)) * (endMhz - startMhz);

    // Kirlilik İndeksi (0–100): %50 Zaman-Frekans Doluluk + %30 Ort. Enerji + %20 Tepe Şiddeti
    const dutyCyclePct = totalCheckedBins ? (totalActiveBins / totalCheckedBins) * 100 : 0;
    const meanEnergyScore = Math.max(0, Math.min(1, (meanDb - -90) / 50)) * 100;
    const peakScore = Math.max(0, Math.min(1, (peakDb - -85) / 55)) * 100;
    const pollutionIndex = Math.max(
      0,
      Math.min(100, Math.round(0.5 * dutyCyclePct + 0.3 * meanEnergyScore + 0.2 * peakScore)),
    );
    const decision = classifyPollution(pollutionIndex);

    // Birleştirilmiş ham I/Q tamponu + özet istatistikleri
    const iqMerged = new Float32Array(collectedFloats);
    let pos = 0;
    for (const chunk of iqChunks) {
      iqMerged.set(chunk, pos);
      pos += chunk.length;
    }
    let iSq = 0;
    let qSq = 0;
    let maxAmp = 0;
    const iqSamples = iqMerged.length >> 1;
    for (let j = 0; j < iqMerged.length; j += 2) {
      const iv = iqMerged[j];
      const qv = iqMerged[j + 1];
      iSq += iv * iv;
      qSq += qv * qv;
      const a = Math.hypot(iv, qv);
      if (a > maxAmp) maxAmp = a;
    }
    const previewPairs = [];
    for (let j = 0; j < Math.min(8, iqMerged.length); j += 2) {
      previewPairs.push(`(${iqMerged[j].toFixed(3)},${iqMerged[j + 1].toFixed(3)})`);
    }

    // Ekranda göster (raw offset geri çıkarılır çünkü applyFrame offset ekler)
    const rawForDisplay = offset === 0 ? maxSpec : Float32Array.from(maxSpec, (v) => v - offset);
    applyFrame(rawForDisplay, startMhz, endMhz, lastIq, maxClip, ch);
    const narrowCount = (renderer.detectedPeaks || []).filter((p) => p.aboveThreshold && p.matchesBw).length;

    const chSlug = ch.label.replace(/\s+/g, '');
    const iqFilename = `${chSlug}_${ch.freq}MHz_${Math.round(scanRate / 1e6)}MSps.cf32`;

    const result = {
      channel: ch.label,
      freq: ch.freq,
      durationMs,
      frames,
      sampleRate: scanRate,
      pollutionIndex,
      decision,
      dutyCyclePct,
      meanDb,
      peakDb,
      peakFreqMhz,
      noiseFloorDb,
      narrowCount,
      maxClip,
      unit: currentDbUnit(),
      iq: iqMerged,
      iqSamples,
      iqFilename,
      iqStats: {
        iRms: iqSamples ? Math.sqrt(iSq / iqSamples) : 0,
        qRms: iqSamples ? Math.sqrt(qSq / iqSamples) : 0,
        maxAmp,
        preview: previewPairs.join(' '),
      },
    };
    state.pollutionResults.set(ch.label, result);
    renderPollutionPanel();
    return result;
  }

  async function runFullPollutionSurvey() {
    const channels = getActiveChannels();
    const dwellMs = Math.round(state.surveyDwellSec * 1000);
    state.pollutionResults.clear();
    renderPollutionPanel();
    switchBottomTab('pollution');
    $('scanProgressWrap').hidden = false;

    for (let idx = 0; idx < channels.length; idx++) {
      if (!state.connected || state.paused || !state.pollutionSurveyActive) break;
      const ch = channels[idx];
      state.selectedChIdx = idx;
      $('singleChSelect').value = String(idx);
      const pct = Math.round(((idx + 1) / channels.length) * 100);
      $('scanProgressLabel').textContent = `1 sn Kirlilik: ${ch.label} (${ch.freq} MHz) · ${idx + 1}/${channels.length}`;
      $('scanProgressPct').textContent = `${pct}%`;
      $('scanBarFill').style.width = `${pct}%`;
      $('scanStatusBadge').textContent = `ÖLÇÜLÜYOR: ${ch.label}`;
      renderChannelStrip();

      await measureChannelPollution(ch, dwellMs);
    }

    const completedAll = state.pollutionSurveyActive && state.connected && state.pollutionResults.size > 0;
    setPollutionSurveyState(false);

    if (completedAll && $('chkAutoExportSurvey').checked) {
      exportPollutionExcel();
      setTimeout(() => exportPollutionIqZip(), 450);
      setTimeout(() => downloadPollutionChartsPng(state.chartTheme), 900);
    }
    if (completedAll) {
      openPollutionChartsModal();
    }
  }

  function setPollutionSurveyState(active) {
    state.pollutionSurveyActive = active;
    state.abortSpec = true;
    const lbl = active ? 'Ölçümü Durdur' : `Tüm Kanalları ${state.surveyDwellSec} sn Dinle & Kaydet`;
    $('btnRunPollutionSurvey').textContent = lbl;
    $('btnRunPollutionSurvey').classList.toggle('connected', active);
    $('btnTabSurveyAll').textContent = active ? 'Durdur' : `Tümünü ${state.surveyDwellSec} sn Tara`;
    $('btnTabSurveyAll').classList.toggle('connected', active);
    $('scanProgressWrap').hidden = !active && !state.autoChScan;
    if (active) {
      if (state.autoChScan) setAutoChannelScan(false);
      state.sweepEnabled = false;
      $('chkSweep').checked = false;
      $('scanStatusBadge').textContent = 'KİRLİLİK ÖLÇÜMÜ…';
      switchBottomTab('pollution');
      if (state.paused && state.connected) {
        state.paused = false;
        $('btnPause').textContent = 'Duraklat';
        acquisitionLoop();
      }
    } else {
      $('scanStatusBadge').textContent = 'HAZIR';
      renderer.activeChannelLabel = '';
    }
  }

  // Tek bir wireless kanalını N kare boyunca max-hold ile tarayıp < BW sinyallerini çıkarır
  async function scanOneWirelessChannel(ch) {
    // 20 MHz Wi-Fi kanalını keskin çözünürlükle (40 MS/s -> ~19.5 kHz RBW) ölç
    const scanRate = engine.rates.includes(40000000) ? Math.min(state.rate, 40000000) : state.rate;
    const scanFft = Math.max(2048, state.fft);
    const dwell = Math.max(1, state.scanDwellFrames);

    state.frequency = ch.freq;
    $('freqInput').value = String(ch.freq);
    renderer.activeChannelLabel = ch.label;
    resetTraces();

    let combined = null;
    let lastIq = null;
    let maxClip = 0;

    for (let k = 0; k < dwell; k++) {
      if (!state.connected || state.paused) return;
      if (state.pendingGpioOps.length) await flushPendingGpio();
      const frame = await engine.captureBurst({
        frequency: ch.freq,
        bandwidth: state.bandwidth,
        gainMode: state.gainMode,
        gainIndex: state.gainIndex,
        rate: scanRate,
        fft: scanFft,
        bits: state.bits,
        windowType: state.windowType,
        suppressDc: state.suppressDc,
      });
      lastIq = frame.iq;
      if (frame.clipped > maxClip) maxClip = frame.clipped;
      if (!combined) {
        combined = Float32Array.from(frame.spectrum);
      } else {
        // Anlık kısa dar bant/FHSS patlamalarını yakalamak için kanal içi max-hold
        for (let i = 0; i < combined.length; i++) {
          if (frame.spectrum[i] > combined[i]) combined[i] = frame.spectrum[i];
        }
      }
    }

    if (combined) {
      const half = scanRate / 2e6;
      applyFrame(combined, ch.freq - half, ch.freq + half, lastIq, maxClip, ch);
    }
  }

  async function runAutoChannelScanPass() {
    const channels = getActiveChannels();
    for (let idx = 0; idx < channels.length; idx++) {
      if (!state.connected || state.paused || !state.autoChScan) return;
      const ch = channels[idx];
      state.selectedChIdx = idx;
      $('singleChSelect').value = String(idx);
      const pct = Math.round(((idx + 1) / channels.length) * 100);
      $('scanProgressLabel').textContent = `${ch.label} (${ch.freq} MHz) · ${idx + 1}/${channels.length}`;
      $('scanProgressPct').textContent = `${pct}%`;
      $('scanBarFill').style.width = `${pct}%`;
      $('scanStatusBadge').textContent = `${ch.label} (${ch.freq})`;
      renderChannelStrip();
      await scanOneWirelessChannel(ch);
    }
  }

  async function runSweepOnce() {
    const start = Math.min(state.sweepStart, state.sweepEnd);
    const end = Math.max(state.sweepStart, state.sweepEnd);
    const spanMhz = state.rate / 1e6;
    const stepMhz = Math.max(4, Math.round(spanMhz * 0.72));
    const centers = [];
    for (let c = start + spanMhz / 2; c <= end - spanMhz / 2 + stepMhz; c += stepMhz) {
      const clamped = Math.max(engine.tuneRange[0], Math.min(engine.tuneRange[1], Math.round(c)));
      if (!centers.length || centers[centers.length - 1] !== clamped) centers.push(clamped);
      if (clamped + spanMhz / 2 >= end) break;
    }
    if (!centers.length) centers.push(Math.round((start + end) / 2));

    const outBins = 1024;
    const pano = new Float32Array(outBins).fill(-130);
    const totalSpan = Math.max(1, end - start);

    for (const c of centers) {
      if (!state.connected || state.paused || !state.sweepEnabled) return;
      if (state.pendingGpioOps.length) await flushPendingGpio();
      const frame = await engine.captureBurst({
        frequency: c,
        bandwidth: state.bandwidth,
        gainMode: state.gainMode,
        gainIndex: state.gainIndex,
        rate: state.rate,
        fft: Math.min(1024, state.fft),
        bits: state.bits,
        windowType: state.windowType,
        suppressDc: state.suppressDc,
      });
      const f0 = c - spanMhz / 2;
      const n = frame.spectrum.length;
      const trim = Math.floor(n * 0.12);
      for (let i = trim; i < n - trim; i++) {
        const f = f0 + (i / (n - 1)) * spanMhz;
        if (f < start || f > end) continue;
        const bin = Math.min(outBins - 1, Math.max(0, Math.round(((f - start) / totalSpan) * (outBins - 1))));
        if (frame.spectrum[i] > pano[bin]) pano[bin] = frame.spectrum[i];
      }
    }
    applyFrame(pano, start, end, null, 0);
  }

  async function acquisitionLoop() {
    if (state.running) return;
    state.running = true;
    try {
      while (state.connected && !state.paused) {
        if (state.pendingGpioOps.length) {
          await flushPendingGpio();
        }
        if (state.quickDecisionPending) {
          state.quickDecisionPending = false;
          switchBottomTab('pollution');
          const channels = getActiveChannels();
          const ch = channels[state.selectedChIdx] || {
            ch: 0,
            freq: state.frequency,
            band: 'RF',
            label: `${state.frequency} MHz`,
          };
          const dwellMs = Math.round(state.surveyDwellSec * 1000);
          $('scanStatusBadge').textContent = `1 sn ÖLÇÜM: ${ch.label}`;
          await measureChannelPollution(ch, dwellMs);
          $('scanStatusBadge').textContent = `${ch.label} · ${ch.freq} MHz`;
          continue;
        }
        if (state.pollutionSurveyActive) {
          await runFullPollutionSurvey();
          continue;
        }
        if (state.singleChScanPending) {
          state.singleChScanPending = false;
          const channels = getActiveChannels();
          const ch = channels[state.selectedChIdx];
          if (ch) {
            $('scanStatusBadge').textContent = `TARANIYOR: ${ch.label}`;
            await scanOneWirelessChannel(ch);
            $('scanStatusBadge').textContent = `${ch.label} · ${ch.freq} MHz`;
          }
          continue;
        }
        if (state.autoChScan) {
          await runAutoChannelScanPass();
        } else if (state.sweepEnabled) {
          await runSweepOnce();
        } else if (state.mode === 'spec' && engine.canUseSpec()) {
          state.abortSpec = false;
          const activeFreq = state.frequency;
          const activeRate = state.rate;
          const activeFft = state.fft;
          const activeGain = `${state.gainMode}:${state.gainIndex}`;
          const activeBw = state.bandwidth;
          await engine.streamSpec(
            {
              frequency: activeFreq,
              bandwidth: activeBw,
              gainMode: state.gainMode,
              gainIndex: state.gainIndex,
              rate: activeRate,
              fft: activeFft,
              suppressDc: state.suppressDc,
            },
            (frame) => {
              const half = frame.rate / 2e6;
              applyFrame(frame.spectrum, frame.frequency - half, frame.frequency + half, null, 0);
            },
            () =>
              state.abortSpec ||
              state.pendingGpioOps.length > 0 ||
              state.autoChScan ||
              state.pollutionSurveyActive ||
              state.quickDecisionPending ||
              state.singleChScanPending ||
              !state.connected ||
              state.paused ||
              state.sweepEnabled ||
              state.mode !== 'spec' ||
              state.frequency !== activeFreq ||
              state.rate !== activeRate ||
              state.fft !== activeFft ||
              state.bandwidth !== activeBw ||
              `${state.gainMode}:${state.gainIndex}` !== activeGain,
          );
        } else {
          const frame = await engine.captureBurst({
            frequency: state.frequency,
            bandwidth: state.bandwidth,
            gainMode: state.gainMode,
            gainIndex: state.gainIndex,
            rate: state.rate,
            fft: state.fft,
            bits: state.bits,
            windowType: state.windowType,
            suppressDc: state.suppressDc,
          });
          const half = frame.rate / 2e6;
          const activeCh = getActiveChannels().find((c) => c.freq === frame.frequency) || null;
          applyFrame(frame.spectrum, frame.frequency - half, frame.frequency + half, frame.iq, frame.clipped, activeCh);
        }
      }
    } catch (e) {
      if (state.connected) {
        showAlert(`Alım hatası: ${e.message}`);
        if (engine.failed) {
          await handleDisconnect(true);
        } else {
          state.paused = true;
          $('btnPause').textContent = 'Devam Et';
        }
      }
    } finally {
      state.running = false;
    }
  }

  async function handleConnect() {
    if (state.connected) {
      await handleDisconnect(false);
      return;
    }
    showAlert('');
    setStatus('connecting', 'Bağlanıyor…');
    $('btnConnect').disabled = true;
    try {
      const info = await engine.connect(2000000);
      state.connected = true;
      state.paused = false;
      populateDeviceCapabilities(info);
      setControlsEnabled(true);
      resetTraces();
      renderer.clearWaterfall();

      if (state.antType === 'external-gpio' && info.hasGpio && (state.swEnPin || state.swSelPin)) {
        if (state.swEnPin) state.pendingGpioOps.push({ pin: Number(state.swEnPin), state: state.swEnVal });
        if (state.swSelPin) state.pendingGpioOps.push({ pin: Number(state.swSelPin), state: state.swSelVal });
      }

      setStatus('connected', `${info.deviceName} Bağlı`);
      $('btnConnect').textContent = 'Bağlantıyı Kes';
      $('btnConnect').classList.add('connected');
      $('btnPause').textContent = 'Duraklat';
      acquisitionLoop();
    } catch (e) {
      setStatus('error', 'Bağlantı Hatası');
      showAlert(e.message || String(e));
    } finally {
      $('btnConnect').disabled = false;
    }
  }

  async function handleDisconnect(isError) {
    state.connected = false;
    state.paused = false;
    state.abortSpec = true;
    state.autoChScan = false;
    state.pollutionSurveyActive = false;
    state.quickDecisionPending = false;
    state.singleChScanPending = false;
    state.pendingGpioOps = [];
    setAutoChannelScan(false);
    setPollutionSurveyState(false);
    await engine.disconnect();
    setControlsEnabled(false);
    $('clipWarn').hidden = true;
    $('btnConnect').textContent = 'ESP-SDR Bağlan';
    $('btnConnect').classList.remove('connected');
    $('metaDevice').textContent = 'Bağlı değil';
    $('metaFps').textContent = '—';
    setStatus(isError ? 'error' : 'disconnected', isError ? 'Bağlantı Koptu' : 'Bağlı Değil');
  }

  function setFrequency(f) {
    const lo = engine.tuneRange[0];
    const hi = engine.tuneRange[1];
    const clamped = Math.max(lo, Math.min(hi, Math.round(f)));
    state.frequency = clamped;
    $('freqInput').value = String(clamped);
    resetTraces();
    renderer.clearWaterfall();
  }

  function setManualGain(val) {
    const [gMin, gMax] = engine.gainRange;
    const clamped = Math.max(gMin, Math.min(gMax, Math.round(val)));
    state.gainMode = 'MANUAL';
    state.gainIndex = clamped;
    $('btnGainManual').classList.add('active');
    $('btnGainAgc').classList.remove('active');
    $('gainSlider').value = String(clamped);
    $('gainVal').textContent = String(clamped);
    $('gainReadout').textContent = `MAN ${clamped}`;
  }

  // Wireless Kanal Tarayıcı Olayları
  $('wifiBandSelect').addEventListener('change', (e) => {
    state.wifiBand = e.target.value;
    state.selectedChIdx = 0;
    syncChannelListUI();
  });

  $('sigBwFilterSelect').addEventListener('change', updateBwFilterUI);
  $('sigBwCustom').addEventListener('input', updateBwFilterUI);

  $('singleChSelect').addEventListener('change', (e) => {
    selectSingleChannel(Number(e.target.value), true);
  });
  $('btnPrevCh').addEventListener('click', () => selectSingleChannel(state.selectedChIdx - 1, true));
  $('btnNextCh').addEventListener('click', () => selectSingleChannel(state.selectedChIdx + 1, true));
  $('btnScanCurrentCh').addEventListener('click', () => selectSingleChannel(state.selectedChIdx, true));

  $('scanDwellSelect').addEventListener('change', (e) => {
    state.scanDwellFrames = Number(e.target.value) || 4;
  });

  $('btnAutoChScan').addEventListener('click', () => {
    if (!state.connected) return;
    if (state.pollutionSurveyActive) setPollutionSurveyState(false);
    setAutoChannelScan(!state.autoChScan);
  });

  // 1 sn Kirlilik İndeksi & Excel / I/Q kayıt olayları
  $('surveyDwellSecSelect').addEventListener('change', (e) => {
    state.surveyDwellSec = Math.max(0.5, Number(e.target.value) || 1.0);
    if (!state.pollutionSurveyActive) {
      $('btnRunPollutionSurvey').textContent = `Tüm Kanalları ${state.surveyDwellSec} sn Dinle & Kaydet`;
      $('btnTabSurveyAll').textContent = `Tümünü ${state.surveyDwellSec} sn Tara`;
    }
  });

  function triggerQuickDecision() {
    if (!state.connected) return;
    if (state.autoChScan) setAutoChannelScan(false);
    if (state.pollutionSurveyActive) setPollutionSurveyState(false);
    state.sweepEnabled = false;
    $('chkSweep').checked = false;
    state.quickDecisionPending = true;
    state.abortSpec = true;
    if (state.paused) {
      state.paused = false;
      $('btnPause').textContent = 'Duraklat';
      acquisitionLoop();
    }
  }

  $('btnQuickDecision').addEventListener('click', triggerQuickDecision);
  $('btnTabQuickDecide').addEventListener('click', triggerQuickDecision);

  $('btnRunPollutionSurvey').addEventListener('click', () => {
    if (!state.connected) return;
    setPollutionSurveyState(!state.pollutionSurveyActive);
  });
  $('btnTabSurveyAll').addEventListener('click', () => {
    if (!state.connected) return;
    setPollutionSurveyState(!state.pollutionSurveyActive);
  });

  $('btnOpenPollutionCharts').addEventListener('click', openPollutionChartsModal);
  $('btnCloseChartModal').addEventListener('click', () => {
    $('chartModal').hidden = true;
  });
  $('chartModal').addEventListener('click', (e) => {
    if (e.target === $('chartModal')) $('chartModal').hidden = true;
  });
  document.querySelectorAll('.chart-theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.chart-theme-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.chartTheme = btn.dataset.theme;
      if (!$('chartModal').hidden) openPollutionChartsModal();
    });
  });
  $('btnDownloadChartPng').addEventListener('click', () => downloadPollutionChartsPng(state.chartTheme));

  $('btnExportExcel').addEventListener('click', exportPollutionExcel);
  $('btnExportIqZip').addEventListener('click', () => {
    exportPollutionIqZip().catch((e) => showAlert(`ZIP oluşturma hatası: ${e.message}`));
  });

  $('btnClearNarrow').addEventListener('click', () => {
    state.narrowHits = [];
    state.channelHitCounts.clear();
    state.lastNarrowLogAt.clear();
    $('narrowCount').textContent = '0';
    renderChannelStrip();
    renderNarrowTable();
  });

  $('btnExportNarrowCsv').addEventListener('click', () => {
    if (!state.narrowHits.length) return;
    const rows = ['time,channel,channel_mhz,peak_freq_mhz,signal_power,unit,bandwidth_mhz,snr_db'];
    for (const h of state.narrowHits) {
      rows.push(
        `${h.time},${h.channel},${h.chFreq},${h.freqMhz.toFixed(4)},${h.db.toFixed(2)},${h.unit},${h.bwMhz.toFixed(
          4,
        )},${h.snrDb.toFixed(2)}`,
      );
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `esp-sdr-wireless-narrowband-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // Harici Anten Kontrolleri
  $('antTypeSelect').addEventListener('change', (e) => {
    state.antType = e.target.value;
    saveAntennaPrefs();
    syncAntennaUI();
    if (state.connected) updateDeviceInfoTab(engine.getInfo());
  });

  $('antGainDbi').addEventListener('input', (e) => {
    state.antGainDbi = Math.max(0, Math.min(30, Number(e.target.value) || 0));
    saveAntennaPrefs();
    syncAntennaUI();
    resetTraces();
  });

  $('cableLossDb').addEventListener('input', (e) => {
    state.cableLossDb = Math.max(0, Math.min(15, Number(e.target.value) || 0));
    saveAntennaPrefs();
    syncAntennaUI();
    resetTraces();
  });

  $('chkAntComp').addEventListener('change', (e) => {
    state.antCompEnabled = e.target.checked;
    saveAntennaPrefs();
    syncAntennaUI();
    resetTraces();
  });

  $('swEnPin').addEventListener('change', (e) => {
    state.swEnPin = e.target.value;
    saveAntennaPrefs();
  });
  $('swEnVal').addEventListener('change', (e) => {
    state.swEnVal = e.target.value;
    saveAntennaPrefs();
  });
  $('swSelPin').addEventListener('change', (e) => {
    state.swSelPin = e.target.value;
    saveAntennaPrefs();
  });
  $('swSelVal').addEventListener('change', (e) => {
    state.swSelVal = e.target.value;
    saveAntennaPrefs();
  });
  $('btnApplyRfSwitch').addEventListener('click', () => {
    applyExternalRfSwitch().catch((e) => showAlert(`RF Switch hatası: ${e.message}`));
  });

  // Ana Kontroller
  $('btnConnect').addEventListener('click', handleConnect);
  $('btnCloseAlert').addEventListener('click', () => showAlert(''));

  $('btnPause').addEventListener('click', () => {
    if (!state.connected) return;
    state.paused = !state.paused;
    $('btnPause').textContent = state.paused ? 'Devam Et' : 'Duraklat';
    if (!state.paused) acquisitionLoop();
  });

  $('btnApplyFreq').addEventListener('click', () => {
    if (state.autoChScan) setAutoChannelScan(false);
    renderer.activeChannelLabel = '';
    setFrequency(Number($('freqInput').value));
  });
  $('freqInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (state.autoChScan) setAutoChannelScan(false);
      renderer.activeChannelLabel = '';
      setFrequency(Number($('freqInput').value));
    }
  });

  document.querySelectorAll('.step-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.autoChScan) setAutoChannelScan(false);
      renderer.activeChannelLabel = '';
      setFrequency(state.frequency + Number(btn.dataset.step));
    });
  });

  document.querySelectorAll('.btn-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.autoChScan) setAutoChannelScan(false);
      state.sweepEnabled = false;
      $('chkSweep').checked = false;
      renderer.activeChannelLabel = '';
      setFrequency(Number(btn.dataset.freq));
    });
  });

  $('chkSweep').addEventListener('change', (e) => {
    state.sweepEnabled = e.target.checked;
    if (state.sweepEnabled && state.autoChScan) setAutoChannelScan(false);
    renderer.activeChannelLabel = '';
    state.sweepStart = Number($('sweepStart').value);
    state.sweepEnd = Number($('sweepEnd').value);
    resetTraces();
    renderer.clearWaterfall();
  });

  $('sweepStart').addEventListener('change', (e) => {
    state.sweepStart = Number(e.target.value);
    resetTraces();
  });
  $('sweepEnd').addEventListener('change', (e) => {
    state.sweepEnd = Number(e.target.value);
    resetTraces();
  });

  document.querySelectorAll('.sweep-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.autoChScan) setAutoChannelScan(false);
      $('sweepStart').value = btn.dataset.start;
      $('sweepEnd').value = btn.dataset.end;
      state.sweepStart = Number(btn.dataset.start);
      state.sweepEnd = Number(btn.dataset.end);
      $('chkSweep').checked = true;
      state.sweepEnabled = true;
      renderer.activeChannelLabel = '';
      resetTraces();
      renderer.clearWaterfall();
    });
  });

  $('btnGainAgc').addEventListener('click', () => {
    state.gainMode = 'HARDWARE';
    $('btnGainAgc').classList.add('active');
    $('btnGainManual').classList.remove('active');
    $('gainReadout').textContent = 'AGC';
  });

  $('btnGainManual').addEventListener('click', () => setManualGain(state.gainIndex));
  $('gainSlider').addEventListener('input', (e) => setManualGain(Number(e.target.value)));
  document.querySelectorAll('.gain-preset').forEach((btn) => {
    btn.addEventListener('click', () => setManualGain(Number(btn.dataset.gain)));
  });
  $('btnReduceGain').addEventListener('click', () => setManualGain(state.gainIndex - 6));

  $('bwSelect').addEventListener('change', (e) => {
    state.bandwidth = Number(e.target.value);
  });

  $('modeSelect').addEventListener('change', (e) => {
    state.mode = e.target.value;
    resetTraces();
  });

  $('rateSelect').addEventListener('change', (e) => {
    state.rate = Number(e.target.value);
    resetTraces();
    renderer.clearWaterfall();
  });

  $('fftSelect').addEventListener('change', (e) => {
    state.fft = Number(e.target.value);
    resetTraces();
  });

  $('bitsSelect').addEventListener('change', (e) => {
    state.bits = Number(e.target.value);
  });

  $('windowSelect').addEventListener('change', (e) => {
    state.windowType = e.target.value;
  });

  $('chkDcSuppress').addEventListener('change', (e) => {
    state.suppressDc = e.target.checked;
  });

  $('chkMaxHold').addEventListener('change', (e) => {
    renderer.showMaxHold = e.target.checked;
  });

  $('chkPeakLabels').addEventListener('change', (e) => {
    renderer.showPeakLabels = e.target.checked;
    if (renderer.lastLive) {
      renderer.drawSpectrum(renderer.lastLive, renderer.lastMaxHold, renderer.startMhz, renderer.endMhz);
    }
  });

  $('maxPeaksSelect').addEventListener('change', (e) => {
    renderer.maxPeakLabels = Number(e.target.value) || 6;
    if (renderer.lastLive) {
      renderer.drawSpectrum(renderer.lastLive, renderer.lastMaxHold, renderer.startMhz, renderer.endMhz);
    }
  });

  $('chkChannelGuide').addEventListener('change', (e) => {
    renderer.showChannels = e.target.checked;
  });

  function updateRangeUI() {
    const min = Number($('minDbSlider').value);
    const max = Math.max(min + 10, Number($('maxDbSlider').value));
    $('minDbVal').textContent = `${min} dB`;
    $('maxDbVal').textContent = `${max} dB`;
    $('cbMin').textContent = String(min);
    $('cbMax').textContent = String(max);
    $('waterfallMeta').textContent = `${min} → ${max} ${currentDbUnit()} · ${
      $('colormapSelect').selectedOptions[0].textContent
    }`;
    renderer.setRange(min, max);
  }

  $('minDbSlider').addEventListener('input', updateRangeUI);
  $('maxDbSlider').addEventListener('input', updateRangeUI);

  $('smoothSlider').addEventListener('input', (e) => {
    state.smoothAlpha = Number(e.target.value) / 100;
    $('smoothVal').textContent = state.smoothAlpha.toFixed(2);
  });

  $('threshSlider').addEventListener('input', (e) => {
    state.thresholdDb = Number(e.target.value);
    renderer.thresholdDb = state.thresholdDb;
    $('threshVal').textContent = `${state.thresholdDb} dB`;
  });

  $('colormapSelect').addEventListener('change', (e) => {
    renderer.setColormap(e.target.value);
    updateRangeUI();
  });

  $('btnResetMax').addEventListener('click', () => {
    state.maxHold = null;
  });

  $('btnBaudToggle').addEventListener('click', async () => {
    if (!state.connected || engine.transport !== 'UART') return;
    const target = engine.baudRate > 1000000 ? 1000000 : 2000000;
    const wasPaused = state.paused;
    state.paused = true;
    state.abortSpec = true;
    $('btnBaudToggle').disabled = true;
    while (state.running) await new Promise((r) => setTimeout(r, 30));
    try {
      await engine.switchBaud(target);
      populateDeviceCapabilities(engine.getInfo());
      showAlert('');
    } catch (e) {
      showAlert(`Baud değişim hatası: ${e.message}`);
    } finally {
      $('btnBaudToggle').disabled = false;
      state.paused = wasPaused;
      if (!state.paused && state.connected) acquisitionLoop();
    }
  });

  $('spectrumCanvas').addEventListener('mousemove', (e) => {
    const c = renderer.updateCursor(e.clientX, e.clientY);
    $('cursorReadout').textContent = c
      ? `İmleç: ${c.freqMhz.toFixed(2)} MHz · ${c.db.toFixed(1)} ${currentDbUnit()}`
      : 'İmleç: —';
  });

  $('spectrumCanvas').addEventListener('mouseleave', () => {
    renderer.clearCursor();
    $('cursorReadout').textContent = 'İmleç: —';
  });

  $('spectrumCanvas').addEventListener('click', (e) => {
    if (!state.connected || state.sweepEnabled || state.autoChScan) return;
    const c = renderer.updateCursor(e.clientX, e.clientY);
    if (c) setFrequency(Math.round(c.freqMhz));
  });

  // Şelale & Spektral Akış Diyagramı kontrolleri
  document.querySelectorAll('.wf-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.wf-mode-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('wfGrid').dataset.mode = btn.dataset.wfmode;
    });
  });

  $('wfSpeedSelect').addEventListener('change', (e) => {
    renderer.wfSpeed = Number(e.target.value) || 2;
  });

  $('btnClearFlow').addEventListener('click', () => {
    renderer.clearWaterfall();
  });

  $('waterfallCanvas').addEventListener('mousemove', (e) => {
    const f = renderer.getWaterfallFreq(e.clientX);
    $('wfCursorReadout').textContent = f !== null ? `${f.toFixed(2)} MHz` : '';
  });

  $('waterfallCanvas').addEventListener('mouseleave', () => {
    $('wfCursorReadout').textContent = '';
  });

  $('waterfallCanvas').addEventListener('click', (e) => {
    if (!state.connected || state.sweepEnabled || state.autoChScan) return;
    const f = renderer.getWaterfallFreq(e.clientX);
    if (f !== null) setFrequency(Math.round(f));
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchBottomTab(btn.dataset.tab));
  });

  $('btnClearPeaks').addEventListener('click', () => {
    state.peaks = [];
    state.lastPeakLogAt.clear();
    $('peakCount').textContent = '0';
    renderPeakTable();
  });

  $('btnExportPng').addEventListener('click', () => {
    const sp = $('spectrumCanvas');
    const wf = $('waterfallCanvas');
    const fl = $('flowCanvas');
    const mode = $('wfGrid').dataset.mode || 'split';
    const w = Math.max(sp.width, wf.width + (mode === 'split' ? fl.width : 0));
    const lowerH = Math.max(wf.height, fl.height);
    const out = document.createElement('canvas');
    out.width = w;
    out.height = sp.height + lowerH + 6;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#070b11';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(sp, 0, 0, out.width, sp.height);
    if (mode === 'waterfall') {
      ctx.drawImage(wf, 0, sp.height + 6, out.width, lowerH);
    } else if (mode === 'flow') {
      ctx.drawImage(fl, 0, sp.height + 6, out.width, lowerH);
    } else {
      const halfW = Math.floor(out.width / 2);
      ctx.drawImage(wf, 0, sp.height + 6, halfW - 2, lowerH);
      ctx.drawImage(fl, halfW + 2, sp.height + 6, out.width - halfW - 2, lowerH);
    }
    const a = document.createElement('a');
    a.href = out.toDataURL('image/png');
    a.download = `esp-sdr-flow-${state.frequency}MHz-${Date.now()}.png`;
    a.click();
  });

  $('btnExportCsv').addEventListener('click', () => {
    if (!state.smoothed) return;
    const n = state.smoothed.length;
    const span = state.lastEndMhz - state.lastStartMhz;
    const unit = state.antCompEnabled ? 'db_ant_comp' : 'dbfs';
    const rows = [
      `# antenna=external,gain_dbi=${state.antGainDbi},cable_loss_db=${state.cableLossDb},comp=${state.antCompEnabled}`,
      `frequency_mhz,power_${unit},max_hold_${unit}`,
    ];
    for (let i = 0; i < n; i++) {
      const f = state.lastStartMhz + (i / (n - 1)) * span;
      const mh = state.maxHold ? state.maxHold[i].toFixed(2) : '';
      rows.push(`${f.toFixed(4)},${state.smoothed[i].toFixed(2)},${mh}`);
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `esp-sdr-extant-${state.frequency}MHz.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  $('btnExportIq').addEventListener('click', () => {
    if (!engine.lastIq?.iq) {
      showAlert('Henüz ham I/Q verisi yakalanmadı (Burst I/Q modunda en az bir kare alın).');
      return;
    }
    const { iq, frequency, rate } = engine.lastIq;
    const blob = new Blob([iq.buffer], { type: 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `esp-sdr-extant-${frequency}MHz-${Math.round(rate / 1e6)}MSps.cf32`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // Klavye kısayolları: Boşluk -> Duraklat, Sol/Sağ Ok -> Tek tek kanal değiştir
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && !$('chartModal').hidden) {
      $('chartModal').hidden = true;
      return;
    }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.connected) $('btnPause').click();
    } else if (e.code === 'ArrowLeft' && state.connected) {
      e.preventDefault();
      selectSingleChannel(state.selectedChIdx - 1, true);
    } else if (e.code === 'ArrowRight' && state.connected) {
      e.preventDefault();
      selectSingleChannel(state.selectedChIdx + 1, true);
    }
  });

  loadAntennaPrefs();
  syncAntennaUI();
  syncChannelListUI();
  updateBwFilterUI();
  switchBottomTab('pollution');
  renderPollutionPanel();
})();
