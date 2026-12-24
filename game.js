/* ==========================================================================
   GONDOLA ARCHIMEDES — Core Game Engine, Physics, Rendering, Audio & Levels
   Pure Vanilla JavaScript + HTML5 Canvas (No External Dependencies)
   ========================================================================== */

(() => {
  'use strict';

  // ------------------------------------------------------------------------
  // CONSTANTS & CONFIGURATION
  // ------------------------------------------------------------------------
  const WORLD_W = 1280;
  const WORLD_H = 720;
  const VALLEY_Y = 640;
  const GRAVITY = 560; // px/s^2 in virtual world units
  const SAVE_KEY = 'gondola_archimedes_save_v1';

  const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const hypot = (dx, dy) => Math.hypot(dx, dy);

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  // ------------------------------------------------------------------------
  // PERSISTENT SAVE & SETTINGS SYSTEM
  // ------------------------------------------------------------------------
  const defaultSave = () => ({
    unlockedLevel: 1,
    stars: {},
    bestTimes: {},
    settings: {
      soundEnabled: true,
      sfxVolume: 0.75,
      windAmbience: true,
      screenShake: true
    }
  });

  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return defaultSave();
      const parsed = JSON.parse(raw);
      const base = defaultSave();
      return {
        unlockedLevel: clamp(Number(parsed.unlockedLevel) || 1, 1, 10),
        stars: parsed.stars || {},
        bestTimes: parsed.bestTimes || {},
        settings: { ...base.settings, ...(parsed.settings || {}) }
      };
    } catch {
      return defaultSave();
    }
  }

  function writeSave(data) {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    } catch {
      // Ignore storage quota / privacy mode errors cleanly
    }
  }

  let saveData = loadSave();

  // ------------------------------------------------------------------------
  // WEB AUDIO PROCEDURAL SOUND ENGINE
  // ------------------------------------------------------------------------
  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.unlocked = false;
      this.windGain = null;
      this.windFilter = null;
      this.mechCooldown = 0;
      this.cableCooldown = 0;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this._setupWindAmbience();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      this.unlocked = true;
    }

    _setupWindAmbience() {
      if (!this.ctx) return;
      const sampleRate = this.ctx.sampleRate;
      const bufferSize = sampleRate * 2;
      const buffer = this.ctx.createBuffer(1, bufferSize, sampleRate);
      const data = buffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2) * 0.35;
      }

      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;

      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 260;
      this.windFilter.Q.value = 1.6;

      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0;

      noise.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.ctx.destination);
      noise.start();
    }

    updateAmbience(windStrength, isPlaying) {
      if (!this.ctx || !this.windGain || !this.windFilter) return;
      const enabled = saveData.settings.soundEnabled && saveData.settings.windAmbience && isPlaying;
      const targetGain = enabled ? (0.015 + (windStrength / 100) * 0.11) * saveData.settings.sfxVolume : 0;
      const targetFreq = 190 + (windStrength / 100) * 520;
      const now = this.ctx.currentTime;
      this.windGain.gain.setTargetAtTime(targetGain, now, 0.15);
      this.windFilter.frequency.setTargetAtTime(targetFreq, now, 0.2);
    }

    _canPlay() {
      return this.ctx && this.ctx.state === 'running' && saveData.settings.soundEnabled;
    }

    _vol(base) {
      return base * saveData.settings.sfxVolume;
    }

    playClick() {
      if (!this._canPlay()) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.055);
      gain.gain.setValueAtTime(this._vol(0.16), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.065);
    }

    playMechTick(speedNorm) {
      if (!this._canPlay() || this.mechCooldown > 0) return;
      this.mechCooldown = clamp(0.16 - speedNorm * 0.07, 0.065, 0.18);
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(115 + speedNorm * 65, now);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.045);
      gain.gain.setValueAtTime(this._vol(0.045), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.055);
    }

    playCableHum(speedNorm) {
      if (!this._canPlay() || this.cableCooldown > 0) return;
      this.cableCooldown = 0.22;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(160 + speedNorm * 80, now);
      osc.frequency.linearRampToValueAtTime(185 + speedNorm * 85, now + 0.14);
      gain.gain.setValueAtTime(this._vol(0.035), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.17);
    }

    playWaterBloop(pitch = 420) {
      if (!this._canPlay()) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(pitch * 0.75, now);
      osc.frequency.exponentialRampToValueAtTime(pitch * 1.45, now + 0.11);
      gain.gain.setValueAtTime(this._vol(0.15), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.14);
    }

    playDeliverChime() {
      if (!this._canPlay()) return;
      const now = this.ctx.currentTime;
      [523.25, 659.25].forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.06);
        gain.gain.setValueAtTime(this._vol(0.16), now + idx * 0.06);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.22);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now + idx * 0.06);
        osc.stop(now + idx * 0.06 + 0.24);
      });
    }

    playSplashLoss() {
      if (!this._canPlay()) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(80, now + 0.2);
      gain.gain.setValueAtTime(this._vol(0.11), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.23);
    }

    playVictory() {
      if (!this._canPlay()) return;
      const now = this.ctx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        const t = now + i * 0.1;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(this._vol(0.2), t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.48);
      });
    }

    playFail() {
      if (!this._canPlay()) return;
      const now = this.ctx.currentTime;
      const notes = [330, 277.18, 220];
      notes.forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sawtooth';
        const t = now + i * 0.14;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(this._vol(0.13), t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.35);
      });
    }

    stepCooldowns(dt) {
      if (this.mechCooldown > 0) this.mechCooldown -= dt;
      if (this.cableCooldown > 0) this.cableCooldown -= dt;
    }
  }

  const audio = new AudioEngine();

  // ------------------------------------------------------------------------
  // LEVEL DEFINITIONS (10 PLAYABLE, HAND-CRAFTED MECHANICAL PUZZLES)
  // ------------------------------------------------------------------------
  const LEVELS = [
    // LEVEL 1: First Rotation
    {
      id: 1,
      title: 'First Rotation',
      hint: 'Rotate Screw Pump #1 Clockwise (D / Right button / Space) to lift water into the cistern.',
      targetWater: 4,
      supply: 7,
      parTime3: 32,
      parTime2: 50,
      wind: { baseStrength: 6, maxStrength: 14, gustPeriod: 16, gustStrength: 18 },
      reservoirs: [
        { id: 'res1', x: 110, y: 475, w: 155, h: 90, outletX: 270, outletY: 515 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Upper Cistern', x: 900, y: 295, w: 170, h: 110, target: 4 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Screw Pump #1',
          x1: 285, y1: 525, x2: 675, y2: 280,
          radius: 25, spiralTurns: 6, correctDir: 1, speedScale: 1.05,
          selectable: true
        }
      ],
      gears: [],
      cables: [],
      winches: [],
      diverters: [],
      platforms: [
        { x1: 660, y1: 302, x2: 910, y2: 338, thickness: 14, style: 'wood' }
      ]
    },

    // LEVEL 2: Water Transportation
    {
      id: 2,
      title: 'Water Transportation',
      hint: 'Two pumps in series! Pump #1 lifts Clockwise (CW), while Pump #2 has a reverse helix (CCW / Left).',
      targetWater: 5,
      supply: 9,
      parTime3: 45,
      parTime2: 70,
      wind: { baseStrength: 10, maxStrength: 20, gustPeriod: 14, gustStrength: 24 },
      reservoirs: [
        { id: 'res1', x: 75, y: 485, w: 140, h: 85, outletX: 220, outletY: 522 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Summit Cistern', x: 1045, y: 215, w: 155, h: 105, target: 5 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Lower Pump #1',
          x1: 235, y1: 530, x2: 470, y2: 345,
          radius: 23, spiralTurns: 5, correctDir: 1, speedScale: 1.15,
          selectable: true
        },
        {
          id: 'p2', name: 'Upper Pump #2',
          x1: 680, y1: 405, x2: 925, y2: 205,
          radius: 24, spiralTurns: 5, correctDir: -1, speedScale: 0.95,
          selectable: true
        }
      ],
      gears: [],
      cables: [],
      winches: [],
      diverters: [],
      platforms: [
        { x1: 455, y1: 368, x2: 675, y2: 400, thickness: 14, style: 'wood' },
        { x1: 912, y1: 226, x2: 1055, y2: 248, thickness: 14, style: 'iron' }
      ]
    },

    // LEVEL 3: Gear Connection
    {
      id: 3,
      title: 'Gear Connection',
      hint: 'Meshed gears spin in opposite directions! Drive Gear A Counter-Clockwise (Left) so Gear B spins Pump #1 Clockwise.',
      targetWater: 5,
      supply: 9,
      parTime3: 44,
      parTime2: 68,
      wind: { baseStrength: 12, maxStrength: 22, gustPeriod: 15, gustStrength: 25 },
      reservoirs: [
        { id: 'res1', x: 90, y: 480, w: 145, h: 88, outletX: 240, outletY: 518 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Upper Cistern', x: 895, y: 285, w: 165, h: 110, target: 5 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Geared Pump #1',
          x1: 255, y1: 528, x2: 645, y2: 270,
          radius: 24, spiralTurns: 6, correctDir: 1, speedScale: 1.45,
          selectable: false, drivenByGearId: 'g2'
        }
      ],
      gears: [
        {
          id: 'g1', name: 'Drive Gear A',
          x: 335, y: 270, radius: 34, teeth: 10,
          isDriver: true, selectable: true, connectedTo: ['g2'], inertia: 1.0
        },
        {
          id: 'g2', name: 'Driven Gear B',
          x: 429, y: 270, radius: 60, teeth: 18,
          isDriver: false, selectable: false, connectedTo: ['g1'],
          drivesPumpId: 'p1', inertia: 1.5
        }
      ],
      cables: [],
      winches: [],
      diverters: [],
      platforms: [
        { x1: 632, y1: 292, x2: 905, y2: 325, thickness: 14, style: 'iron' }
      ]
    },

    // LEVEL 4: Cable Transportation
    {
      id: 4,
      title: 'Cable Transportation',
      hint: 'Lift water into the Gondola bucket with Pump #1, then spin the Cable Drive Gear CW to ferry it across and CCW to return!',
      targetWater: 5,
      supply: 10,
      parTime3: 55,
      parTime2: 85,
      wind: { baseStrength: 14, maxStrength: 26, gustPeriod: 13, gustStrength: 30 },
      reservoirs: [
        { id: 'res1', x: 65, y: 490, w: 135, h: 85, outletX: 205, outletY: 528 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Cliff Cistern', x: 1045, y: 295, w: 155, h: 110, target: 5 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Loading Pump #1',
          x1: 218, y1: 536, x2: 430, y2: 315,
          radius: 22, spiralTurns: 5, correctDir: 1, speedScale: 1.15,
          selectable: true
        }
      ],
      gears: [
        {
          id: 'gCable', name: 'Cable Drive Gear',
          x: 458, y: 235, radius: 36, teeth: 12,
          isDriver: true, selectable: true, connectedTo: [],
          drivesCableId: 'c1', inertia: 1.1
        }
      ],
      cables: [
        {
          id: 'c1', name: 'Chasm Gondola',
          x1: 500, y1: 318, x2: 955, y2: 245,
          sheaveR: 25, capacity: 2, windSensitivity: 0.75,
          drivenByGearId: 'gCable', speedScale: 1.15
        }
      ],
      winches: [],
      diverters: [],
      platforms: [
        { x1: 420, y1: 336, x2: 505, y2: 356, thickness: 12, style: 'wood' },
        { x1: 905, y1: 310, x2: 1055, y2: 338, thickness: 14, style: 'iron' }
      ]
    },

    // LEVEL 5: Wind Challenge
    {
      id: 5,
      title: 'Wind Challenge',
      hint: 'Shifting alpine crosswinds sway the long cable! Pause the Gondola during orange/red wind gusts to keep parcels aboard.',
      targetWater: 6,
      supply: 13,
      parTime3: 68,
      parTime2: 105,
      wind: { baseStrength: 22, maxStrength: 68, gustPeriod: 9.5, gustStrength: 74 },
      reservoirs: [
        { id: 'res1', x: 60, y: 490, w: 130, h: 85, outletX: 195, outletY: 528 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Ridge Cistern', x: 1070, y: 285, w: 145, h: 105, target: 6 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Loading Pump #1',
          x1: 208, y1: 536, x2: 390, y2: 335,
          radius: 22, spiralTurns: 5, correctDir: 1, speedScale: 1.2,
          selectable: true
        }
      ],
      gears: [
        {
          id: 'gCable', name: 'Gondola Drive Gear',
          x: 412, y: 250, radius: 36, teeth: 12,
          isDriver: true, selectable: true, connectedTo: [],
          drivesCableId: 'c1', inertia: 1.1
        }
      ],
      cables: [
        {
          id: 'c1', name: 'Windy Gorge Cable',
          x1: 445, y1: 338, x2: 1005, y2: 235,
          sheaveR: 26, capacity: 2, windSensitivity: 1.38,
          drivenByGearId: 'gCable', speedScale: 1.2
        }
      ],
      winches: [],
      diverters: [],
      platforms: [
        { x1: 378, y1: 356, x2: 455, y2: 374, thickness: 12, style: 'wood' },
        { x1: 950, y1: 300, x2: 1080, y2: 325, thickness: 14, style: 'iron' }
      ]
    },

    // LEVEL 6: Multiple Pumps
    {
      id: 6,
      title: 'Multiple Pumps',
      hint: 'Operate 3 pumps in sequence! Drive Gear A spins Pump #2 via Gear B, and Pump #3 turns CCW.',
      targetWater: 6,
      supply: 13,
      parTime3: 65,
      parTime2: 100,
      wind: { baseStrength: 16, maxStrength: 36, gustPeriod: 12, gustStrength: 42 },
      reservoirs: [
        { id: 'res1', x: 55, y: 495, w: 120, h: 80, outletX: 180, outletY: 532 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Peak Cistern', x: 1095, y: 185, w: 130, h: 100, target: 6 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Pump #1 (Fast)',
          x1: 192, y1: 540, x2: 392, y2: 382,
          radius: 21, spiralTurns: 5, correctDir: 1, speedScale: 1.3,
          selectable: true
        },
        {
          id: 'p2', name: 'Pump #2 (Geared)',
          x1: 530, y1: 428, x2: 745, y2: 278,
          radius: 22, spiralTurns: 5, correctDir: 1, speedScale: 1.45,
          selectable: false, drivenByGearId: 'g2'
        },
        {
          id: 'p3', name: 'Pump #3 (Reverse)',
          x1: 868, y1: 328, x2: 1045, y2: 175,
          radius: 22, spiralTurns: 5, correctDir: -1, speedScale: 1.1,
          selectable: true
        }
      ],
      gears: [
        {
          id: 'g1', name: 'Drive Gear A',
          x: 560, y: 215, radius: 30, teeth: 10,
          isDriver: true, selectable: true, connectedTo: ['g2'], inertia: 1.0
        },
        {
          id: 'g2', name: 'Driven Gear B',
          x: 636, y: 215, radius: 46, teeth: 15,
          isDriver: false, selectable: false, connectedTo: ['g1'],
          drivesPumpId: 'p2', inertia: 1.4
        }
      ],
      cables: [],
      winches: [],
      diverters: [],
      platforms: [
        { x1: 380, y1: 403, x2: 525, y2: 423, thickness: 13, style: 'wood' },
        { x1: 732, y1: 300, x2: 862, y2: 322, thickness: 13, style: 'iron' },
        { x1: 1034, y1: 198, x2: 1105, y2: 216, thickness: 12, style: 'wood' }
      ]
    },

    // LEVEL 7: Momentum Transfer
    {
      id: 7,
      title: 'Momentum Transfer',
      hint: 'Gear A spins Clutch Gear B into the heavy Flywheel (Gear C). Use Space on Clutch B to engage/disengage and let flywheel momentum glide the gondola!',
      targetWater: 6,
      supply: 12,
      parTime3: 75,
      parTime2: 115,
      wind: { baseStrength: 18, maxStrength: 42, gustPeriod: 11, gustStrength: 48 },
      reservoirs: [
        { id: 'res1', x: 60, y: 495, w: 125, h: 80, outletX: 190, outletY: 532 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Forge Cistern', x: 1055, y: 280, w: 150, h: 105, target: 6 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Loading Pump #1',
          x1: 202, y1: 538, x2: 408, y2: 335,
          radius: 22, spiralTurns: 5, correctDir: 1, speedScale: 1.2,
          selectable: true
        }
      ],
      gears: [
        {
          id: 'g1', name: 'Pinion Gear A',
          x: 345, y: 190, radius: 28, teeth: 9,
          isDriver: true, selectable: true, connectedTo: ['g2'], inertia: 0.9
        },
        {
          id: 'g2', name: 'Clutch Idler B',
          x: 415, y: 190, radius: 42, teeth: 14,
          isDriver: false, isClutch: true, engaged: true, selectable: true,
          connectedTo: ['g1', 'g3'], inertia: 1.3
        },
        {
          id: 'g3', name: 'Heavy Flywheel C',
          x: 527, y: 190, radius: 70, teeth: 22,
          isDriver: false, selectable: false, connectedTo: ['g2'],
          drivesCableId: 'c1', inertia: 4.5
        }
      ],
      cables: [
        {
          id: 'c1', name: 'Flywheel Gondola',
          x1: 472, y1: 340, x2: 990, y2: 225,
          sheaveR: 26, capacity: 2, windSensitivity: 1.0,
          drivenByGearId: 'g3', speedScale: 1.85
        }
      ],
      winches: [],
      diverters: [],
      platforms: [
        { x1: 398, y1: 356, x2: 478, y2: 374, thickness: 12, style: 'wood' },
        { x1: 938, y1: 292, x2: 1065, y2: 318, thickness: 14, style: 'iron' }
      ]
    },

    // LEVEL 8: Mountain Storm
    {
      id: 8,
      title: 'Mountain Storm',
      hint: 'Severe storm! Use the Tension Winch (A/D) to keep Cable Tension inside the green band and halt the gondola during violent red gusts.',
      targetWater: 7,
      supply: 15,
      parTime3: 85,
      parTime2: 130,
      wind: { baseStrength: 34, maxStrength: 92, gustPeriod: 8.5, gustStrength: 95 },
      reservoirs: [
        { id: 'res1', x: 55, y: 495, w: 120, h: 80, outletX: 180, outletY: 532 }
      ],
      cisterns: [
        { id: 'cis1', label: 'Stormwatch Cistern', x: 1110, y: 190, w: 125, h: 100, target: 7 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Lower Pump #1',
          x1: 192, y1: 540, x2: 375, y2: 345,
          radius: 21, spiralTurns: 5, correctDir: 1, speedScale: 1.25,
          selectable: true
        },
        {
          id: 'p2', name: 'Summit Pump #2',
          x1: 938, y1: 348, x2: 1078, y2: 195,
          radius: 21, spiralTurns: 5, correctDir: -1, speedScale: 1.25,
          selectable: true
        }
      ],
      gears: [
        {
          id: 'gCable', name: 'Storm Gondola Gear',
          x: 405, y: 262, radius: 34, teeth: 11,
          isDriver: true, selectable: true, connectedTo: [],
          drivesCableId: 'c1', inertia: 1.1
        }
      ],
      cables: [
        {
          id: 'c1', name: 'Storm Chasm Cable',
          x1: 435, y1: 345, x2: 880, y2: 260,
          sheaveR: 25, capacity: 3, windSensitivity: 1.25,
          hasWinch: true, drivenByGearId: 'gCable', speedScale: 1.25
        }
      ],
      winches: [
        { id: 'w1', name: 'Tension Winch #1', x: 655, y: 175, cableId: 'c1' }
      ],
      diverters: [],
      platforms: [
        { x1: 364, y1: 366, x2: 445, y2: 382, thickness: 12, style: 'wood' },
        { x1: 830, y1: 322, x2: 932, y2: 344, thickness: 13, style: 'iron' },
        { x1: 1068, y1: 216, x2: 1122, y2: 230, thickness: 12, style: 'wood' }
      ]
    },

    // LEVEL 9: Double Cistern
    {
      id: 9,
      title: 'Double Cistern',
      hint: 'Fill BOTH West (4) and East (4) Cisterns! Flip the Diverter Gate (A/D or Space) to route water Left via Gondola or Right via Pump #2.',
      targetWater: 8,
      supply: 18,
      parTime3: 90,
      parTime2: 140,
      wind: { baseStrength: 18, maxStrength: 46, gustPeriod: 11, gustStrength: 52 },
      reservoirs: [
        { id: 'res1', x: 545, y: 500, w: 150, h: 80, outletX: 700, outletY: 536 }
      ],
      cisterns: [
        { id: 'cisW', label: 'West Cistern', x: 55, y: 275, w: 130, h: 100, target: 4 },
        { id: 'cisE', label: 'East Cistern', x: 1055, y: 210, w: 145, h: 100, target: 4 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Central Lift Pump',
          x1: 712, y1: 542, x2: 635, y2: 260,
          radius: 23, spiralTurns: 6, correctDir: 1, speedScale: 1.28,
          selectable: true
        },
        {
          id: 'p2', name: 'East Summit Pump',
          x1: 745, y1: 350, x2: 968, y2: 205,
          radius: 22, spiralTurns: 5, correctDir: 1, speedScale: 1.2,
          selectable: true
        }
      ],
      gears: [
        {
          id: 'gCable', name: 'West Gondola Gear',
          x: 565, y: 210, radius: 32, teeth: 10,
          isDriver: true, selectable: true, connectedTo: [],
          drivesCableId: 'c1', inertia: 1.1
        }
      ],
      cables: [
        {
          id: 'c1', name: 'West Span Gondola',
          x1: 538, y1: 295, x2: 220, y2: 222,
          sheaveR: 24, capacity: 2, windSensitivity: 1.15,
          drivenByGearId: 'gCable', speedScale: 1.2
        }
      ],
      winches: [],
      diverters: [
        {
          id: 'div1', name: 'Summit Diverter',
          x: 627, y: 300, length: 82,
          angleLeft: 2.68, angleRight: 0.42, state: 'left',
          selectable: true
        }
      ],
      platforms: [
        { x1: 572, y1: 325, x2: 530, y2: 336, thickness: 12, style: 'wood' },
        { x1: 685, y1: 326, x2: 742, y2: 344, thickness: 12, style: 'wood' },
        { x1: 255, y1: 288, x2: 175, y2: 314, thickness: 14, style: 'iron' },
        { x1: 956, y1: 226, x2: 1065, y2: 246, thickness: 14, style: 'iron' }
      ]
    },

    // LEVEL 10: Archimedes Master
    {
      id: 10,
      title: 'Archimedes Master',
      hint: 'Master Challenge! Geared Pump #1 feeds the Storm Gondola (watch Tension Winch!). Flip the East Diverter to fill both Lower & Summit Cisterns (5 each).',
      targetWater: 10,
      supply: 22,
      parTime3: 115,
      parTime2: 175,
      wind: { baseStrength: 28, maxStrength: 94, gustPeriod: 8.8, gustStrength: 96 },
      reservoirs: [
        { id: 'res1', x: 55, y: 505, w: 125, h: 80, outletX: 185, outletY: 542 }
      ],
      cisterns: [
        { id: 'cisL', label: 'Lower Cistern', x: 1020, y: 425, w: 135, h: 95, target: 5 },
        { id: 'cisH', label: 'Summit Cistern', x: 1110, y: 165, w: 125, h: 95, target: 5 }
      ],
      pumps: [
        {
          id: 'p1', name: 'Geared Pump #1',
          x1: 196, y1: 545, x2: 385, y2: 352,
          radius: 22, spiralTurns: 5, correctDir: 1, speedScale: 1.5,
          selectable: false, drivenByGearId: 'g2'
        },
        {
          id: 'p2', name: 'Summit Pump #2',
          x1: 995, y1: 398, x2: 1085, y2: 175,
          radius: 21, spiralTurns: 5, correctDir: -1, speedScale: 1.25,
          selectable: true
        }
      ],
      gears: [
        {
          id: 'g1', name: 'Pump Drive Gear A',
          x: 238, y: 295, radius: 28, teeth: 9,
          isDriver: true, selectable: true, connectedTo: ['g2'], inertia: 1.0
        },
        {
          id: 'g2', name: 'Pump Gear B',
          x: 313, y: 295, radius: 47, teeth: 15,
          isDriver: false, selectable: false, connectedTo: ['g1'],
          drivesPumpId: 'p1', inertia: 0.85
        },
        {
          id: 'gCable', name: 'Gondola Drive Gear',
          x: 420, y: 262, radius: 34, teeth: 11,
          isDriver: true, selectable: true, connectedTo: [],
          drivesCableId: 'c1', inertia: 1.15
        }
      ],
      cables: [
        {
          id: 'c1', name: 'Abyss Gondola',
          x1: 445, y1: 355, x2: 815, y2: 255,
          sheaveR: 25, capacity: 3, windSensitivity: 1.22,
          hasWinch: true, drivenByGearId: 'gCable', speedScale: 1.25
        }
      ],
      winches: [
        { id: 'w1', name: 'Tension Winch', x: 630, y: 170, cableId: 'c1' }
      ],
      diverters: [
        {
          id: 'div1', name: 'East Diverter',
          x: 880, y: 368, length: 50,
          angleLeft: 1.92, angleRight: 0.34, state: 'left',
          selectable: true
        }
      ],
      platforms: [
        { x1: 374, y1: 372, x2: 454, y2: 390, thickness: 12, style: 'wood' },
        { x1: 765, y1: 318, x2: 854, y2: 337, thickness: 13, style: 'iron' },
        { x1: 790, y1: 416, x2: 1030, y2: 462, thickness: 13, style: 'wood' },
        { x1: 928, y1: 386, x2: 988, y2: 396, thickness: 12, style: 'wood' },
        { x1: 1075, y1: 196, x2: 1120, y2: 208, thickness: 12, style: 'iron' }
      ]
    }
  ];

  // ------------------------------------------------------------------------
  // DOM REFERENCES
  // ------------------------------------------------------------------------
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');

  const ui = {
    hud: document.getElementById('hud'),
    hudLevelNum: document.getElementById('hudLevelNum'),
    hudLevelName: document.getElementById('hudLevelName'),
    hudDelivered: document.getElementById('hudDelivered'),
    hudTarget: document.getElementById('hudTarget'),
    hudSupply: document.getElementById('hudSupply'),
    hudTimer: document.getElementById('hudTimer'),
    windBadge: document.getElementById('windBadge'),
    hudWindArrow: document.getElementById('hudWindArrow'),
    hudWindDirLabel: document.getElementById('hudWindDirLabel'),
    hudWindMeter: document.getElementById('hudWindMeter'),
    hudWindValue: document.getElementById('hudWindValue'),
    tensionBadge: document.getElementById('tensionBadge'),
    hudTensionMeter: document.getElementById('hudTensionMeter'),
    hudTensionValue: document.getElementById('hudTensionValue'),
    btnHudSound: document.getElementById('btnHudSound'),
    btnHudPause: document.getElementById('btnHudPause'),

    levelHintToast: document.getElementById('levelHintToast'),
    levelHintText: document.getElementById('levelHintText'),
    btnDismissHint: document.getElementById('btnDismissHint'),

    controlsPanel: document.getElementById('controlsPanel'),
    btnPrevMachine: document.getElementById('btnPrevMachine'),
    btnNextMachine: document.getElementById('btnNextMachine'),
    selectedMachineName: document.getElementById('selectedMachineName'),
    selectedMachineState: document.getElementById('selectedMachineState'),
    btnRotateLeft: document.getElementById('btnRotateLeft'),
    btnStartStop: document.getElementById('btnStartStop'),
    startStopGlyph: document.getElementById('startStopGlyph'),
    startStopCaption: document.getElementById('startStopCaption'),
    btnRotateRight: document.getElementById('btnRotateRight'),
    btnZoomOut: document.getElementById('btnZoomOut'),
    btnZoomReset: document.getElementById('btnZoomReset'),
    btnZoomIn: document.getElementById('btnZoomIn'),
    btnResetLevel: document.getElementById('btnResetLevel'),
    btnPauseBottom: document.getElementById('btnPauseBottom'),

    mainMenu: document.getElementById('mainMenu'),
    btnPlay: document.getElementById('btnPlay'),
    btnPlayLabel: document.getElementById('btnPlayLabel'),
    btnLevelSelect: document.getElementById('btnLevelSelect'),
    btnHowToPlay: document.getElementById('btnHowToPlay'),
    btnSettings: document.getElementById('btnSettings'),
    btnMenuSound: document.getElementById('btnMenuSound'),
    menuSoundIcon: document.getElementById('menuSoundIcon'),
    menuSoundText: document.getElementById('menuSoundText'),
    menuProgressSummary: document.getElementById('menuProgressSummary'),

    levelSelectModal: document.getElementById('levelSelectModal'),
    levelGrid: document.getElementById('levelGrid'),
    btnCloseLevels: document.getElementById('btnCloseLevels'),

    howToPlayModal: document.getElementById('howToPlayModal'),
    btnCloseHowTo: document.getElementById('btnCloseHowTo'),
    btnManualOk: document.getElementById('btnManualOk'),

    settingsModal: document.getElementById('settingsModal'),
    btnCloseSettings: document.getElementById('btnCloseSettings'),
    optSound: document.getElementById('optSound'),
    optSfxVol: document.getElementById('optSfxVol'),
    optAmbience: document.getElementById('optAmbience'),
    optShake: document.getElementById('optShake'),
    btnResetSave: document.getElementById('btnResetSave'),
    btnSettingsDone: document.getElementById('btnSettingsDone'),

    pauseModal: document.getElementById('pauseModal'),
    pauseLevelInfo: document.getElementById('pauseLevelInfo'),
    btnResume: document.getElementById('btnResume'),
    btnPauseRestart: document.getElementById('btnPauseRestart'),
    btnPauseSettings: document.getElementById('btnPauseSettings'),
    btnPauseMenu: document.getElementById('btnPauseMenu'),

    victoryModal: document.getElementById('victoryModal'),
    victoryStars: document.getElementById('victoryStars'),
    statDelivered: document.getElementById('statDelivered'),
    statEfficiency: document.getElementById('statEfficiency'),
    statTime: document.getElementById('statTime'),
    btnNextLevel: document.getElementById('btnNextLevel'),
    btnReplay: document.getElementById('btnReplay'),
    btnVictoryMenu: document.getElementById('btnVictoryMenu'),

    failModal: document.getElementById('failModal'),
    failReason: document.getElementById('failReason'),
    failDelivered: document.getElementById('failDelivered'),
    failLost: document.getElementById('failLost'),
    btnRetry: document.getElementById('btnRetry'),
    btnFailMenu: document.getElementById('btnFailMenu')
  };

  // ------------------------------------------------------------------------
  // GAME STATE & CAMERA
  // ------------------------------------------------------------------------
  const game = {
    screen: 'menu', // 'menu' | 'playing' | 'paused' | 'victory' | 'fail'
    currentLevelIdx: 0,
    level: null,
    elapsed: 0,
    delivered: 0,
    lost: 0,
    attempts: 1,
    selectedId: null,

    // Entities (cloned & hydrated per level)
    reservoirs: [],
    cisterns: [],
    pumps: [],
    gears: [],
    cables: [],
    winches: [],
    diverters: [],
    platforms: [],
    parcels: [],
    particles: [],
    snowflakes: [],
    windStreaks: [],

    // Environment & Wind
    wind: {
      dir: 1,
      strength: 12,
      targetStrength: 12,
      phase: 0,
      gustTimer: 8,
      isGusting: false
    },
    shakeMag: 0,
    waterWavePhase: 0,

    // Camera (world -> screen transform)
    camera: {
      zoom: 1,
      panX: 0,
      panY: 0,
      baseScale: 1,
      offsetX: 0,
      offsetY: 0
    },

    // Live input state
    input: {
      holdLeft: false,
      holdRight: false,
      dragActive: false,
      dragMode: null, // 'rotate' | 'pan'
      dragStartAngle: 0,
      dragLastAngle: 0,
      dragLastX: 0,
      dragLastY: 0,
      manualSpinPulse: 0,
      pinchDist: 0
    }
  };

  // Initialize decorative snowfall & wind streaks
  function initWeatherParticles() {
    game.snowflakes = [];
    for (let i = 0; i < 110; i++) {
      game.snowflakes.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        r: 1.2 + Math.random() * 2.6,
        vy: 24 + Math.random() * 44,
        drift: Math.random() * Math.PI * 2,
        alpha: 0.35 + Math.random() * 0.55
      });
    }
    game.windStreaks = [];
    for (let i = 0; i < 14; i++) {
      game.windStreaks.push({
        x: Math.random() * WORLD_W,
        y: 80 + Math.random() * 440,
        len: 70 + Math.random() * 110,
        speed: 220 + Math.random() * 240,
        alpha: 0.08 + Math.random() * 0.16
      });
    }
  }

  initWeatherParticles();

  // ------------------------------------------------------------------------
  // CANVAS RESIZING & CAMERA TRANSFORM
  // ------------------------------------------------------------------------
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    updateCameraLayout();
  }

  function updateCameraLayout() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const topMargin = game.screen === 'menu' ? 10 : (vw <= 820 ? 84 : 62);
    const botMargin = game.screen === 'menu' ? 10 : (vw <= 820 ? 114 : 76);
    const availW = Math.max(200, vw - 16);
    const availH = Math.max(200, vh - topMargin - botMargin);

    const scale = Math.min(availW / WORLD_W, availH / WORLD_H);
    game.camera.baseScale = scale;
    const effectiveScale = scale * game.camera.zoom;

    const maxPanX = Math.max(0, (WORLD_W * effectiveScale - availW) * 0.5 + 80);
    const maxPanY = Math.max(0, (WORLD_H * effectiveScale - availH) * 0.5 + 60);
    game.camera.panX = clamp(game.camera.panX, -maxPanX, maxPanX);
    game.camera.panY = clamp(game.camera.panY, -maxPanY, maxPanY);

    game.camera.offsetX = (vw - WORLD_W * effectiveScale) * 0.5 + game.camera.panX;
    game.camera.offsetY = topMargin + (availH - WORLD_H * effectiveScale) * 0.5 + game.camera.panY;
  }

  function screenToWorld(sx, sy) {
    const scale = game.camera.baseScale * game.camera.zoom;
    return {
      x: (sx - game.camera.offsetX) / scale,
      y: (sy - game.camera.offsetY) / scale
    };
  }

  window.addEventListener('resize', resizeCanvas);

  // ------------------------------------------------------------------------
  // LEVEL LOADING & ENTITY HYDRATION
  // ------------------------------------------------------------------------
  function startLevel(idx, keepAttempts = false) {
    const lvl = LEVELS[clamp(idx, 0, LEVELS.length - 1)];
    game.currentLevelIdx = lvl.id - 1;
    game.level = lvl;
    game.elapsed = 0;
    game.delivered = 0;
    game.lost = 0;
    if (!keepAttempts) game.attempts = 1;
    game.parcels = [];
    game.particles = [];
    game.shakeMag = 0;
    game.camera.zoom = 1;
    game.camera.panX = 0;
    game.camera.panY = 0;

    game.reservoirs = lvl.reservoirs.map(r => ({
      ...r,
      supply: lvl.supply,
      maxSupply: lvl.supply,
      spawnTimer: 0.4
    }));

    game.cisterns = lvl.cisterns.map(c => ({
      ...c,
      delivered: 0,
      pulse: 0
    }));

    game.pumps = lvl.pumps.map(p => ({
      ...p,
      type: 'pump',
      direction: p.correctDir,
      active: false,
      omega: 0,
      phase: 0
    }));

    game.gears = lvl.gears.map(g => ({
      ...g,
      type: 'gear',
      direction: 1,
      active: false,
      omega: 0,
      targetOmega: 0,
      angle: 0,
      jammed: false
    }));

    game.cables = lvl.cables.map(c => ({
      ...c,
      type: 'cable',
      gondolaPos: 0.06,
      gondolaCarry: [],
      sheaveAngle: 0,
      sheaveOmega: 0,
      swayAngle: 0,
      swayVel: 0,
      tension: 60,
      winchOffset: 0,
      unloadCooldown: 0,
      dropWarningTimer: 0
    }));

    game.winches = (lvl.winches || []).map(w => ({
      ...w,
      type: 'winch',
      selectable: true,
      angle: 0,
      active: false,
      direction: 1
    }));

    game.diverters = (lvl.diverters || []).map(d => ({
      ...d,
      type: 'diverter',
      angle: d.state === 'left' ? d.angleLeft : d.angleRight
    }));

    game.platforms = lvl.platforms.map(pl => ({ ...pl }));

    game.wind = {
      dir: 1,
      strength: lvl.wind.baseStrength,
      targetStrength: lvl.wind.baseStrength,
      phase: 0,
      gustTimer: lvl.wind.gustPeriod * 0.75,
      isGusting: false
    };

    // Select first interactive machine automatically
    const selectables = getSelectableMachines();
    game.selectedId = selectables.length ? selectables[0].id : null;

    setScreen('playing');
    showHint(lvl.hint);
    updateControlReadout();
    updateHUD();
  }

  function getSelectableMachines() {
    return [
      ...game.pumps.filter(p => p.selectable),
      ...game.gears.filter(g => g.selectable),
      ...game.winches.filter(w => w.selectable),
      ...game.diverters.filter(d => d.selectable)
    ];
  }

  function getMachineById(id) {
    if (!id) return null;
    return (
      game.pumps.find(p => p.id === id) ||
      game.gears.find(g => g.id === id) ||
      game.winches.find(w => w.id === id) ||
      game.diverters.find(d => d.id === id) ||
      null
    );
  }

  function cycleMachine(delta) {
    const list = getSelectableMachines();
    if (!list.length) return;
    const idx = list.findIndex(m => m.id === game.selectedId);
    const nextIdx = (idx + delta + list.length) % list.length;
    game.selectedId = list[nextIdx].id;
    audio.playClick();
    updateControlReadout();
  }

  // ------------------------------------------------------------------------
  // SCREEN & MENU MANAGEMENT
  // ------------------------------------------------------------------------
  function setScreen(screenName) {
    game.screen = screenName;
    const isPlaying = screenName === 'playing';

    ui.hud.classList.toggle('hidden', !isPlaying);
    ui.controlsPanel.classList.toggle('hidden', !isPlaying);
    if (!isPlaying) ui.levelHintToast.classList.add('hidden');

    ui.mainMenu.classList.toggle('hidden', screenName !== 'menu');
    ui.pauseModal.classList.toggle('hidden', screenName !== 'paused');
    ui.victoryModal.classList.toggle('hidden', screenName !== 'victory');
    ui.failModal.classList.toggle('hidden', screenName !== 'fail');

    updateCameraLayout();
    refreshMenuProgress();
  }

  function showHint(text) {
    ui.levelHintText.textContent = text;
    ui.levelHintToast.classList.remove('hidden');
  }

  function refreshMenuProgress() {
    const totalStars = Object.values(saveData.stars).reduce((acc, s) => acc + s, 0);
    ui.menuProgressSummary.textContent =
      `Stars Earned: ${totalStars} / ${LEVELS.length * 3} • Unlocked: Level ${saveData.unlockedLevel} / ${LEVELS.length}`;
    ui.btnPlayLabel.textContent = saveData.unlockedLevel > 1 ? `CONTINUE (LVL ${saveData.unlockedLevel})` : 'PLAY';

    const snd = saveData.settings.soundEnabled;
    ui.menuSoundIcon.textContent = snd ? '🔊' : '🔇';
    ui.menuSoundText.textContent = snd ? 'SOUND ON' : 'SOUND OFF';
    ui.btnHudSound.textContent = snd ? '🔊' : '🔇';
  }

  function renderLevelGrid() {
    ui.levelGrid.innerHTML = '';
    LEVELS.forEach(lvl => {
      const unlocked = lvl.id <= saveData.unlockedLevel;
      const stars = saveData.stars[lvl.id] || 0;
      const best = saveData.bestTimes[lvl.id];

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `level-card${unlocked ? '' : ' locked'}`;
      card.disabled = !unlocked;

      const starStr = [0, 1, 2].map(i => (i < stars ? '★' : '☆')).join('');
      card.innerHTML = `
        <span class="level-card-num">Level ${lvl.id} ${unlocked ? '' : '🔒'}</span>
        <span class="level-card-title">${lvl.title}</span>
        <span class="level-card-stars">${starStr}</span>
        <span class="level-card-time">${best ? `Best: ${formatTime(best)}` : `Target: ${lvl.targetWater} 💧`}</span>
      `;
      if (unlocked) {
        card.addEventListener('click', () => {
          audio.unlock();
          audio.playClick();
          ui.levelSelectModal.classList.add('hidden');
          startLevel(lvl.id - 1);
        });
      }
      ui.levelGrid.appendChild(card);
    });
  }

  // ------------------------------------------------------------------------
  // MACHINE CONTROL ACTIONS
  // ------------------------------------------------------------------------
  function setSelectedDirection(dir, activateNow = false) {
    const m = getMachineById(game.selectedId);
    if (!m) return;

    if (m.type === 'diverter') {
      m.state = dir < 0 ? 'left' : 'right';
      audio.playClick();
      updateControlReadout();
      return;
    }

    if (m.type === 'winch') {
      const cable = game.cables.find(c => c.id === m.cableId);
      if (cable) {
        cable.winchOffset = clamp(cable.winchOffset + dir * 6, -30, 30);
        m.angle += dir * 0.45;
      }
      audio.playClick();
      updateControlReadout();
      return;
    }

    m.direction = dir;
    if (activateNow) m.active = true;
    updateControlReadout();
  }

  function toggleSelectedActive() {
    const m = getMachineById(game.selectedId);
    if (!m) return;
    audio.playClick();

    if (m.type === 'diverter') {
      m.state = m.state === 'left' ? 'right' : 'left';
      updateControlReadout();
      return;
    }

    if (m.isClutch) {
      m.engaged = !m.engaged;
      updateControlReadout();
      return;
    }

    if (m.type === 'winch') {
      const cable = game.cables.find(c => c.id === m.cableId);
      if (cable) cable.winchOffset = 0;
      updateControlReadout();
      return;
    }

    m.active = !m.active;
    updateControlReadout();
  }

  function updateControlReadout() {
    const m = getMachineById(game.selectedId);
    if (!m) {
      ui.selectedMachineName.textContent = 'No Machine';
      ui.selectedMachineState.textContent = 'Select a pump or gear';
      return;
    }

    ui.selectedMachineName.textContent = m.name;

    if (m.type === 'diverter') {
      const lbl = m.state === 'left' ? 'ROUTING LEFT ↙' : 'ROUTING RIGHT ↘';
      ui.selectedMachineState.textContent = lbl;
      ui.startStopGlyph.textContent = '⇄';
      ui.startStopCaption.textContent = 'SWITCH';
      ui.btnStartStop.classList.add('running');
      return;
    }

    if (m.isClutch) {
      ui.selectedMachineState.textContent = m.engaged ? 'ENGAGED (MESHED)' : 'DISENGAGED (FREE)';
      ui.startStopGlyph.textContent = m.engaged ? '⛓' : '○';
      ui.startStopCaption.textContent = m.engaged ? 'DETACH' : 'ENGAGE';
      ui.btnStartStop.classList.toggle('running', m.engaged);
      return;
    }

    if (m.type === 'winch') {
      const cable = game.cables.find(c => c.id === m.cableId);
      const tVal = cable ? Math.round(cable.tension) : 60;
      ui.selectedMachineState.textContent = `TENSION: ${tVal}% (A/D ADJUST)`;
      ui.startStopGlyph.textContent = '⌖';
      ui.startStopCaption.textContent = 'CENTER';
      ui.btnStartStop.classList.remove('running');
      return;
    }

    const dirTxt = m.direction > 0 ? 'CW ↻' : 'CCW ↺';
    const running = m.active || Math.abs(m.omega) > 0.25;
    const statusTxt = m.jammed ? 'JAMMED!' : m.active ? 'RUNNING' : running ? 'COASTING' : 'STOPPED';
    ui.selectedMachineState.textContent = `${statusTxt} • ${dirTxt}`;
    ui.startStopGlyph.textContent = m.active ? '■' : '▶';
    ui.startStopCaption.textContent = m.active ? 'STOP' : 'START';
    ui.btnStartStop.classList.toggle('running', m.active);
  }

  // ------------------------------------------------------------------------
  // PHYSICS SIMULATION
  // ------------------------------------------------------------------------
  function spawnParticles(x, y, color, count = 8, speed = 90) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.85) * speed;
      game.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 35,
        r: 2 + Math.random() * 3,
        life: 0.45 + Math.random() * 0.35,
        maxLife: 0.8,
        color
      });
    }
  }

  function updateWind(dt) {
    const cfg = game.level.wind;
    const w = game.wind;
    w.phase += dt * 0.6;
    w.gustTimer -= dt;

    if (w.gustTimer <= 0) {
      w.isGusting = !w.isGusting;
      if (w.isGusting) {
        w.gustTimer = 3.2 + Math.random() * 2.2;
        w.targetStrength = cfg.gustStrength;
        if (Math.random() < 0.55) w.dir = w.dir > 0 ? -1 : 1;
      } else {
        w.gustTimer = cfg.gustPeriod * (0.75 + Math.random() * 0.45);
        w.targetStrength = cfg.baseStrength + Math.random() * (cfg.maxStrength - cfg.baseStrength) * 0.55;
      }
    } else if (!w.isGusting) {
      const wave = Math.sin(w.phase) * 0.5 + 0.5;
      w.targetStrength = lerp(cfg.baseStrength, cfg.maxStrength * 0.65, wave);
    }

    w.strength = lerp(w.strength, w.targetStrength, clamp(dt * 1.9, 0, 1));

    // Screen shake during heavy storm gusts
    if (saveData.settings.screenShake && w.strength > 72) {
      const excess = (w.strength - 72) / 28;
      game.shakeMag = Math.max(game.shakeMag, excess * 3.8);
    } else {
      game.shakeMag = Math.max(0, game.shakeMag - dt * 10);
    }
  }

  function updateGearsAndPumps(dt) {
    const selected = getMachineById(game.selectedId);
    const holdDir = game.input.holdLeft ? -1 : game.input.holdRight ? 1 : 0;

    // Continuous winch hold adjustment
    if (selected && selected.type === 'winch' && holdDir !== 0) {
      const cable = game.cables.find(c => c.id === selected.cableId);
      if (cable) {
        cable.winchOffset = clamp(cable.winchOffset + holdDir * 24 * dt, -30, 30);
        selected.angle += holdDir * 2.4 * dt;
      }
    }

    // Diverters animate smoothly
    for (const d of game.diverters) {
      const targetA = d.state === 'left' ? d.angleLeft : d.angleRight;
      d.angle = lerp(d.angle, targetA, clamp(dt * 14, 0, 1));
    }

    // Reset gear targets & jam state
    const gearMap = new Map(game.gears.map(g => [g.id, g]));
    for (const g of game.gears) {
      g.targetOmega = 0;
      g.jammed = false;
    }

    // Determine driver inputs (either latched active OR currently held/dragged)
    const drivers = [];
    for (const g of game.gears) {
      if (!g.isDriver) continue;
      let driveDir = 0;
      let speedBoost = 1;
      if (selected && selected.id === g.id && holdDir !== 0) {
        driveDir = holdDir;
        g.direction = holdDir;
        speedBoost = 1.05;
      } else if (selected && selected.id === g.id && Math.abs(game.input.manualSpinPulse) > 0.05) {
        driveDir = Math.sign(game.input.manualSpinPulse);
        g.direction = driveDir;
        speedBoost = clamp(Math.abs(game.input.manualSpinPulse), 0.4, 1.4);
      } else if (g.active) {
        driveDir = g.direction;
      }

      if (driveDir !== 0) {
        // Base angular velocity for a 36px reference gear is ~3.2 rad/s
        const baseOmega = (3.2 * (36 / g.radius)) * driveDir * speedBoost;
        drivers.push({ gear: g, omega: baseOmega });
      }
    }

    // Propagate angular velocity through meshed gears via BFS
    const assigned = new Map();
    for (const drv of drivers) {
      const queue = [{ g: drv.gear, omega: drv.omega }];
      if (assigned.has(drv.gear.id)) {
        if (Math.sign(assigned.get(drv.gear.id)) !== Math.sign(drv.omega)) {
          drv.gear.jammed = true;
        }
        continue;
      }
      assigned.set(drv.gear.id, drv.omega);

      while (queue.length) {
        const { g, omega } = queue.shift();
        if (g.isClutch && !g.engaged) continue;

        for (const nbId of g.connectedTo || []) {
          const nb = gearMap.get(nbId);
          if (!nb) continue;
          if (nb.isClutch && !nb.engaged) continue;

          const ratio = g.radius / nb.radius;
          const nextOmega = -omega * ratio;

          if (!assigned.has(nb.id)) {
            assigned.set(nb.id, nextOmega);
            queue.push({ g: nb, omega: nextOmega });
          } else {
            const prev = assigned.get(nb.id);
            if (Math.abs(prev - nextOmega) > 0.25) {
              nb.jammed = true;
              g.jammed = true;
            }
          }
        }
      }
    }

    // Apply inertia & momentum to gears
    for (const g of game.gears) {
      const target = g.jammed ? 0 : (assigned.get(g.id) || 0);
      g.targetOmega = target;
      const inertiaFactor = g.inertia || 1.0;
      const accelRate = target !== 0 ? 5.5 / inertiaFactor : 1.8 / inertiaFactor;
      g.omega = lerp(g.omega, target, clamp(dt * accelRate, 0, 1));
      if (Math.abs(g.omega) < 0.01 && target === 0) g.omega = 0;
      g.angle += g.omega * dt;

      if (g.jammed && Math.random() < dt * 8) {
        spawnParticles(g.x, g.y, '#fbbf24', 2, 110);
      }
      if (Math.abs(g.omega) > 0.5) {
        audio.playMechTick(clamp(Math.abs(g.omega) / 4, 0, 1));
      }
    }

    // Update Pumps (directly controlled OR gear-driven)
    for (const p of game.pumps) {
      let targetOmega = 0;
      if (p.drivenByGearId) {
        const drvGear = gearMap.get(p.drivenByGearId);
        if (drvGear) {
          targetOmega = drvGear.omega;
          p.direction = drvGear.omega >= 0 ? 1 : -1;
        }
      } else {
        let driveDir = 0;
        let boost = 1;
        if (selected && selected.id === p.id && holdDir !== 0) {
          driveDir = holdDir;
          p.direction = holdDir;
        } else if (selected && selected.id === p.id && Math.abs(game.input.manualSpinPulse) > 0.05) {
          driveDir = Math.sign(game.input.manualSpinPulse);
          p.direction = driveDir;
          boost = clamp(Math.abs(game.input.manualSpinPulse), 0.4, 1.4);
        } else if (p.active) {
          driveDir = p.direction;
        }
        targetOmega = driveDir * 3.4 * boost;
      }

      p.omega = lerp(p.omega, targetOmega, clamp(dt * 7.5, 0, 1));
      if (Math.abs(p.omega) < 0.01 && targetOmega === 0) p.omega = 0;
      p.phase += p.omega * dt;

      if (Math.abs(p.omega) > 0.4) {
        audio.playMechTick(clamp(Math.abs(p.omega) / 4, 0, 1));
      }
    }

    game.input.manualSpinPulse *= Math.pow(0.05, dt);
  }

  function updateCables(dt) {
    const gearMap = new Map(game.gears.map(g => [g.id, g]));
    const windNorm = game.wind.strength / 100;

    for (const c of game.cables) {
      const drv = gearMap.get(c.drivenByGearId);
      const sheaveOmega = drv ? drv.omega * (c.speedScale || 1.0) : 0;
      c.sheaveOmega = sheaveOmega;
      c.sheaveAngle += sheaveOmega * dt;

      const cableLen = hypot(c.x2 - c.x1, c.y2 - c.y1);
      const linearSpeed = sheaveOmega * c.sheaveR * 1.45;

      // Move gondola along cable
      const prevPos = c.gondolaPos;
      c.gondolaPos = clamp(c.gondolaPos + (linearSpeed / cableLen) * dt, 0.04, 0.96);
      const moved = Math.abs(c.gondolaPos - prevPos) > 0.0001;
      if (moved) {
        audio.playCableHum(clamp(Math.abs(sheaveOmega) / 4, 0, 1));
      }

      // Compute Cable Tension (safe band 25..80)
      const speedStrain = moved ? Math.abs(sheaveOmega) * 2.8 : 0;
      const windStrain = windNorm * 18 * (c.windSensitivity || 1) * Math.sin(game.wind.phase * 1.9 + 0.5);
      const loadStrain = c.gondolaCarry.length * 3.5;
      const hitBumper =
        (c.gondolaPos <= 0.041 && linearSpeed < -5) ||
        (c.gondolaPos >= 0.959 && linearSpeed > 5);
      const bumperStrain = hitBumper ? 12 : 0;

      const targetTension = clamp(54 + c.winchOffset + speedStrain + windStrain + loadStrain + bumperStrain, 5, 100);
      c.tension = lerp(c.tension, targetTension, clamp(dt * 4.2, 0, 1));

      // Cable Sway Oscillator (wind + motion jitter; safe when paused, risky during gusts while moving)
      const motionAmp = moved ? 1.48 : 0.58;
      const tensionPenalty = c.tension < 25 || c.tension > 82 ? 1.28 : 1.0;
      const swayTarget =
        game.wind.dir * windNorm * 0.23 * (c.windSensitivity || 1) * motionAmp * tensionPenalty +
        Math.sin(game.wind.phase * 3.1) * windNorm * 0.04 * (c.windSensitivity || 1) * motionAmp;

      const springK = 14;
      const damping = moved ? 3.0 : 5.4;
      c.swayVel += ((swayTarget - c.swayAngle) * springK - c.swayVel * damping) * dt;
      c.swayAngle += c.swayVel * dt;

      // Gondola world coordinates
      const gx = lerp(c.x1, c.x2, c.gondolaPos) + Math.sin(c.swayAngle) * 18;
      const gy = lerp(c.y1, c.y2, c.gondolaPos) + Math.sin(c.gondolaPos * Math.PI) * (100 - c.tension) * 0.25 + 42;
      c.gx = gx;
      c.gy = gy;

      // Excessive sway or critical tension drops parcels while mid-span (braced at stations)
      if (c.dropWarningTimer > 0) c.dropWarningTimer -= dt;
      const midSpan = c.gondolaPos > 0.08 && c.gondolaPos < 0.92;
      const swayExcess = Math.abs(c.swayAngle) > 0.36;
      const tensionFail = c.tension > 94 || c.tension < 14;

      if (midSpan && (swayExcess || tensionFail) && c.gondolaCarry.length > 0 && c.dropWarningTimer <= 0) {
        c.dropWarningTimer = 0.75;
        const dropped = c.gondolaCarry.pop();
        dropped.state = 'falling';
        dropped.x = gx + game.wind.dir * 12;
        dropped.y = gy + 12;
        dropped.vx = game.wind.dir * 65;
        dropped.vy = 20;
        spawnParticles(gx, gy, '#93c5fd', 7, 80);
      }

      // Unload at destination end (gondolaPos >= 0.91)
      if (c.unloadCooldown > 0) c.unloadCooldown -= dt;
      if (c.gondolaPos >= 0.91 && c.gondolaCarry.length > 0 && c.unloadCooldown <= 0) {
        c.unloadCooldown = 0.28;
        const parcel = c.gondolaCarry.shift();
        const dirSign = Math.sign(c.x2 - c.x1) || 1;
        parcel.state = 'falling';
        parcel.x = gx + dirSign * 14;
        parcel.y = gy + 10;
        parcel.vx = dirSign * 55;
        parcel.vy = 15;
        audio.playWaterBloop(500);
      }
    }
  }

  function updateReservoirs(dt) {
    for (const res of game.reservoirs) {
      if (res.supply <= 0) continue;
      res.spawnTimer -= dt;
      if (res.spawnTimer > 0) continue;

      // Only spawn if no parcel is currently waiting right at the intake
      const blocked = game.parcels.some(
        p => p.state !== 'delivered' && p.state !== 'lost' && hypot(p.x - res.outletX, p.y - res.outletY) < 28
      );
      if (blocked) continue;

      res.supply--;
      res.spawnTimer = 2.25;
      game.parcels.push({
        id: Math.random().toString(36).slice(2),
        x: res.outletX,
        y: res.outletY,
        vx: 0,
        vy: 0,
        r: 9.5,
        state: 'falling',
        pumpId: null,
        pumpProgress: 0,
        squash: 0
      });
    }
  }

  function resolveSegmentCollision(p, x1, y1, x2, y2, thickness, dt) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1) return false;

    const t = clamp(((p.x - x1) * dx + (p.y - y1) * dy) / lenSq, 0, 1);
    const cx = x1 + dx * t;
    const cy = y1 + dy * t;

    const nx = p.x - cx;
    const ny = p.y - cy;
    const dist = Math.hypot(nx, ny);
    const minDist = p.r + thickness * 0.5;

    if (dist < minDist && dist > 0.0001) {
      const ux = nx / dist;
      const uy = ny / dist;
      p.x = cx + ux * minDist;
      p.y = cy + uy * minDist;

      const vn = p.vx * ux + p.vy * uy;
      if (vn < 0) {
        p.vx -= (1 + 0.12) * vn * ux;
        p.vy -= (1 + 0.12) * vn * uy;
        // Slight rolling damping along tangent (smooth chute glide)
        p.vx *= Math.pow(0.978, dt * 60);
      }
      p.squash = 0.25;
      return true;
    }
    return false;
  }

  function updateParcels(dt) {
    for (const p of game.parcels) {
      if (p.state === 'delivered' || p.state === 'lost') continue;
      p.squash = Math.max(0, p.squash - dt * 2.2);

      // Inside an Archimedes Screw Pump
      if (p.state === 'in_pump') {
        const pump = game.pumps.find(pm => pm.id === p.pumpId);
        if (!pump) {
          p.state = 'falling';
          continue;
        }

        const dx = pump.x2 - pump.x1;
        const dy = pump.y2 - pump.y1;
        const len = Math.hypot(dx, dy);

        // Positive travel only when pump spins in correctDir
        const effectiveSpin = pump.omega * pump.correctDir;
        const travelSpeed = (effectiveSpin * 36 * (pump.speedScale || 1)) / len;
        p.pumpProgress += travelSpeed * dt;

        // Visual helix wobble perpendicular to shaft
        const ux = dx / len;
        const uy = dy / len;
        const perpX = -uy;
        const perpY = ux;
        const wobble = Math.sin(p.pumpProgress * pump.spiralTurns * Math.PI * 2 + pump.phase) * (pump.radius * 0.34);

        p.x = pump.x1 + dx * clamp(p.pumpProgress, 0, 1) + perpX * wobble;
        p.y = pump.y1 + dy * clamp(p.pumpProgress, 0, 1) + perpY * wobble;

        // Discharged at top
        if (p.pumpProgress >= 1.0) {
          p.state = 'falling';
          p.pumpId = null;
          p.x = pump.x2 + ux * 8;
          p.y = pump.y2 + uy * 8;
          p.vx = ux * 68;
          p.vy = uy * 30;
          audio.playWaterBloop(470);
        } else if (p.pumpProgress < -0.14) {
          // Spilled backwards out of intake drain!
          p.state = 'falling';
          p.pumpId = null;
          p.x = pump.x1 - ux * 16;
          p.y = pump.y1 + 14;
          p.vx = -ux * 90;
          p.vy = 55;
          spawnParticles(p.x, p.y, '#60a5fa', 6, 70);
          audio.playWaterBloop(250);
        }
        continue;
      }

      // Riding inside a Gondola bucket
      if (p.state === 'in_gondola') {
        const cable = game.cables.find(c => c.id === p.cableId);
        if (!cable) {
          p.state = 'falling';
          continue;
        }
        const idx = cable.gondolaCarry.indexOf(p);
        p.x = cable.gx + (idx === 0 ? -7 : 7);
        p.y = cable.gy + 2;
        continue;
      }

      // Free-falling / rolling parcel
      p.vy += GRAVITY * dt;
      // Gentle crosswind influence in mid-air
      p.vx += game.wind.dir * (game.wind.strength / 100) * 28 * dt;
      p.vx = clamp(p.vx, -280, 280);
      p.vy = clamp(p.vy, -360, 480);

      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // Collide with platforms & chutes
      for (const pl of game.platforms) {
        resolveSegmentCollision(p, pl.x1, pl.y1, pl.x2, pl.y2, pl.thickness, dt);
      }

      // Collide with Diverter paddles (small 6px pivot overlap for seamless routing)
      for (const d of game.diverters) {
        const dx1 = d.x - Math.cos(d.angle) * 6;
        const dy1 = d.y - Math.sin(d.angle) * 6;
        const dx2 = d.x + Math.cos(d.angle) * d.length;
        const dy2 = d.y + Math.sin(d.angle) * d.length;
        resolveSegmentCollision(p, dx1, dy1, dx2, dy2, 12, dt);
      }

      // Check Pump intake capture
      for (const pump of game.pumps) {
        const dist = hypot(p.x - pump.x1, p.y - pump.y1);
        if (dist < pump.radius + 16) {
          // Capture parcel when pump is turning or hold it gently at intake if stopped
          const effectiveSpin = pump.omega * pump.correctDir;
          if (Math.abs(pump.omega) > 0.15) {
            if (effectiveSpin > 0) {
              p.state = 'in_pump';
              p.pumpId = pump.id;
              p.pumpProgress = 0.02;
              p.vx = 0;
              p.vy = 0;
              audio.playWaterBloop(360);
              break;
            } else {
              // Spinning wrong way ejects parcel backwards!
              p.vx = -65;
              p.vy = 45;
              p.y += 14;
            }
          } else {
            // Sit stably in intake cradle while waiting for player
            p.x = lerp(p.x, pump.x1, clamp(dt * 12, 0, 1));
            p.y = lerp(p.y, pump.y1, clamp(dt * 12, 0, 1));
            p.vx *= 0.5;
            p.vy = 0;
          }
        }
      }
      if (p.state !== 'falling') continue;

      // Check Gondola bucket catch
      for (const c of game.cables) {
        if (c.gondolaPos < 0.14 && c.gondolaCarry.length < c.capacity) {
          if (Math.abs(p.x - c.gx) < 28 && Math.abs(p.y - c.gy) < 24) {
            p.state = 'in_gondola';
            p.cableId = c.id;
            p.vx = 0;
            p.vy = 0;
            c.gondolaCarry.push(p);
            spawnParticles(c.gx, c.gy - 4, '#bae6fd', 5, 55);
            audio.playWaterBloop(430);
            break;
          }
        }
      }
      if (p.state !== 'falling') continue;

      // Check Cistern delivery
      for (const cis of game.cisterns) {
        if (p.x >= cis.x + 6 && p.x <= cis.x + cis.w - 6 && p.y >= cis.y - 8 && p.y <= cis.y + cis.h) {
          p.state = 'delivered';
          if (cis.delivered < cis.target) {
            cis.delivered++;
            game.delivered++;
            cis.pulse = 1;
            spawnParticles(p.x, cis.y + 16, '#38bdf8', 14, 125);
            audio.playDeliverChime();
          } else {
            // Cistern already full -> overflow splash
            game.lost++;
            spawnParticles(p.x, cis.y + 8, '#93c5fd', 8, 95);
            audio.playSplashLoss();
          }
          break;
        }
      }
      if (p.state !== 'falling') continue;

      // Check Valley fall loss
      if (p.y > VALLEY_Y || p.x < -40 || p.x > WORLD_W + 40) {
        p.state = 'lost';
        game.lost++;
        spawnParticles(clamp(p.x, 40, WORLD_W - 40), VALLEY_Y - 8, '#7dd3fc', 10, 110);
        audio.playSplashLoss();
      }
    }

    // Cleanup old completed/lost parcels to keep array lean
    if (game.parcels.length > 40) {
      game.parcels = game.parcels.filter(p => p.state !== 'delivered' && p.state !== 'lost');
    }
  }

  function updateParticlesAndWeather(dt) {
    const windVx = game.wind.dir * (20 + game.wind.strength * 2.6);

    for (const s of game.snowflakes) {
      s.drift += dt * 1.4;
      s.x += (windVx + Math.sin(s.drift) * 18) * dt;
      s.y += s.vy * dt;
      if (s.y > WORLD_H) {
        s.y = -6;
        s.x = Math.random() * WORLD_W;
      }
      if (s.x > WORLD_W + 10) s.x = -10;
      if (s.x < -10) s.x = WORLD_W + 10;
    }

    for (const ws of game.windStreaks) {
      ws.x += game.wind.dir * (ws.speed * (0.4 + game.wind.strength / 100)) * dt;
      if (ws.x > WORLD_W + 160) ws.x = -160;
      if (ws.x < -160) ws.x = WORLD_W + 160;
    }

    for (let i = game.particles.length - 1; i >= 0; i--) {
      const pt = game.particles[i];
      pt.vy += 260 * dt;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.life -= dt;
      if (pt.life <= 0) {
        game.particles.splice(i, 1);
      }
    }

    for (const cis of game.cisterns) {
      if (cis.pulse > 0) cis.pulse = Math.max(0, cis.pulse - dt * 2.2);
    }
  }

  function checkLevelOutcome() {
    if (game.screen !== 'playing') return;

    // Victory when every cistern meets its target
    const allFilled = game.cisterns.every(c => c.delivered >= c.target);
    if (allFilled) {
      finishLevelVictory();
      return;
    }

    // Fail if remaining supply + active in-play parcels cannot fulfill remaining cistern needs
    const needed = game.cisterns.reduce((sum, c) => sum + Math.max(0, c.target - c.delivered), 0);
    const supplyLeft = game.reservoirs.reduce((sum, r) => sum + r.supply, 0);
    const activeInPlay = game.parcels.filter(p => p.state !== 'delivered' && p.state !== 'lost').length;

    if (supplyLeft + activeInPlay < needed) {
      finishLevelFail();
    }
  }

  function finishLevelVictory() {
    setScreen('victory');
    audio.playVictory();

    const lvl = game.level;
    const totalUsed = game.delivered + game.lost;
    const efficiency = totalUsed > 0 ? Math.round((game.delivered / totalUsed) * 100) : 100;

    let stars = 1;
    if (game.lost <= 2 && game.elapsed <= lvl.parTime2) stars = 2;
    if (game.lost === 0 && game.elapsed <= lvl.parTime3 && game.attempts <= 2) stars = 3;
    else if (game.lost <= 1 && game.elapsed <= lvl.parTime3) stars = 3;

    // Persist progress
    const prevStars = saveData.stars[lvl.id] || 0;
    if (stars > prevStars) saveData.stars[lvl.id] = stars;
    const prevTime = saveData.bestTimes[lvl.id];
    if (!prevTime || game.elapsed < prevTime) saveData.bestTimes[lvl.id] = game.elapsed;
    if (lvl.id >= saveData.unlockedLevel && lvl.id < LEVELS.length) {
      saveData.unlockedLevel = lvl.id + 1;
    }
    writeSave(saveData);
    refreshMenuProgress();

    // Update Victory Modal UI
    const starSpans = ui.victoryStars.querySelectorAll('.star');
    starSpans.forEach((el, i) => {
      el.classList.remove('earned');
      if (i < stars) {
        setTimeout(() => el.classList.add('earned'), 160 * (i + 1));
      }
    });

    ui.statDelivered.textContent = `${game.delivered} / ${lvl.targetWater}`;
    ui.statEfficiency.textContent = `${efficiency}%`;
    ui.statTime.textContent = formatTime(game.elapsed);
    ui.btnNextLevel.classList.toggle('hidden', lvl.id >= LEVELS.length);
  }

  function finishLevelFail() {
    setScreen('fail');
    audio.playFail();

    ui.failReason.textContent =
      game.lost > 0
        ? `Lost ${game.lost} water parcel${game.lost > 1 ? 's' : ''} — not enough remains in the reservoir.`
        : 'Water supply exhausted before filling all cisterns.';
    ui.failDelivered.textContent = `${game.delivered} / ${game.level.targetWater}`;
    ui.failLost.textContent = `${game.lost}`;
  }

  // ------------------------------------------------------------------------
  // HUD UPDATES
  // ------------------------------------------------------------------------
  function updateHUD() {
    if (!game.level) return;
    ui.hudLevelNum.textContent = String(game.level.id);
    ui.hudLevelName.textContent = game.level.title;
    ui.hudDelivered.textContent = String(game.delivered);
    ui.hudTarget.textContent = String(game.level.targetWater);
    const supplyLeft = game.reservoirs.reduce((s, r) => s + r.supply, 0);
    ui.hudSupply.textContent = `Res: ${supplyLeft}`;
    ui.hudTimer.textContent = formatTime(game.elapsed);

    // Wind HUD
    const wPct = Math.round(game.wind.strength);
    ui.hudWindValue.textContent = `${wPct}%`;
    ui.hudWindMeter.style.width = `${wPct}%`;
    ui.hudWindArrow.style.transform = `rotate(${game.wind.dir > 0 ? 0 : 180}deg)`;
    ui.hudWindDirLabel.textContent = wPct < 18 ? 'CALM' : game.wind.dir > 0 ? 'EAST →' : '← WEST';
    ui.windBadge.classList.toggle('gust-alert', wPct >= 62);

    // Tension HUD
    if (game.cables.length > 0) {
      // Show highest strain / most extreme cable tension
      let worst = game.cables[0].tension;
      for (const c of game.cables) {
        if (Math.abs(c.tension - 55) > Math.abs(worst - 55)) worst = c.tension;
      }
      const tPct = Math.round(worst);
      ui.hudTensionValue.textContent = `${tPct}%`;
      ui.hudTensionMeter.style.width = `${tPct}%`;
      const danger = tPct < 25 || tPct > 80;
      ui.hudTensionMeter.style.backgroundColor = danger ? '#ef4444' : tPct > 70 || tPct < 32 ? '#f59e0b' : '#22c55e';
      ui.tensionBadge.classList.toggle('danger', danger);
    } else {
      ui.hudTensionValue.textContent = 'N/A';
      ui.hudTensionMeter.style.width = '55%';
      ui.hudTensionMeter.style.backgroundColor = '#64748b';
      ui.tensionBadge.classList.remove('danger');
    }

    updateControlReadout();
  }

  // ------------------------------------------------------------------------
  // RENDERING SYSTEM (2D CARTOON-MECHANICAL ALPINE STYLE)
  // ------------------------------------------------------------------------
  function render() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    ctx.clearRect(0, 0, vw, vh);

    // Sky backdrop across full screen
    const skyGrad = ctx.createLinearGradient(0, 0, 0, vh);
    skyGrad.addColorStop(0, '#09192c');
    skyGrad.addColorStop(0.52, '#163b60');
    skyGrad.addColorStop(1, '#295b83');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, vw, vh);

    ctx.save();
    const scale = game.camera.baseScale * game.camera.zoom;
    const shakeX = game.shakeMag > 0 ? (Math.random() - 0.5) * game.shakeMag * 2 : 0;
    const shakeY = game.shakeMag > 0 ? (Math.random() - 0.5) * game.shakeMag * 2 : 0;
    ctx.translate(game.camera.offsetX + shakeX, game.camera.offsetY + shakeY);
    ctx.scale(scale, scale);

    drawBackgroundMountains();
    drawWindStreaks();

    if (game.level) {
      drawPlatforms();
      drawCables();
      drawGears();
      drawPumps();
      drawWinches();
      drawDiverters();
      drawReservoirs();
      drawCisterns();
      drawParcels();
      drawSelectionOverlay();
    } else {
      // Animated ambient backdrop gears on Main Menu
      drawMenuBackdropMachinery();
    }

    drawParticles();
    drawSnow();

    ctx.restore();
  }

  function drawBackgroundMountains() {
    // Subtle alpine starlight twinkle in upper sky
    const nowSec = performance.now() * 0.0018;
    const stars = [
      [110, 58], [240, 42], [385, 75], [510, 38],
      [670, 62], [815, 44], [1120, 55], [1230, 82]
    ];
    for (let i = 0; i < stars.length; i++) {
      const [sx, sy] = stars[i];
      const alpha = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(nowSec + i * 1.7));
      ctx.fillStyle = `rgba(224, 242, 254, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pale winter sun halo
    const sunGrad = ctx.createRadialGradient(980, 125, 10, 980, 125, 160);
    sunGrad.addColorStop(0, 'rgba(224, 242, 254, 0.72)');
    sunGrad.addColorStop(0.35, 'rgba(125, 211, 252, 0.22)');
    sunGrad.addColorStop(1, 'rgba(125, 211, 252, 0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(980, 125, 160, 0, Math.PI * 2);
    ctx.fill();

    // Far snowy range
    ctx.fillStyle = '#183d63';
    ctx.beginPath();
    ctx.moveTo(-60, WORLD_H);
    ctx.lineTo(-60, 400);
    ctx.lineTo(140, 220);
    ctx.lineTo(310, 340);
    ctx.lineTo(520, 165);
    ctx.lineTo(740, 330);
    ctx.lineTo(950, 190);
    ctx.lineTo(1160, 310);
    ctx.lineTo(1340, 210);
    ctx.lineTo(1340, WORLD_H);
    ctx.closePath();
    ctx.fill();

    // Snow caps on far peaks
    ctx.fillStyle = 'rgba(224, 242, 254, 0.42)';
    const farPeaks = [
      [140, 220, 75, 285, 200, 275],
      [520, 165, 440, 240, 600, 240],
      [950, 190, 875, 250, 1020, 245]
    ];
    for (const [px, py, lx, ly, rx, ry] of farPeaks) {
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(lx, ly);
      ctx.lineTo(px, ly - 12);
      ctx.lineTo(rx, ry);
      ctx.closePath();
      ctx.fill();
    }

    // Mid alpine cliffs
    ctx.fillStyle = '#102b47';
    ctx.beginPath();
    ctx.moveTo(-60, WORLD_H);
    ctx.lineTo(-60, 470);
    ctx.lineTo(180, 390);
    ctx.lineTo(360, 505);
    ctx.lineTo(620, 435);
    ctx.lineTo(840, 515);
    ctx.lineTo(1080, 385);
    ctx.lineTo(1340, 455);
    ctx.lineTo(1340, WORLD_H);
    ctx.closePath();
    ctx.fill();

    // Deep icy valley floor mist
    const mistGrad = ctx.createLinearGradient(0, VALLEY_Y - 45, 0, WORLD_H);
    mistGrad.addColorStop(0, 'rgba(12, 34, 58, 0)');
    mistGrad.addColorStop(0.55, 'rgba(56, 189, 248, 0.14)');
    mistGrad.addColorStop(1, 'rgba(7, 19, 33, 0.92)');
    ctx.fillStyle = mistGrad;
    ctx.fillRect(-40, VALLEY_Y - 45, WORLD_W + 80, WORLD_H - VALLEY_Y + 60);
  }

  function drawMenuBackdropMachinery() {
    const t = performance.now() * 0.001;
    drawSingleGear({ x: 210, y: 420, radius: 75, teeth: 20, angle: t * 0.7, isDriver: true, active: true });
    drawSingleGear({ x: 344, y: 420, radius: 58, teeth: 16, angle: -t * (75 / 58) * 0.7, isDriver: false });
    drawSingleGear({ x: 1050, y: 310, radius: 85, teeth: 22, angle: -t * 0.5, isDriver: true, active: true });
  }

  function drawPlatforms() {
    for (const pl of game.platforms) {
      const dx = pl.x2 - pl.x1;
      const dy = pl.y2 - pl.y1;
      const len = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      // Wooden support posts down to mountain
      ctx.strokeStyle = '#3e2723';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(pl.x1 + dx * 0.18, pl.y1 + dy * 0.18 + 6);
      ctx.lineTo(pl.x1 + dx * 0.18, pl.y1 + dy * 0.18 + 75);
      ctx.moveTo(pl.x1 + dx * 0.82, pl.y1 + dy * 0.82 + 6);
      ctx.lineTo(pl.x1 + dx * 0.82, pl.y1 + dy * 0.82 + 75);
      ctx.stroke();

      ctx.save();
      ctx.translate(pl.x1, pl.y1);
      ctx.rotate(angle);

      if (pl.style === 'iron') {
        const g = ctx.createLinearGradient(0, -pl.thickness / 2, 0, pl.thickness / 2);
        g.addColorStop(0, '#64748b');
        g.addColorStop(0.5, '#334155');
        g.addColorStop(1, '#1e293b');
        ctx.fillStyle = g;
        ctx.fillRect(0, -pl.thickness / 2, len, pl.thickness);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(0, -pl.thickness / 2, len, pl.thickness);

        // Rivets
        ctx.fillStyle = '#cbd5e1';
        for (let rx = 14; rx < len - 10; rx += 28) {
          ctx.beginPath();
          ctx.arc(rx, 0, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const g = ctx.createLinearGradient(0, -pl.thickness / 2, 0, pl.thickness / 2);
        g.addColorStop(0, '#a16207');
        g.addColorStop(0.5, '#78350f');
        g.addColorStop(1, '#451a03');
        ctx.fillStyle = g;
        ctx.fillRect(0, -pl.thickness / 2, len, pl.thickness);
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 1;
        ctx.strokeRect(0, -pl.thickness / 2, len, pl.thickness);
      }

      // Snow dusting on top rim
      ctx.fillStyle = 'rgba(241, 245, 249, 0.85)';
      ctx.fillRect(2, -pl.thickness / 2 - 2.5, Math.max(0, len - 4), 3.5);
      ctx.restore();
    }
  }

  function drawSingleGear(g) {
    ctx.save();
    ctx.translate(g.x, g.y);

    // Clutch actuator bracket if clutch gear
    if (g.isClutch) {
      ctx.fillStyle = g.engaged ? '#22c55e' : '#ef4444';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-24, -g.radius - 20, 48, 13, 6);
      ctx.fill();
      ctx.stroke();
    }

    ctx.rotate(g.angle);
    if (g.isClutch && !g.engaged) {
      ctx.globalAlpha = 0.55;
    }

    const teeth = g.teeth || 12;
    const outerR = g.radius + 6;
    const innerR = g.radius - 4;

    // Gear Teeth Silhouette
    ctx.beginPath();
    for (let i = 0; i < teeth; i++) {
      const a0 = (i / teeth) * Math.PI * 2;
      const step = (Math.PI * 2) / teeth;
      ctx.lineTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
      ctx.lineTo(Math.cos(a0 + step * 0.18) * outerR, Math.sin(a0 + step * 0.18) * outerR);
      ctx.lineTo(Math.cos(a0 + step * 0.52) * outerR, Math.sin(a0 + step * 0.52) * outerR);
      ctx.lineTo(Math.cos(a0 + step * 0.7) * innerR, Math.sin(a0 + step * 0.7) * innerR);
    }
    ctx.closePath();

    const grad = ctx.createRadialGradient(-g.radius * 0.25, -g.radius * 0.25, 4, 0, 0, outerR);
    if (g.jammed) {
      grad.addColorStop(0, '#fca5a5');
      grad.addColorStop(1, '#991b1b');
    } else if (g.isDriver) {
      grad.addColorStop(0, '#fde68a');
      grad.addColorStop(0.6, '#d97706');
      grad.addColorStop(1, '#78350f');
    } else if ((g.inertia || 1) >= 3) {
      // Heavy flywheel steel-blue brass
      grad.addColorStop(0, '#cbd5e1');
      grad.addColorStop(0.65, '#475569');
      grad.addColorStop(1, '#1e293b');
    } else {
      grad.addColorStop(0, '#fdba74');
      grad.addColorStop(0.65, '#9a3412');
      grad.addColorStop(1, '#431407');
    }

    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Inner spoke cutouts
    const spokeR = g.radius * 0.62;
    ctx.fillStyle = '#0f233a';
    for (let s = 0; s < 4; s++) {
      const sa = (s / 4) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(Math.cos(sa) * spokeR * 0.72, Math.sin(sa) * spokeR * 0.72, g.radius * 0.22, 0, Math.PI * 2);
      ctx.fill();
    }

    // Center hub
    ctx.fillStyle = g.active ? '#38bdf8' : '#e2e8f0';
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(7, g.radius * 0.22), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Rotation indicator pip
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(g.radius * 0.72, 0, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawGears() {
    // Draw drive-shaft links from gears to driven pumps/cables
    for (const g of game.gears) {
      if (g.drivesPumpId) {
        const pm = game.pumps.find(p => p.id === g.drivesPumpId);
        if (pm) {
          const mx = (pm.x1 + pm.x2) * 0.5;
          const my = (pm.y1 + pm.y2) * 0.5;
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
          ctx.lineWidth = 5;
          ctx.setLineDash([8, 6]);
          ctx.beginPath();
          ctx.moveTo(g.x, g.y);
          ctx.lineTo(mx, my);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      if (g.drivesCableId) {
        const cb = game.cables.find(c => c.id === g.drivesCableId);
        if (cb) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
          ctx.lineWidth = 5;
          ctx.setLineDash([6, 5]);
          ctx.beginPath();
          ctx.moveTo(g.x, g.y);
          ctx.lineTo(cb.x1, cb.y1);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    for (const g of game.gears) {
      drawSingleGear(g);
    }
  }

  function drawPumps() {
    for (const p of game.pumps) {
      const dx = p.x2 - p.x1;
      const dy = p.y2 - p.y1;
      const len = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      ctx.save();
      ctx.translate(p.x1, p.y1);
      ctx.rotate(angle);

      // Outer glass/brass casing shadow
      ctx.fillStyle = 'rgba(7, 19, 33, 0.55)';
      ctx.beginPath();
      ctx.roundRect(-8, -p.radius - 3, len + 16, (p.radius + 3) * 2, 10);
      ctx.fill();

      // Translucent glass barrel
      const barrelGrad = ctx.createLinearGradient(0, -p.radius, 0, p.radius);
      barrelGrad.addColorStop(0, 'rgba(186, 230, 253, 0.32)');
      barrelGrad.addColorStop(0.5, 'rgba(56, 189, 248, 0.14)');
      barrelGrad.addColorStop(1, 'rgba(14, 116, 144, 0.36)');
      ctx.fillStyle = barrelGrad;
      ctx.strokeStyle = p.selectable ? '#f59e0b' : '#94a3b8';
      ctx.lineWidth = p.selectable ? 3 : 2;
      ctx.beginPath();
      ctx.roundRect(0, -p.radius, len, p.radius * 2, 6);
      ctx.fill();
      ctx.stroke();

      // Central screw shaft
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(0, -4, len, 8);

      // Animated helical spiral blades
      ctx.save();
      ctx.beginPath();
      ctx.rect(2, -p.radius + 2, len - 4, p.radius * 2 - 4);
      ctx.clip();

      const pitch = len / p.spiralTurns;
      const scroll = ((p.phase * p.correctDir) / (Math.PI * 2)) * pitch;
      const offset = ((scroll % pitch) + pitch) % pitch;

      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      for (let sx = -pitch + offset; sx < len + pitch; sx += pitch) {
        ctx.beginPath();
        ctx.moveTo(sx, -p.radius + 4);
        ctx.lineTo(sx + pitch * 0.55, p.radius - 4);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(254, 243, 199, 0.55)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx + 2, -p.radius + 5);
        ctx.lineTo(sx + pitch * 0.55 + 2, p.radius - 5);
        ctx.stroke();
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 5;
      }
      ctx.restore();

      // Brass end collars
      ctx.fillStyle = '#b45309';
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 1.5;
      ctx.fillRect(-6, -p.radius - 3, 14, (p.radius + 3) * 2);
      ctx.strokeRect(-6, -p.radius - 3, 14, (p.radius + 3) * 2);
      ctx.fillRect(len - 8, -p.radius - 3, 14, (p.radius + 3) * 2);
      ctx.strokeRect(len - 8, -p.radius - 3, 14, (p.radius + 3) * 2);

      // Required rotation badge (helps player read helix pitch!)
      ctx.restore();

      const mx = (p.x1 + p.x2) * 0.5;
      const my = (p.y1 + p.y2) * 0.5 - p.radius - 16;
      ctx.fillStyle = 'rgba(10, 25, 47, 0.86)';
      ctx.strokeStyle = p.selectable ? '#fbbf24' : '#64748b';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(mx - 24, my - 11, 48, 22, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 12px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.correctDir > 0 ? 'LIFT ↻' : 'LIFT ↺', mx, my);
    }
  }

  function drawCables() {
    for (const c of game.cables) {
      // Support towers
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(c.x1, c.y1);
      ctx.lineTo(c.x1, c.y1 + 95);
      ctx.moveTo(c.x2, c.y2);
      ctx.lineTo(c.x2, c.y2 + 95);
      ctx.stroke();

      // Catenary sag + sway cable curve
      const midX = (c.x1 + c.x2) * 0.5 + Math.sin(c.swayAngle) * 26;
      const sag = (100 - c.tension) * 0.45;
      const midY = (c.y1 + c.y2) * 0.5 + sag;

      const tensionDanger = c.tension > 82 || c.tension < 25;
      ctx.strokeStyle = tensionDanger ? '#ef4444' : '#cbd5e1';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(c.x1, c.y1);
      ctx.quadraticCurveTo(midX, midY, c.x2, c.y2);
      ctx.stroke();

      // Draw rotating Sheave Pulleys
      [[c.x1, c.y1], [c.x2, c.y2]].forEach(([sx, sy]) => {
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(c.sheaveAngle);
        ctx.fillStyle = '#475569';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, c.sheaveR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2.5;
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 2;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * (c.sheaveR - 4), Math.sin(a) * (c.sheaveR - 4));
          ctx.stroke();
        }
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      // Draw Gondola Bucket hanging on cable
      const anchorX = lerp(c.x1, c.x2, c.gondolaPos) + Math.sin(c.swayAngle) * 10;
      const anchorY = lerp(c.y1, c.y2, c.gondolaPos) + Math.sin(c.gondolaPos * Math.PI) * (100 - c.tension) * 0.25;

      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.rotate(c.swayAngle * 0.9);

      // Hanger arm
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 32);
      ctx.stroke();

      // Gondola carriage wheel
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(0, 0, 6, 0, Math.PI * 2);
      ctx.fill();

      // Bucket body (tilts slightly at unload)
      const tilt = c.gondolaPos >= 0.91 ? (Math.sign(c.x2 - c.x1) || 1) * 0.42 : 0;
      ctx.translate(0, 42);
      ctx.rotate(tilt);

      ctx.fillStyle = '#92400e';
      ctx.strokeStyle = Math.abs(c.swayAngle) > 0.34 ? '#ef4444' : '#fbbf24';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-24, -12);
      ctx.lineTo(24, -12);
      ctx.lineTo(18, 16);
      ctx.lineTo(-18, 16);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawWinches() {
    for (const w of game.winches) {
      const cable = game.cables.find(c => c.id === w.cableId);
      if (cable) {
        const mx = (cable.x1 + cable.x2) * 0.5;
        const my = (cable.y1 + cable.y2) * 0.5;
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(w.x, w.y);
        ctx.lineTo(mx, my);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.save();
      ctx.translate(w.x, w.y);
      ctx.rotate(w.angle);
      ctx.fillStyle = '#b45309';
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = 3;
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * 20, Math.sin(a) * 20);
        ctx.stroke();
      }
      ctx.restore();

      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 11px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('TENSION', w.x, w.y - 32);
    }
  }

  function drawDiverters() {
    for (const d of game.diverters) {
      const sx = d.x - Math.cos(d.angle) * 6;
      const sy = d.y - Math.sin(d.angle) * 6;
      const ex = d.x + Math.cos(d.angle) * d.length;
      const ey = d.y + Math.sin(d.angle) * d.length;

      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 12;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      ctx.fillStyle = '#fef3c7';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(d.x, d.y, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 11px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(d.state === 'left' ? '↙ LEFT' : 'RIGHT ↘', d.x, d.y - 20);
    }
  }

  function drawReservoirs() {
    for (const r of game.reservoirs) {
      // Stone basin body
      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 8);
      ctx.fill();
      ctx.stroke();

      // Animated water fill level
      const fillRatio = clamp(r.supply / r.maxSupply, 0, 1);
      if (fillRatio > 0) {
        const waterH = (r.h - 14) * fillRatio;
        const wy = r.y + r.h - 6 - waterH;
        const wGrad = ctx.createLinearGradient(0, wy, 0, r.y + r.h);
        wGrad.addColorStop(0, 'rgba(56, 189, 248, 0.92)');
        wGrad.addColorStop(1, 'rgba(2, 132, 199, 0.96)');
        ctx.fillStyle = wGrad;
        ctx.beginPath();
        ctx.moveTo(r.x + 6, r.y + r.h - 6);
        ctx.lineTo(r.x + 6, wy);
        for (let wx = r.x + 6; wx <= r.x + r.w - 6; wx += 12) {
          ctx.lineTo(wx, wy + Math.sin(wx * 0.08 + game.waterWavePhase) * 2.5);
        }
        ctx.lineTo(r.x + r.w - 6, r.y + r.h - 6);
        ctx.closePath();
        ctx.fill();
      }

      // Snow on basin rim
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(r.x - 2, r.y - 3, 24, 5);
      ctx.fillRect(r.x + r.w - 22, r.y - 3, 24, 5);

      ctx.fillStyle = '#e0f2fe';
      ctx.font = 'bold 12px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`RESERVOIR (${r.supply})`, r.x + r.w / 2, r.y + r.h + 16);
    }
  }

  function drawCisterns() {
    for (const c of game.cisterns) {
      const done = c.delivered >= c.target;
      const glow = c.pulse > 0 ? c.pulse * 12 : 0;

      ctx.save();
      if (glow > 0 || done) {
        ctx.shadowColor = done ? '#4ade80' : '#38bdf8';
        ctx.shadowBlur = done ? 16 : glow;
      }

      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = done ? '#4ade80' : '#f59e0b';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.roundRect(c.x, c.y, c.w, c.h, 8);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Water fill inside cistern
      const ratio = clamp(c.delivered / c.target, 0, 1);
      if (ratio > 0) {
        const waterH = (c.h - 14) * ratio;
        const wy = c.y + c.h - 6 - waterH;
        const wGrad = ctx.createLinearGradient(0, wy, 0, c.y + c.h);
        wGrad.addColorStop(0, done ? '#4ade80' : '#38bdf8');
        wGrad.addColorStop(1, done ? '#15803d' : '#0369a1');
        ctx.fillStyle = wGrad;
        ctx.beginPath();
        ctx.moveTo(c.x + 6, c.y + c.h - 6);
        ctx.lineTo(c.x + 6, wy);
        for (let wx = c.x + 6; wx <= c.x + c.w - 6; wx += 12) {
          ctx.lineTo(wx, wy + Math.sin(wx * 0.08 - game.waterWavePhase) * 2.5);
        }
        ctx.lineTo(c.x + c.w - 6, c.y + c.h - 6);
        ctx.closePath();
        ctx.fill();
      }

      // Label & Count
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 14px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${c.delivered} / ${c.target} 💧`, c.x + c.w / 2, c.y + c.h / 2 + 4);

      ctx.fillStyle = done ? '#86efac' : '#fde68a';
      ctx.font = 'bold 12px Segoe UI, sans-serif';
      ctx.fillText(c.label.toUpperCase(), c.x + c.w / 2, c.y - 12);
    }
  }

  function drawParcels() {
    for (const p of game.parcels) {
      if (p.state === 'delivered' || p.state === 'lost') continue;
      const sx = 1 + p.squash * 0.35;
      const sy = 1 - p.squash * 0.25;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(sx, sy);

      const grad = ctx.createRadialGradient(-3, -3, 1.5, 0, 0, p.r);
      grad.addColorStop(0, '#e0f2fe');
      grad.addColorStop(0.5, '#38bdf8');
      grad.addColorStop(1, '#0284c7');

      ctx.fillStyle = grad;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Specular glint
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.beginPath();
      ctx.arc(-3, -3.5, 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  function drawSelectionOverlay() {
    const m = getMachineById(game.selectedId);
    if (!m) return;

    let sx = m.x;
    let sy = m.y;
    let sr = (m.radius || 32) + 12;

    if (m.type === 'pump') {
      sx = (m.x1 + m.x2) * 0.5;
      sy = (m.y1 + m.y2) * 0.5;
      sr = 42;
    }

    const pulse = 1 + Math.sin(performance.now() * 0.006) * 0.06;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.scale(pulse, pulse);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, sr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  function drawParticles() {
    for (const pt of game.particles) {
      const alpha = clamp(pt.life / pt.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawWindStreaks() {
    const strengthFactor = clamp(game.wind.strength / 100, 0.05, 1);
    ctx.strokeStyle = `rgba(186, 230, 253, ${0.12 + strengthFactor * 0.25})`;
    ctx.lineWidth = 1.5 + strengthFactor * 1.5;
    for (const ws of game.windStreaks) {
      ctx.beginPath();
      ctx.moveTo(ws.x, ws.y);
      ctx.lineTo(ws.x + ws.len * game.wind.dir * strengthFactor, ws.y);
      ctx.stroke();
    }
  }

  function drawSnow() {
    ctx.fillStyle = '#f8fafc';
    for (const s of game.snowflakes) {
      ctx.globalAlpha = s.alpha;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------------
  // POINTER / TOUCH / KEYBOARD INPUT HANDLING
  // ------------------------------------------------------------------------
  function pointToSegmentDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return hypot(px - x1, py - y1);
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
    return hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function findSelectableAtWorld(wx, wy) {
    for (const g of game.gears) {
      if (g.selectable && hypot(wx - g.x, wy - g.y) <= g.radius + 18) return g;
    }
    for (const p of game.pumps) {
      if (p.selectable && pointToSegmentDist(wx, wy, p.x1, p.y1, p.x2, p.y2) <= p.radius + 22) return p;
    }
    for (const w of game.winches) {
      if (w.selectable && hypot(wx - w.x, wy - w.y) <= 34) return w;
    }
    for (const d of game.diverters) {
      if (d.selectable && hypot(wx - d.x, wy - d.y) <= 52) return d;
    }
    return null;
  }

  function getMachineCenter(m) {
    if (m.type === 'pump') return { x: (m.x1 + m.x2) * 0.5, y: (m.y1 + m.y2) * 0.5 };
    return { x: m.x, y: m.y };
  }

  canvas.addEventListener('pointerdown', e => {
    audio.unlock();
    if (game.screen !== 'playing') return;
    if (e.pointerType === 'touch') return; // handled by touch events for multi-touch pinch

    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const wpt = screenToWorld(sx, sy);
    const hit = findSelectableAtWorld(wpt.x, wpt.y);

    if (hit) {
      game.selectedId = hit.id;
      audio.playClick();
      if (hit.type === 'diverter') {
        hit.state = hit.state === 'left' ? 'right' : 'left';
      }
      updateControlReadout();

      const center = getMachineCenter(hit);
      game.input.dragActive = true;
      game.input.dragMode = 'rotate';
      game.input.dragLastAngle = Math.atan2(wpt.y - center.y, wpt.x - center.x);
      game.input.dragLastX = sx;
      game.input.dragLastY = sy;
    } else {
      game.input.dragActive = true;
      game.input.dragMode = 'pan';
      game.input.dragLastX = sx;
      game.input.dragLastY = sy;
    }
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', e => {
    if (!game.input.dragActive || e.pointerType === 'touch') return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (game.input.dragMode === 'pan') {
      if (game.camera.zoom > 1.02) {
        game.camera.panX += sx - game.input.dragLastX;
        game.camera.panY += sy - game.input.dragLastY;
        updateCameraLayout();
      } else {
        // Horizontal drag rotates selected machine gently
        const dx = sx - game.input.dragLastX;
        if (Math.abs(dx) > 2) {
          game.input.manualSpinPulse = clamp(dx * 0.16, -1.4, 1.4);
        }
      }
      game.input.dragLastX = sx;
      game.input.dragLastY = sy;
      return;
    }

    const m = getMachineById(game.selectedId);
    if (!m) return;
    const wpt = screenToWorld(sx, sy);
    const center = getMachineCenter(m);
    const ang = Math.atan2(wpt.y - center.y, wpt.x - center.x);
    let dAng = ang - game.input.dragLastAngle;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    game.input.dragLastAngle = ang;

    const dx = sx - game.input.dragLastX;
    game.input.dragLastX = sx;
    game.input.dragLastY = sy;

    if (m.type === 'winch') {
      const cable = game.cables.find(c => c.id === m.cableId);
      if (cable) {
        cable.winchOffset = clamp(cable.winchOffset + dx * 0.25, -30, 30);
        m.angle += dx * 0.04;
      }
      return;
    }

    if (Math.abs(dAng) > 0.01) {
      game.input.manualSpinPulse = clamp(dAng * 12, -1.4, 1.4);
    } else if (Math.abs(dx) > 1.5) {
      game.input.manualSpinPulse = clamp(dx * 0.16, -1.4, 1.4);
    }
  });

  canvas.addEventListener('pointerup', () => {
    game.input.dragActive = false;
    game.input.dragMode = null;
  });

  canvas.addEventListener('dblclick', () => {
    game.camera.zoom = 1;
    game.camera.panX = 0;
    game.camera.panY = 0;
    updateCameraLayout();
  });

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    game.camera.zoom = clamp(game.camera.zoom * factor, 0.8, 2.2);
    if (game.camera.zoom <= 1.01) {
      game.camera.panX = 0;
      game.camera.panY = 0;
    }
    updateCameraLayout();
  }, { passive: false });

  // Touch Controls (Tap to select, Swipe L/R to rotate, Pinch to zoom)
  canvas.addEventListener('touchstart', e => {
    audio.unlock();
    if (game.screen !== 'playing') return;
    e.preventDefault();

    if (e.touches.length === 2) {
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      game.input.pinchDist = hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      return;
    }

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const rect = canvas.getBoundingClientRect();
      const sx = t.clientX - rect.left;
      const sy = t.clientY - rect.top;
      const wpt = screenToWorld(sx, sy);
      const hit = findSelectableAtWorld(wpt.x, wpt.y);

      if (hit) {
        game.selectedId = hit.id;
        audio.playClick();
        if (hit.type === 'diverter') {
          hit.state = hit.state === 'left' ? 'right' : 'left';
        }
        updateControlReadout();
      }
      game.input.dragActive = true;
      game.input.dragLastX = sx;
      game.input.dragLastY = sy;
    }
  }, { passive: false });

  canvas.addEventListener('touchmove', e => {
    if (game.screen !== 'playing') return;
    e.preventDefault();

    if (e.touches.length === 2) {
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      if (game.input.pinchDist > 0) {
        const factor = dist / game.input.pinchDist;
        game.camera.zoom = clamp(game.camera.zoom * factor, 0.85, 2.2);
        updateCameraLayout();
      }
      game.input.pinchDist = dist;
      return;
    }

    if (e.touches.length === 1 && game.input.dragActive) {
      const t = e.touches[0];
      const rect = canvas.getBoundingClientRect();
      const sx = t.clientX - rect.left;
      const sy = t.clientY - rect.top;
      const dx = sx - game.input.dragLastX;
      const dy = sy - game.input.dragLastY;
      game.input.dragLastX = sx;
      game.input.dragLastY = sy;

      const m = getMachineById(game.selectedId);
      if (m && m.type === 'winch') {
        const cable = game.cables.find(c => c.id === m.cableId);
        if (cable) {
          cable.winchOffset = clamp(cable.winchOffset + dx * 0.25, -30, 30);
          m.angle += dx * 0.04;
        }
      } else if (Math.abs(dx) > 1.5) {
        game.input.manualSpinPulse = clamp(dx * 0.18, -1.4, 1.4);
      } else if (game.camera.zoom > 1.05) {
        game.camera.panX += dx;
        game.camera.panY += dy;
        updateCameraLayout();
      }
    }
  }, { passive: false });

  canvas.addEventListener('touchend', e => {
    if (e.touches.length < 2) game.input.pinchDist = 0;
    if (e.touches.length === 0) game.input.dragActive = false;
  });

  // Keyboard Controls
  window.addEventListener('keydown', e => {
    audio.unlock();
    if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
      if (game.screen === 'playing') {
        pauseGame();
      } else if (game.screen === 'paused') {
        resumeGame();
      }
      return;
    }

    if (game.screen !== 'playing') return;

    if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') {
      game.input.holdLeft = true;
      setSelectedDirection(-1, false);
    } else if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight') {
      game.input.holdRight = true;
      setSelectedDirection(1, false);
    } else if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) toggleSelectedActive();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      cycleMachine(e.shiftKey ? -1 : 1);
    } else if (e.key === 'r' || e.key === 'R') {
      restartCurrentLevel();
    }
  });

  window.addEventListener('keyup', e => {
    if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') {
      game.input.holdLeft = false;
    } else if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight') {
      game.input.holdRight = false;
    }
  });

  // ------------------------------------------------------------------------
  // ON-SCREEN UI BUTTON BINDINGS
  // ------------------------------------------------------------------------
  function bindHoldButton(btn, onStart, onEnd) {
    const start = e => {
      e.preventDefault();
      audio.unlock();
      btn.classList.add('is-active');
      onStart();
    };
    const end = () => {
      btn.classList.remove('is-active');
      onEnd();
    };
    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointerleave', end);
    btn.addEventListener('pointercancel', end);
  }

  bindHoldButton(
    ui.btnRotateLeft,
    () => {
      game.input.holdLeft = true;
      setSelectedDirection(-1, false);
    },
    () => {
      game.input.holdLeft = false;
    }
  );

  bindHoldButton(
    ui.btnRotateRight,
    () => {
      game.input.holdRight = true;
      setSelectedDirection(1, false);
    },
    () => {
      game.input.holdRight = false;
    }
  );

  ui.btnStartStop.addEventListener('click', () => {
    audio.unlock();
    toggleSelectedActive();
  });

  ui.btnPrevMachine.addEventListener('click', () => {
    audio.unlock();
    cycleMachine(-1);
  });

  ui.btnNextMachine.addEventListener('click', () => {
    audio.unlock();
    cycleMachine(1);
  });

  ui.btnZoomIn.addEventListener('click', () => {
    game.camera.zoom = clamp(game.camera.zoom * 1.15, 0.8, 2.2);
    updateCameraLayout();
  });
  ui.btnZoomOut.addEventListener('click', () => {
    game.camera.zoom = clamp(game.camera.zoom * 0.87, 0.8, 2.2);
    if (game.camera.zoom <= 1.01) {
      game.camera.panX = 0;
      game.camera.panY = 0;
    }
    updateCameraLayout();
  });
  ui.btnZoomReset.addEventListener('click', () => {
    game.camera.zoom = 1;
    game.camera.panX = 0;
    game.camera.panY = 0;
    updateCameraLayout();
  });

  function restartCurrentLevel() {
    audio.unlock();
    audio.playClick();
    game.attempts++;
    startLevel(game.currentLevelIdx, true);
  }

  function pauseGame() {
    if (game.screen !== 'playing') return;
    audio.playClick();
    ui.pauseLevelInfo.textContent = `Level ${game.level.id} — ${game.level.title}`;
    setScreen('paused');
  }

  function resumeGame() {
    if (game.screen !== 'paused') return;
    audio.playClick();
    setScreen('playing');
  }

  ui.btnResetLevel.addEventListener('click', restartCurrentLevel);
  ui.btnHudPause.addEventListener('click', pauseGame);
  ui.btnPauseBottom.addEventListener('click', pauseGame);
  ui.btnDismissHint.addEventListener('click', () => ui.levelHintToast.classList.add('hidden'));

  function toggleSoundGlobal() {
    audio.unlock();
    saveData.settings.soundEnabled = !saveData.settings.soundEnabled;
    ui.optSound.checked = saveData.settings.soundEnabled;
    writeSave(saveData);
    refreshMenuProgress();
    audio.playClick();
  }

  ui.btnHudSound.addEventListener('click', toggleSoundGlobal);
  ui.btnMenuSound.addEventListener('click', toggleSoundGlobal);

  // Main Menu & Modals
  ui.btnPlay.addEventListener('click', () => {
    audio.unlock();
    audio.playClick();
    startLevel(saveData.unlockedLevel - 1);
  });

  ui.btnLevelSelect.addEventListener('click', () => {
    audio.unlock();
    audio.playClick();
    renderLevelGrid();
    ui.levelSelectModal.classList.remove('hidden');
  });
  ui.btnCloseLevels.addEventListener('click', () => {
    audio.playClick();
    ui.levelSelectModal.classList.add('hidden');
  });

  ui.btnHowToPlay.addEventListener('click', () => {
    audio.unlock();
    audio.playClick();
    ui.howToPlayModal.classList.remove('hidden');
  });
  ui.btnCloseHowTo.addEventListener('click', () => {
    audio.playClick();
    ui.howToPlayModal.classList.add('hidden');
  });
  ui.btnManualOk.addEventListener('click', () => {
    audio.playClick();
    ui.howToPlayModal.classList.add('hidden');
  });

  function openSettings() {
    audio.unlock();
    audio.playClick();
    ui.optSound.checked = saveData.settings.soundEnabled;
    ui.optSfxVol.value = String(Math.round(saveData.settings.sfxVolume * 100));
    ui.optAmbience.checked = saveData.settings.windAmbience;
    ui.optShake.checked = saveData.settings.screenShake;
    ui.settingsModal.classList.remove('hidden');
  }

  ui.btnSettings.addEventListener('click', openSettings);
  ui.btnPauseSettings.addEventListener('click', openSettings);

  function closeAndSaveSettings() {
    saveData.settings.soundEnabled = ui.optSound.checked;
    saveData.settings.sfxVolume = clamp(Number(ui.optSfxVol.value) / 100, 0, 1);
    saveData.settings.windAmbience = ui.optAmbience.checked;
    saveData.settings.screenShake = ui.optShake.checked;
    writeSave(saveData);
    refreshMenuProgress();
    audio.playClick();
    ui.settingsModal.classList.add('hidden');
  }

  ui.btnCloseSettings.addEventListener('click', closeAndSaveSettings);
  ui.btnSettingsDone.addEventListener('click', closeAndSaveSettings);

  ui.btnResetSave.addEventListener('click', () => {
    if (window.confirm('Reset all unlocked levels, stars, and best times?')) {
      saveData = defaultSave();
      writeSave(saveData);
      refreshMenuProgress();
      renderLevelGrid();
      audio.playClick();
    }
  });

  // Pause Actions
  ui.btnResume.addEventListener('click', resumeGame);
  ui.btnPauseRestart.addEventListener('click', restartCurrentLevel);
  ui.btnPauseMenu.addEventListener('click', () => {
    audio.playClick();
    game.level = null;
    setScreen('menu');
  });

  // Victory Actions
  ui.btnNextLevel.addEventListener('click', () => {
    audio.playClick();
    if (game.currentLevelIdx + 1 < LEVELS.length) {
      startLevel(game.currentLevelIdx + 1);
    }
  });
  ui.btnReplay.addEventListener('click', () => {
    audio.playClick();
    startLevel(game.currentLevelIdx, false);
  });
  ui.btnVictoryMenu.addEventListener('click', () => {
    audio.playClick();
    game.level = null;
    setScreen('menu');
  });

  // Fail Actions
  ui.btnRetry.addEventListener('click', restartCurrentLevel);
  ui.btnFailMenu.addEventListener('click', () => {
    audio.playClick();
    game.level = null;
    setScreen('menu');
  });

  // ------------------------------------------------------------------------
  // MAIN GAME LOOP (requestAnimationFrame + Delta-Time)
  // ------------------------------------------------------------------------
  let lastTime = performance.now();
  let hudTick = 0;

  function loop(now) {
    const rawDt = (now - lastTime) * 0.001;
    lastTime = now;
    const dt = Math.min(rawDt, 0.05);

    audio.stepCooldowns(dt);
    game.waterWavePhase += dt * 3.2;

    if (game.screen === 'playing' && game.level) {
      game.elapsed += dt;
      updateWind(dt);
      updateGearsAndPumps(dt);
      updateCables(dt);
      updateReservoirs(dt);
      updateParcels(dt);
      updateParticlesAndWeather(dt);
      checkLevelOutcome();

      hudTick += dt;
      if (hudTick >= 0.08) {
        hudTick = 0;
        updateHUD();
      }
      audio.updateAmbience(game.wind.strength, true);
    } else {
      // Ambient snow & menu animation even when paused/menu
      updateParticlesAndWeather(dt * 0.7);
      audio.updateAmbience(0, false);
    }

    render();
    requestAnimationFrame(loop);
  }

  // Boot sequence
  resizeCanvas();
  setScreen('menu');
  requestAnimationFrame(loop);
})();
