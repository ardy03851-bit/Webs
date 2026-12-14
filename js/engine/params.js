/**
 * params.js — the brush parameter schema.
 *
 * Every brush is one flat object of numbers/strings/enums. This single
 * description table drives (a) engine defaults, (b) the tuning panel UI,
 * (c) preset serialisation and (d) the range clamps, so a preset can never
 * drift out of sync with the controls.
 * @module engine/params
 */

export const GROUPS = [
  { id: 'tip', label: 'Tip shape', icon: 'circle-dot' },
  { id: 'dynamic', label: 'Dynamics', icon: 'gauge' },
  { id: 'flow', label: 'Ink & flow', icon: 'droplet' },
  { id: 'bristle', label: 'Bristles', icon: 'lines' },
  { id: 'nib', label: 'Nib', icon: 'pen' },
  { id: 'wet', label: 'Water', icon: 'waves' },
  { id: 'paint', label: 'Paint body', icon: 'layer' },
  { id: 'smudge', label: 'Smudge', icon: 'finger' },
  { id: 'color', label: 'Colour dynamics', icon: 'palette' },
];

/**
 * key → definition.
 * type: num | bool | enum ;  show: modes this parameter is meaningful for.
 */
export const PARAMS = {
  mode: {
    type: 'enum', label: 'Render mode', group: 'tip',
    options: [
      ['ribbon', 'Ribbon / spline'],
      ['stamp', 'Stamp'],
      ['bristle', 'Bristle bundle'],
      ['airbrush', 'Airbrush'],
      ['watercolor', 'Watercolour'],
      ['impasto', 'Impasto (relief)'],
      ['smudge', 'Smudge'],
      ['eraser', 'Eraser'],
    ],
    default: 'stamp',
    show: () => false,
  },

  // ---- tip geometry -------------------------------------------------------
  size: { type: 'num', label: 'Size', min: 1, max: 400, step: 1, unit: 'px', group: 'tip', default: 26 },
  minSize: { type: 'num', label: 'Min size', min: 0.01, max: 1, step: 0.01, group: 'tip', default: 0.18, hint: 'Tip width at zero pressure' },
  hardness: { type: 'num', label: 'Hardness', min: 0, max: 1, step: 0.01, group: 'tip', default: 0.75 },
  roundness: { type: 'num', label: 'Roundness', min: 0.03, max: 1, step: 0.01, group: 'tip', default: 1 },
  angle: { type: 'num', label: 'Tip angle', min: 0, max: 180, step: 1, unit: '°', group: 'tip', default: 0 },
  angleMode: {
    type: 'enum', label: 'Angle follows', group: 'tip', default: 'auto',
    options: [['auto', 'Travel direction'], ['fixed', 'Fixed'], ['azimuth', 'Pen azimuth'], ['tilt', 'Pen tilt plane']],
  },
  spacing: { type: 'num', label: 'Spacing', min: 0.02, max: 1.4, step: 0.01, group: 'tip', default: 0.16, hint: 'Distance between dabs, as a fraction of tip size' },
  scatter: { type: 'num', label: 'Scatter', min: 0, max: 1.5, step: 0.01, group: 'tip', default: 0 },
  jitterSize: { type: 'num', label: 'Size jitter', min: 0, max: 1, step: 0.01, group: 'tip', default: 0 },
  jitterAlpha: { type: 'num', label: 'Alpha jitter', min: 0, max: 1, step: 0.01, group: 'tip', default: 0 },
  jitterAngle: { type: 'num', label: 'Angle jitter', min: 0, max: 1, step: 0.01, group: 'tip', default: 0 },
  edgeRough: { type: 'num', label: 'Edge roughness', min: 0, max: 1, step: 0.01, group: 'tip', default: 0 },
  taperIn: { type: 'num', label: 'Taper in', min: 0, max: 1, step: 0.01, group: 'tip', default: 0.3 },
  taperOut: { type: 'num', label: 'Taper out', min: 0, max: 1, step: 0.01, group: 'tip', default: 0.45 },

  // ---- dynamics -----------------------------------------------------------
  pSize: { type: 'num', label: 'Pressure → size', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0.9 },
  pSizeCurve: {
    type: 'enum', label: 'Size curve', group: 'dynamic', default: 'soft',
    options: [['linear', 'Linear'], ['soft', 'Soft'], ['firm', 'Firm'], ['expose', 'Exposed'], ['multiply', 'Multiplied'], ['s-curve', 'S-curve'], ['step', 'Hard step'], ['log', 'Log']],
  },
  pAlpha: { type: 'num', label: 'Pressure → opacity', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0.4 },
  pAlphaCurve: {
    type: 'enum', label: 'Opacity curve', group: 'dynamic', default: 'firm',
    options: [['linear', 'Linear'], ['soft', 'Soft'], ['firm', 'Firm'], ['expose', 'Exposed'], ['multiply', 'Multiplied'], ['s-curve', 'S-curve'], ['step', 'Hard step'], ['log', 'Log']],
  },
  speedSize: { type: 'num', label: 'Speed → thin', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0 },
  speedAlpha: { type: 'num', label: 'Speed → fade', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0 },
  tiltRound: { type: 'num', label: 'Tilt → flatness', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0 },
  azimuthAngle: { type: 'num', label: 'Azimuth → angle', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0 },
  stabilizer: { type: 'num', label: 'Stabiliser', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0.35 },
  autoSpeed: { type: 'num', label: 'Auto release', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0.8, hint: 'Relaxes the stabiliser while you move fast' },
  lead: { type: 'num', label: 'Lag compensation', min: 0, max: 1, step: 0.01, group: 'dynamic', default: 0.2 },
  minSpeed: { type: 'num', label: 'Speed reference', min: 30, max: 4000, step: 10, unit: 'px/s', group: 'dynamic', default: 900 },

  // ---- flow ---------------------------------------------------------------
  flow: { type: 'num', label: 'Flow', min: 0.005, max: 1, step: 0.005, group: 'flow', default: 0.85 },
  opacity: { type: 'num', label: 'Stroke opacity', min: 0.02, max: 1, step: 0.01, group: 'flow', default: 1 },
  buildUp: { type: 'bool', label: 'Overlap builds up', group: 'flow', default: true },
  rate: { type: 'num', label: 'Spray rate', min: 0, max: 420, step: 1, unit: '/s', group: 'flow', default: 0, hint: '0 = dabs are placed by distance only' },
  blend: {
    type: 'enum', label: 'Blend mode', group: 'flow', default: 'source-over',
    options: [
      ['source-over', 'Normal'], ['multiply', 'Multiply'], ['darken', 'Darken'],
      ['color-burn', 'Colour burn'], ['overlay', 'Overlay'], ['soft-light', 'Soft light'],
      ['screen', 'Screen'], ['lighten', 'Lighten'],
    ],
  },
  grain: { type: 'num', label: 'Grain', min: 0, max: 1, step: 0.01, group: 'flow', default: 0 },
  grainScale: { type: 'num', label: 'Grain scale', min: 0.2, max: 5, step: 0.05, group: 'flow', default: 1 },
  tooth: { type: 'num', label: 'Paper tooth', min: 0, max: 1, step: 0.01, group: 'flow', default: 0, hint: 'Catches of the paper texture break up the mark' },

  // ---- bristles -----------------------------------------------------------
  bristles: { type: 'num', label: 'Bristle count', min: 0, max: 96, step: 1, group: 'bristle', default: 0 },
  bristleSpread: { type: 'num', label: 'Spread', min: 0, max: 1.6, step: 0.01, group: 'bristle', default: 0.85 },
  bristleSize: { type: 'num', label: 'Bristle size', min: 0.04, max: 1, step: 0.01, group: 'bristle', default: 0.3 },
  bristleAlpha: { type: 'num', label: 'Bristle alpha', min: 0.02, max: 1, step: 0.01, group: 'bristle', default: 0.5 },
  bristleJitter: { type: 'num', label: 'Bristle wobble', min: 0, max: 1, step: 0.01, group: 'bristle', default: 0.35 },
  bristleCurve: { type: 'num', label: 'Bristle drag', min: 0, max: 1, step: 0.01, group: 'bristle', default: 0.25, hint: 'How far bristles lag behind a direction change' },
  carrier: { type: 'num', label: 'Wash under bristles', min: 0, max: 1, step: 0.01, group: 'bristle', default: 0.18 },

  // ---- nib (ribbon) -------------------------------------------------------
  nibOn: { type: 'bool', label: 'Broad nib', group: 'nib', default: false },
  nibWidth: { type: 'num', label: 'Nib width', min: 0.15, max: 3, step: 0.01, group: 'nib', default: 1 },
  nibAngle: { type: 'num', label: 'Nib angle', min: 0, max: 180, step: 1, unit: '°', group: 'nib', default: 40 },
  nibLag: { type: 'num', label: 'Nib drag', min: 0, max: 1, step: 0.01, group: 'nib', default: 0.3 },
  nibThick: { type: 'num', label: 'Nib thickness', min: 0.02, max: 1, step: 0.01, group: 'nib', default: 0.16 },
  ribbonRough: { type: 'num', label: 'Edge wobble', min: 0, max: 1, step: 0.01, group: 'nib', default: 0 },

  // ---- watercolour --------------------------------------------------------
  wash: { type: 'num', label: 'Wash alpha', min: 0.01, max: 0.6, step: 0.005, group: 'wet', default: 0.09 },
  bleed: { type: 'num', label: 'Bleed', min: 0, max: 1, step: 0.01, group: 'wet', default: 0.4 },
  edgeDarken: { type: 'num', label: 'Edge darkening', min: 0, max: 1, step: 0.01, group: 'wet', default: 0.55 },
  granulation: { type: 'num', label: 'Granulation', min: 0, max: 1, step: 0.01, group: 'wet', default: 0.35 },
  blooms: { type: 'num', label: 'Blooms', min: 0, max: 1, step: 0.01, group: 'wet', default: 0.2 },

  // ---- paint body ---------------------------------------------------------
  paintLoad: { type: 'num', label: 'Paint load', min: 0, max: 1, step: 0.01, group: 'paint', default: 0.75 },
  relief: { type: 'num', label: 'Relief', min: 0, max: 1, step: 0.01, group: 'paint', default: 0.85 },
  gloss: { type: 'num', label: 'Gloss', min: 0, max: 1, step: 0.01, group: 'paint', default: 0.5 },
  mix: { type: 'num', label: 'Wet mixing', min: 0, max: 1, step: 0.01, group: 'paint', default: 0.2 },
  streaks: { type: 'num', label: 'Bristle streaks', min: 0, max: 1, step: 0.01, group: 'paint', default: 0.5 },
  opacityRamp: { type: 'num', label: 'Dab opacity', min: 0.05, max: 1, step: 0.01, group: 'paint', default: 0.95 },

  // ---- smudge -------------------------------------------------------------
  smudge: { type: 'num', label: 'Smudge', min: 0, max: 1, step: 0.01, group: 'smudge', default: 0.75 },
  smear: { type: 'num', label: 'Soften', min: 0, max: 1, step: 0.01, group: 'smudge', default: 0.5 },
  pick: { type: 'num', label: 'Pick up', min: 0, max: 1, step: 0.01, group: 'smudge', default: 0.2 },

  // ---- colour dynamics ----------------------------------------------------
  hueJitter: { type: 'num', label: 'Hue jitter', min: 0, max: 40, step: 0.5, unit: '°', group: 'color', default: 0 },
  satJitter: { type: 'num', label: 'Saturation jitter', min: 0, max: 1, step: 0.01, group: 'color', default: 0 },
  valJitter: { type: 'num', label: 'Value jitter', min: 0, max: 1, step: 0.01, group: 'color', default: 0 },
  pressureTint: { type: 'num', label: 'Pressure → density', min: 0, max: 1, step: 0.01, group: 'color', default: 0, hint: 'Graphite darkens (and later shines) under load' },
  colorPer: {
    type: 'enum', label: 'Jitter cadence', group: 'color', default: 'stamp',
    options: [['stamp', 'Every dab'], ['stroke', 'Every stroke'], ['slow', 'Drifting']],
  },
};

export const DEFAULTS = Object.fromEntries(
  Object.entries(PARAMS).map(([k, d]) => [k, d.default]),
);

/** Clamp / coerce a brush object through the schema. */
export function normalizeBrush(brush) {
  const out = { ...brush };
  for (const [key, def] of Object.entries(PARAMS)) {
    const raw = out[key];
    if (raw === undefined) {
      out[key] = def.default;
      continue;
    }
    if (def.type === 'num') {
      let v = Number(raw);
      if (!Number.isFinite(v)) v = def.default;
      out[key] = Math.min(def.max, Math.max(def.min, v));
    } else if (def.type === 'bool') {
      out[key] = !!raw;
    } else {
      const ok = def.options.some(([v]) => v === raw);
      out[key] = ok ? raw : def.default;
    }
  }
  return out;
}

/** Params that make sense for a given render mode (drives UI filtering). */
export function visibleFor(key, mode) {
  const def = PARAMS[key];
  if (!def || key === 'mode') return false;
  const wet = ['watercolor'];
  const paint = ['impasto'];
  const bristle = ['bristle', 'stamp', 'watercolor', 'impasto', 'airbrush'];
  const nib = ['ribbon'];
  const smudge = ['smudge'];
  switch (def.group) {
    case 'wet': return wet.includes(mode);
    case 'paint':
      if (key === 'mix') return paint.includes(mode) || mode === 'watercolor';
      return paint.includes(mode);
    case 'bristle': return bristle.includes(mode) && mode !== 'watercolor';
    case 'nib': return nib.includes(mode);
    case 'smudge': return smudge.includes(mode);
    default: return true;
  }
}
