'use strict';

/**
 * ESP-SDR Studio — Doğrudan WebSerial Sürücüsü ve DSP Motoru
 * CH343 Windows RTS->DTR sinyal sırası düzeltmesi dahildir.
 */
(function (global) {
  const RATE_CODES = [
    80000000, 40000000, 20000000, 10000000, 8000000, 4000000, 16000000, 32000000, 10666667, 6400000,
  ];
  const NONFATAL_ERRORS = ['BreakError', 'FramingError', 'ParityError', 'BufferOverrunError'];
  const UART_VENDORS = [0x10c4, 0x1a86, 0x0403, 0x067b];

  // Standart IEEE 802.3 CRC-32 tablosu
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  // Pencere fonksiyonları önbelleği
  const windowCache = new Map();
  function getWindow(type, n) {
    const key = `${type}:${n}`;
    if (windowCache.has(key)) return windowCache.get(key);
    const w = new Float64Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const t = (2 * Math.PI * i) / (n - 1);
      let v = 1;
      if (type === 'hann') v = 0.5 - 0.5 * Math.cos(t);
      else if (type === 'hamming') v = 0.54 - 0.46 * Math.cos(t);
      else if (type === 'blackman')
        v = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t);
      w[i] = v;
      sum += v;
    }
    const entry = { w, norm: sum * sum };
    windowCache.set(key, entry);
    return entry;
  }

  // Yerinde Radix-2 Cooley-Tukey FFT
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const cr = Math.cos(ang);
      const ci = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let wr = 1;
        let wi = 0;
        for (let j = 0; j < half; j++) {
          const k = i + j;
          const l = k + half;
          const tr = re[l] * wr - im[l] * wi;
          const ti = re[l] * wi + im[l] * wr;
          re[l] = re[k] - tr;
          im[l] = im[k] - ti;
          re[k] += tr;
          im[k] += ti;
          const nw = wr * cr - wi * ci;
          wi = wr * ci + wi * cr;
          wr = nw;
        }
      }
    }
  }

  let fftBuffers = null;
  function computePowerSpectrum(iq, n, windowType, suppressDc) {
    if (!fftBuffers || fftBuffers.n !== n) {
      fftBuffers = {
        n,
        re: new Float64Array(n),
        im: new Float64Array(n),
        acc: new Float64Array(n),
      };
    }
    const { re, im, acc } = fftBuffers;
    const { w, norm } = getWindow(windowType, n);
    const totalSamples = iq.length >> 1;
    const blocks = Math.max(1, Math.floor(totalSamples / n));
    acc.fill(0);

    for (let b = 0; b < blocks; b++) {
      const base = b * n;
      let mi = 0;
      let mq = 0;
      for (let j = 0; j < n; j++) {
        mi += iq[2 * (base + j)];
        mq += iq[2 * (base + j) + 1];
      }
      mi /= n;
      mq /= n;
      for (let j = 0; j < n; j++) {
        re[j] = (iq[2 * (base + j)] - mi) * w[j];
        im[j] = (iq[2 * (base + j) + 1] - mq) * w[j];
      }
      fft(re, im);
      for (let j = 0; j < n; j++) {
        acc[j] += re[j] * re[j] + im[j] * im[j];
      }
    }

    const out = new Float32Array(n);
    const half = n >> 1;
    const scale = norm * blocks;
    for (let j = 0; j < n; j++) {
      const idx = (j + half) & (n - 1);
      out[j] = 10 * Math.log10(Math.max(1e-14, acc[idx] / scale));
    }

    if (suppressDc && n >= 8) {
      // Merkez DC bileşenini komşu kutularla yumuşat
      const avg = 0.5 * (out[half - 2] + out[half + 2]);
      out[half - 1] = 0.5 * (out[half - 2] + avg);
      out[half] = avg;
      out[half + 1] = 0.5 * (out[half + 2] + avg);
    }
    return out;
  }

  function decodeIQ(bytes, n, bits) {
    const iq = new Float32Array(n * 2);
    if (bits === 8) {
      for (let j = 0; j < n; j++) {
        iq[2 * j] = ((bytes[2 * j] << 24) >> 24) / 128;
        iq[2 * j + 1] = -((bytes[2 * j + 1] << 24) >> 24) / 128;
      }
      return iq;
    }
    // 10-bit paketli I/Q (LSB ilk: bit 0-9 I, bit 10-19 -Q)
    let acc = 0;
    let held = 0;
    let k = 0;
    for (let j = 0; j < n; j++) {
      while (held < 20) {
        acc |= bytes[k++] << held;
        held += 8;
      }
      const word = acc & 0xfffff;
      acc >>>= 20;
      held -= 20;
      iq[2 * j] = (((word & 1023) << 22) >> 22) / 512;
      iq[2 * j + 1] = -(((word >>> 10) << 22) >> 22) / 512;
    }
    return iq;
  }

  function clippedRatio(iq, bits) {
    const limit = bits === 8 ? 127 / 128 : 511 / 512;
    let clip = 0;
    for (let i = 0; i < iq.length; i += 2) {
      if (Math.abs(iq[i]) >= limit || Math.abs(iq[i + 1]) >= limit) clip++;
    }
    return iq.length ? clip / (iq.length / 2) : 0;
  }

  // On-Chip SPEC ikili akış çözücüsü (SPC1 / SPS1 / SPECEND)
  class SpecStreamDecoder {
    constructor(n) {
      this.n = n;
      this.buf = new Uint8Array(0);
      this.crcErrors = 0;
    }
    feed(chunk) {
      const merged = new Uint8Array(this.buf.length + chunk.length);
      merged.set(this.buf);
      merged.set(chunk, this.buf.length);
      this.buf = merged;
      const events = [];
      let at = 0;
      while (this.buf.length - at >= 4) {
        const b = this.buf.subarray(at);
        const tag = String.fromCharCode(b[0], b[1], b[2], b[3]);
        let res = { used: 1 };
        if (tag === 'SPC1') res = this._parseFrame(b);
        else if (tag === 'SPS1') res = this._parseStats(b);
        else if (tag === 'SPEC') res = this._parseEnd(b);
        if (!res) break;
        if (res.event) events.push(res.event);
        at += res.used;
      }
      this.buf = this.buf.slice(at);
      return events;
    }
    _parseFrame(b) {
      const len = 32 + this.n;
      if (b.length < len) return null;
      const dv = new DataView(b.buffer, b.byteOffset, len);
      if (
        b[26] !== Math.log2(this.n) ||
        b[27] !== 2 ||
        crc32(b.subarray(0, len - 4)) !== dv.getUint32(len - 4, true)
      ) {
        this.crcErrors++;
        return { used: 1 };
      }
      const raw = b.subarray(28, 28 + this.n);
      const db = new Float32Array(this.n);
      // ESP-SDR SPEC formatı: u8 değeri 0.5 dB adımlı (-127.5 dBFS tabanlı)
      for (let i = 0; i < this.n; i++) {
        db[i] = raw[i] * 0.5 - 128;
      }
      return {
        used: len,
        event: {
          type: 'frame',
          db,
          gain: b[23],
          ffts: dv.getUint16(20, true),
          drops: dv.getUint16(24, true),
        },
      };
    }
    _parseStats(b) {
      if (b.length < 40) return null;
      const dv = new DataView(b.buffer, b.byteOffset, 40);
      if (crc32(b.subarray(0, 36)) !== dv.getUint32(36, true)) {
        this.crcErrors++;
        return { used: 1 };
      }
      return {
        used: 40,
        event: {
          type: 'stats',
          fftsPerS: dv.getUint32(32, true),
          coverage: dv.getUint16(8, true) / 10,
        },
      };
    }
    _parseEnd(b) {
      if (b.length < 8) return null;
      if (String.fromCharCode(...b.subarray(0, 8)) !== 'SPECEND ') return { used: 1 };
      const nl = b.indexOf(10);
      if (nl < 0) return b.length > 256 ? { used: 1 } : null;
      return { used: nl + 1, event: { type: 'end' } };
    }
  }

  class EspSdrEngine {
    constructor() {
      this.port = null;
      this.reader = null;
      this.writer = null;
      this.queue = [];
      this.queued = 0;
      this.wake = null;
      this.failed = null;
      this.pumping = null;
      this.connected = false;

      // Cihaz özellikleri
      this.identity = '';
      this.family = 'C5';
      this.deviceName = 'ESP32';
      this.maxSamples = 16380;
      this.transport = 'UART';
      this.baudRate = 2000000;
      this.version = null;
      this.caps = new Set();
      this.tuneRange = [2100, 6000];
      this.gainRange = [0, 79, 1];
      this.bandwidthRange = null;
      this.rates = [80000000, 40000000, 20000000, 10000000, 8000000, 4000000];
      this.bits = [8, 10];
      this.specInfo = null;
      this.hasGpio = false;
      this.gpioPins = [];

      // Durum önbelleği
      this.currentFreq = null;
      this.currentBw = null;
      this.currentGain = null;
      this.captureSamples = null;
      this.crcErrors = 0;
      this.totalFrames = 0;
      this.lastIq = null;
    }

    async _pump() {
      try {
        while (true) {
          let res;
          try {
            res = await this.reader.read();
          } catch (e) {
            if (!NONFATAL_ERRORS.includes(e?.name) || !this.port?.readable) throw e;
            this.reader.releaseLock();
            this.reader = this.port.readable.getReader();
            continue;
          }
          if (res.done) break;
          if (res.value && res.value.length) {
            this.queue.push(res.value);
            this.queued += res.value.length;
            if (this.wake) {
              const fn = this.wake;
              this.wake = null;
              fn();
            }
          }
        }
      } catch (e) {
        this.failed = e;
      } finally {
        this.failed ||= new Error('Seri bağlantı kesildi');
        if (this.wake) {
          const fn = this.wake;
          this.wake = null;
          fn();
        }
      }
    }

    async _read(n, timeoutMs = 4000) {
      const deadline = performance.now() + timeoutMs;
      const out = new Uint8Array(n);
      let off = 0;
      while (off < n) {
        if (this.queued > 0) {
          const head = this.queue[0];
          const take = Math.min(head.length, n - off);
          out.set(head.subarray(0, take), off);
          off += take;
          this.queued -= take;
          if (take === head.length) this.queue.shift();
          else this.queue[0] = head.subarray(take);
          continue;
        }
        if (this.failed) throw this.failed;
        const left = deadline - performance.now();
        if (left <= 0) {
          throw Object.assign(new Error('Seri port zaman aşımı'), { code: 'TIMEOUT' });
        }
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            if (this.wake === done) this.wake = null;
            resolve();
          }, Math.min(left, 200));
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          this.wake = done;
        });
      }
      return out;
    }

    async _readLine(prefix = '', timeoutMs = 4000, maxLen = 4096) {
      let s = '';
      const deadline = performance.now() + timeoutMs;
      for (let i = 0; i < maxLen; i++) {
        const left = Math.max(10, deadline - performance.now());
        const b = (await this._read(1, left))[0];
        if (b === 10) {
          s = s.trim();
          if (prefix && !s.startsWith(prefix)) throw new Error(`Beklenmeyen yanıt: ${s || '(boş)'}`);
          return s;
        }
        if (b !== 13) s += String.fromCharCode(b);
      }
      throw Object.assign(new Error('Satır çok uzun / bozuk'), { code: 'CORRUPT' });
    }

    async _send(cmd) {
      await this.writer.write(new TextEncoder().encode(cmd + '\n'));
    }

    async _openPort(port, baudRate) {
      this.port = port;
      await port.open({ baudRate, bufferSize: 131072, flowControl: 'none' });
      this.baudRate = baudRate;
      this.reader = port.readable.getReader();
      this.writer = port.writable.getWriter();
      this.queue = [];
      this.queued = 0;
      this.failed = null;
      this.pumping = this._pump();
    }

    async _closePort() {
      if (this.reader) {
        await this.reader.cancel().catch(() => {});
        await this.pumping?.catch(() => {});
        try {
          this.reader.releaseLock();
        } catch {}
        this.reader = null;
      }
      if (this.writer) {
        try {
          this.writer.releaseLock();
        } catch {}
        this.writer = null;
      }
      if (this.port) {
        await this.port.close().catch(() => {});
        this.port = null;
      }
    }

    async _releaseSignals(reset = true) {
      const info = this.port.getInfo?.() ?? {};
      const vendor = info.usbVendorId;
      if (UART_VENDORS.includes(vendor)) {
        if (reset) {
          await this.port.setSignals({ dataTerminalReady: false, requestToSend: true });
          await new Promise((r) => setTimeout(r, 100));
        }
        // KRİTİK CH343 DÜZELTMESİ: Windows'ta RTS mutlaka DTR'den önce bırakılmalı!
        await this.port.setSignals({ requestToSend: false });
        await this.port.setSignals({ dataTerminalReady: false });
      }
    }

    async synchronize() {
      const info = this.port?.getInfo?.() ?? {};
      const isUsbJtag = info.usbVendorId === 0x303a && info.usbProductId === 0x1001;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (isUsbJtag && attempt === 1) {
          await this.port.setSignals({ dataTerminalReady: false }).catch(() => {});
          await new Promise((r) => setTimeout(r, 1200));
        }
        const marker = 'SYNC ' + Date.now();
        await this._send('\n' + marker);
        const deadline = performance.now() + 1800;
        let win = '';
        try {
          for (let j = 0; j < 60000; j++) {
            const left = deadline - performance.now();
            if (left <= 0) break;
            const ch = String.fromCharCode((await this._read(1, left))[0]);
            win += ch;
            if (win.length > marker.length + 1) win = win.slice(-(marker.length + 1));
            if (win === marker + '\n') return;
          }
        } catch (e) {
          if (this.failed) throw e;
        }
      }
      throw new Error('ESP-SDR senkronizasyonu başarısız oldu. Kartı çıkarıp takarak tekrar deneyin.');
    }

    async connect(preferredBaud = 2000000) {
      if (!('serial' in navigator)) {
        throw new Error('Bu tarayıcı WebSerial desteklemiyor. Google Chrome veya Microsoft Edge kullanın.');
      }
      const port = await navigator.serial.requestPort();
      await this.disconnect();

      const rates = [...new Set([preferredBaud, 2000000, 1000000])];
      let lastErr = null;
      for (const rate of rates) {
        try {
          await this._openPort(port, rate);
          await this._releaseSignals(true);
          await this.synchronize();
          await this._negotiate();
          this.connected = true;
          this.crcErrors = 0;
          this.totalFrames = 0;
          return this.getInfo();
        } catch (e) {
          lastErr = e;
          await this._closePort();
        }
      }
      throw lastErr || new Error('Bağlantı kurulamadı.');
    }

    async _negotiate() {
      await this._send('INFO');
      this.identity = await this._readLine();
      const m = /^(ESP32|C2|C3|C5|C6|C61|H2|S2|S3|S31)SDR 6 burst (\d+)$/.exec(this.identity);
      if (!m) throw new Error(`Desteklenmeyen firmware: ${this.identity}`);
      this.family = m[1];
      this.deviceName = this.family === 'ESP32' ? 'ESP32' : `ESP32-${this.family}`;
      this.maxSamples = Number(m[2]);
      this.captureSamples = Math.min(this.maxSamples, 16380);

      await this._send('CAPS');
      const capsLine = await this._readLine();
      this.caps = new Set(capsLine.split(/\s+/).slice(1));

      if (this.caps.has('UARTBAUD')) {
        await this._send('TRANSPORT?');
        const tr = await this._readLine('TRANSPORT ');
        const parts = tr.split(' ');
        this.transport = parts[1];
      }

      if (this.caps.has('TUNEEXT')) {
        await this._send('RANGE?');
        const r = (await this._readLine('RANGE ')).split(' ');
        this.tuneRange = [Number(r[1]), Number(r[2])];
      }

      if (this.caps.has('RXLIMITS')) {
        await this._send('LIMITS?');
        const lim = JSON.parse((await this._readLine('LIMITS ')).slice(7));
        this.gainRange = lim.gain || [0, 79, 1];
        this.bandwidthRange = lim.bandwidth || null;
        this.rates = lim.rates || this.rates;
        this.bits = lim.bits || [8, 10];
      }

      if (this.caps.has('VERSION')) {
        await this._send('VERSION?');
        const vl = await this._readLine();
        if (vl.startsWith('VERSION ')) {
          try {
            this.version = JSON.parse(vl.slice(8));
          } catch {}
        }
      }

      this.specInfo = null;
      if (this.caps.has('SPEC') && this.caps.has('SPECCAPS')) {
        await this._send('SPECINFO?');
        try {
          this.specInfo = JSON.parse((await this._readLine('SPECINFO ', 4000, 8192)).slice(9));
        } catch {}
      }

      this.hasGpio = this.caps.has('GPIO');
      this.gpioPins = [];
      if (this.hasGpio) {
        await this._send('GPIO?');
        const gl = await this._readLine('GPIO', 4000, 1024).catch(() => '');
        const rest = gl.slice(4).trim();
        if (rest) {
          this.gpioPins = rest.split(/\s+/).map((item) => {
            const [p, s] = item.split(':');
            return { pin: Number(p), state: s || 'Z' };
          });
        }
      }

      this.currentFreq = null;
      this.currentBw = null;
      this.currentGain = null;
    }

    async setGpio(pin, state) {
      if (!this.connected || !this.hasGpio) throw new Error('Bu firmware GPIO kontrolünü desteklemiyor.');
      if (!['Z', '0', '1'].includes(state)) throw new Error('Geçersiz GPIO durumu.');
      await this._send(`GPIO ${pin} ${state}`);
      const resp = await this._readLine('', 3000, 256);
      if (resp !== `OK GPIO ${pin} ${state}`) {
        throw new Error(resp.startsWith('ERR ') ? resp : `Beklenmeyen GPIO yanıtı: ${resp}`);
      }
      const entry = this.gpioPins.find((g) => g.pin === pin);
      if (entry) entry.state = state;
      return entry;
    }

    canUseSpec() {
      return !!(this.specInfo && this.specInfo.transports?.includes(this.transport));
    }

    getSpecProfiles(rate) {
      if (!this.specInfo) return [];
      return this.specInfo.profiles.filter((p) => p[0] === rate);
    }

    async configure({ frequency, bandwidth = 0, gainMode = 'HARDWARE', gainIndex = 40 }) {
      const f = Math.round(frequency);
      if (this.currentFreq !== f) {
        await this._send(`FREQ ${f}`);
        await this._readLine('OK');
        this.currentFreq = f;
      }
      if (this.bandwidthRange && this.currentBw !== bandwidth) {
        await this._send(`BANDWIDTH ${bandwidth}`);
        await this._readLine('OK');
        this.currentBw = bandwidth;
      }
      const gCmd = gainMode === 'MANUAL' ? `MANUAL ${gainIndex}` : 'HARDWARE';
      if (this.currentGain !== gCmd) {
        await this._send(`GAIN ${gCmd}`);
        await this._readLine('OK');
        this.currentGain = gCmd;
      }
    }

    async captureBurst(cfg) {
      const divider = RATE_CODES.indexOf(cfg.rate);
      if (divider < 0) throw new Error('Geçersiz örnekleme hızı');
      const t0 = performance.now();
      await this.configure(cfg);

      let n = Math.max(cfg.fft, this.captureSamples ?? this.maxSamples);
      for (let attempt = 0; attempt < 4; attempt++) {
        await this._send(`CAP${cfg.bits * 2} ${n} ${divider}`);
        try {
          const hdr = await this._readLine();
          if (hdr.startsWith('ERR ')) throw new Error(hdr);
          const m = /^DATA (\d+) ([0-9a-fA-F]{1,8}) (\d+)$/.exec(hdr);
          if (!m || Number(m[1]) !== n) throw Object.assign(new Error('Bozuk veri başlığı'), { code: 'CORRUPT' });
          const byteLen = Math.ceil((n * cfg.bits * 2) / 8);
          const bytes = await this._read(byteLen, 5000);
          if (crc32(bytes) !== parseInt(m[2], 16)) {
            throw Object.assign(new Error('CRC uyuşmazlığı'), { code: 'CORRUPT' });
          }
          const iq = decodeIQ(bytes, n, cfg.bits);
          const spectrum = computePowerSpectrum(iq, cfg.fft, cfg.windowType, cfg.suppressDc);
          const clipped = clippedRatio(iq, cfg.bits);
          this.lastIq = { iq, frequency: cfg.frequency, rate: cfg.rate, bits: cfg.bits };
          this.totalFrames++;
          this.captureSamples = n;
          return {
            spectrum,
            iq,
            clipped,
            samples: n,
            captureUs: Number(m[3]),
            elapsedMs: performance.now() - t0,
            frequency: cfg.frequency,
            rate: cfg.rate,
          };
        } catch (e) {
          if (this.failed || !['TIMEOUT', 'CORRUPT'].includes(e.code)) throw e;
          this.crcErrors++;
          await this.synchronize();
          n = Math.max(cfg.fft, 1 << Math.ceil(Math.log2(n / 2)));
        }
      }
      throw new Error('Yakalama 4 denemede başarısız oldu.');
    }

    async streamSpec(cfg, onFrame, shouldStop) {
      const profile = this.getSpecProfiles(cfg.rate).find((p) => p[2] === cfg.fft) || this.getSpecProfiles(cfg.rate)[0];
      if (!profile) throw new Error('Bu hız/FFT için On-Chip spektrum profili yok.');
      await this.configure(cfg);
      const n = profile[2];
      const dec = new SpecStreamDecoder(n);
      const hasN = this.caps.has('SPECN');
      const hasStat = this.caps.has('SPECSTAT');
      const cmd = `SPEC 0 ${profile[3]} ${profile[4]} 1 ${profile[1]}${hasN ? ' ' + n : ''}${hasN && hasStat ? ' 1' : ''}`;
      await this._send(cmd);
      await this._readLine('SPEC ');

      let stopping = false;
      let ended = false;
      try {
        while (!ended) {
          if (!stopping && shouldStop()) {
            stopping = true;
            await this._send('');
          }
          const chunk = await this._read(Math.max(1, Math.min(this.queued || 1, 8192)), 4000);
          const events = dec.feed(chunk);
          this.crcErrors = dec.crcErrors;
          for (const ev of events) {
            if (ev.type === 'end') {
              ended = true;
              break;
            }
            if (ev.type === 'frame') {
              this.totalFrames++;
              const sp = ev.db;
              if (cfg.suppressDc && sp.length >= 8) {
                const h = sp.length >> 1;
                const avg = 0.5 * (sp[h - 2] + sp[h + 2]);
                sp[h - 1] = 0.5 * (sp[h - 2] + avg);
                sp[h] = avg;
                sp[h + 1] = 0.5 * (sp[h + 2] + avg);
              }
              onFrame({
                spectrum: sp,
                iq: null,
                clipped: 0,
                samples: n,
                frequency: cfg.frequency,
                rate: cfg.rate,
              });
            }
          }
        }
      } finally {
        if (!ended && !this.failed && this.writer) {
          try {
            await this._send('');
            const deadline = performance.now() + 1500;
            while (!ended && performance.now() < deadline) {
              const c = await this._read(Math.max(1, Math.min(this.queued || 1, 4096)), 500);
              ended = dec.feed(c).some((e) => e.type === 'end');
            }
          } catch {}
        }
      }
    }

    async switchBaud(newBaud) {
      if (!this.port || this.transport !== 'UART' || newBaud === this.baudRate) return;
      const port = this.port;
      await this.synchronize();
      await this._send(`BAUD ${newBaud}`);
      await this._readLine().catch(() => {});
      await this._closePort();
      await this._openPort(port, newBaud);
      await this._releaseSignals(false);
      await this.synchronize();
      await this._negotiate();
    }

    async disconnect() {
      this.connected = false;
      if (this.writer && this.reader && !this.failed) {
        try {
          await this._send('RELEASE');
          await this._readLine('OK', 500);
        } catch {}
      }
      await this._closePort();
    }

    getInfo() {
      return {
        identity: this.identity,
        family: this.family,
        deviceName: this.deviceName,
        transport: this.transport,
        baudRate: this.baudRate,
        version: this.version,
        tuneRange: this.tuneRange,
        gainRange: this.gainRange,
        bandwidthRange: this.bandwidthRange,
        rates: this.rates,
        bits: this.bits,
        canSpec: this.canUseSpec(),
        specProfiles: this.specInfo?.profiles || [],
        hasGpio: this.hasGpio,
        gpioPins: this.gpioPins.map((g) => ({ ...g })),
      };
    }
  }

  global.EspSdrEngine = EspSdrEngine;
})(window);
