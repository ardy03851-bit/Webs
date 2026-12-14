/**
 * brushes.js — the shipped brush library.
 *
 * A brush = { id, name, mode, p: { …parameter overrides } }. Nothing else:
 * the engine interprets the parameters, so a user-created brush is exactly the
 * same shape and can be serialised to localStorage.
 * @module engine/brushes
 */

import { normalizeBrush } from './params.js';

export const PRESET_GROUPS = [
  {
    id: 'ink',
    label: 'Ink',
    brushes: [
      {
        id: 'fineliner', name: 'Fineliner', mode: 'ribbon',
        p: {
          size: 6, minSize: 0.55, pSize: 0.35, pSizeCurve: 'linear', hardness: 1,
          taperIn: 0.18, taperOut: 0.3, stabilizer: 0.55, lead: 0.25, flow: 1,
          opacity: 1, edgeRough: 0.05, speedSize: 0.2,
        },
      },
      {
        id: 'brush-pen', name: 'Brush Pen', mode: 'ribbon',
        p: {
          size: 38, minSize: 0.05, pSize: 0.95, pSizeCurve: 'soft', hardness: 1,
          taperIn: 0.55, taperOut: 0.9, ribbonRough: 0.06, edgeRough: 0.1,
          stabilizer: 0.45, lead: 0.3, flow: 1, opacity: 1, speedSize: 0.15,
          pAlpha: 0.2, pAlphaCurve: 'firm',
        },
      },
      {
        id: 'broad-nib', name: 'Broad Nib', mode: 'ribbon',
        p: {
          size: 24, nibOn: true, nibWidth: 1, nibAngle: 40, nibLag: 0.35,
          nibThick: 0.1, pSize: 0.2, taperIn: 0.25, taperOut: 0.4,
          stabilizer: 0.5, flow: 1, opacity: 1, edgeRough: 0.08, tooth: 0.12,
        },
      },
      {
        id: 'dip-pen', name: 'Dip Pen', mode: 'ribbon',
        p: {
          size: 16, nibOn: true, nibWidth: 0.8, nibAngle: 45, nibLag: 0.5,
          nibThick: 0.14, pSize: 0.55, minSize: 0.2, taperIn: 0.4, taperOut: 0.75,
          ribbonRough: 0.3, edgeRough: 0.2, tooth: 0.2, flow: 0.95,
          speedAlpha: 0.25, stabilizer: 0.42, blend: 'multiply',
        },
      },
      {
        id: 'sumi', name: 'Sumi Brush', mode: 'ribbon',
        p: {
          size: 74, minSize: 0.06, pSize: 0.92, pSizeCurve: 'soft', hardness: 0.92,
          edgeRough: 0.55, ribbonRough: 0.5, tooth: 0.5, grain: 0.3,
          taperIn: 0.5, taperOut: 0.7, flow: 0.85, opacity: 0.98,
          blend: 'multiply', stabilizer: 0.4, speedAlpha: 0.3,
        },
      },
      {
        id: 'technical', name: 'Technical', mode: 'ribbon',
        p: {
          size: 3.5, minSize: 1, pSize: 0.08, hardness: 1, taperIn: 0, taperOut: 0.05,
          stabilizer: 0.72, lead: 0.1, autoSpeed: 0.4, flow: 1, opacity: 1,
        },
      },
    ],
  },
  {
    id: 'pencil',
    label: 'Dry media',
    brushes: [
      {
        id: 'graphite', name: 'Graphite', mode: 'bristle',
        p: {
          size: 14, minSize: 0.5, pSize: 0.75, hardness: 0.55, spacing: 0.1,
          bristles: 26, bristleSpread: 0.8, bristleSize: 0.3, bristleAlpha: 0.5,
          bristleJitter: 0.35, carrier: 0.22, grain: 0.55, tooth: 0.42,
          flow: 0.5, opacity: 0.95, blend: 'multiply', pAlpha: 0.55,
          pressureTint: 0.45, taperOut: 0.25, tiltRound: 0.55, azimuthAngle: 0.6,
          roundness: 0.85, speedAlpha: 0.15,
        },
      },
      {
        id: 'charcoal', name: 'Charcoal Stick', mode: 'bristle',
        p: {
          size: 46, minSize: 0.6, pSize: 0.5, hardness: 0.32, spacing: 0.14,
          bristles: 44, bristleSpread: 1.15, bristleSize: 0.34, bristleAlpha: 0.4,
          bristleJitter: 0.7, bristleCurve: 0.5, carrier: 0.3, scatter: 0.18,
          jitterSize: 0.3, grain: 0.7, tooth: 0.78, flow: 0.38, opacity: 0.9,
          blend: 'multiply', pAlpha: 0.65, tiltRound: 0.85, roundness: 0.7,
          azimuthAngle: 0.8, speedAlpha: 0.2,
        },
      },
      {
        id: 'coloured', name: 'Coloured Pencil', mode: 'bristle',
        p: {
          size: 20, minSize: 0.7, pSize: 0.5, hardness: 0.7, spacing: 0.09,
          bristles: 20, bristleSpread: 0.75, bristleSize: 0.42, bristleAlpha: 0.5,
          bristleJitter: 0.25, carrier: 0.35, grain: 0.6, tooth: 0.85,
          flow: 0.28, opacity: 0.85, blend: 'multiply', pAlpha: 0.7,
          valJitter: 0.06, hueJitter: 2.5,
        },
      },
      {
        id: 'conte', name: 'Conté Crayon', mode: 'stamp',
        p: {
          size: 30, minSize: 0.8, pSize: 0.45, roundness: 0.4, angleMode: 'tilt',
          tiltRound: 0.85, azimuthAngle: 0.9, hardness: 0.62, spacing: 0.1,
          grain: 0.5, tooth: 0.6, flow: 0.5, opacity: 0.95, blend: 'multiply',
          bristles: 14, bristleSpread: 0.9, bristleSize: 0.3, bristleAlpha: 0.3,
          carrier: 0.5, pAlpha: 0.5,
        },
      },
      {
        id: 'silverpoint', name: 'Conté 4H', mode: 'bristle',
        p: {
          size: 9, minSize: 0.7, pSize: 0.5, hardness: 0.8, spacing: 0.08,
          bristles: 12, bristleSpread: 0.7, bristleSize: 0.26, bristleAlpha: 0.34,
          carrier: 0.15, grain: 0.45, tooth: 0.62, flow: 0.22, opacity: 0.8,
          blend: 'multiply', pAlpha: 0.75, valJitter: 0.05,
        },
      },
    ],
  },
  {
    id: 'marker',
    label: 'Markers',
    brushes: [
      {
        id: 'felt', name: 'Felt Tip', mode: 'ribbon',
        p: {
          size: 20, minSize: 0.75, pSize: 0.28, hardness: 1, taperIn: 0.2,
          taperOut: 0.3, flow: 1, opacity: 0.92, buildUp: false, blend: 'multiply',
          stabilizer: 0.4, speedAlpha: 0.1,
        },
      },
      {
        id: 'chisel', name: 'Chisel Marker', mode: 'ribbon',
        p: {
          size: 26, minSize: 0.85, pSize: 0.15, nibOn: true, nibWidth: 1.15,
          nibThick: 0.5, nibAngle: 30, nibLag: 0.25, hardness: 1, flow: 1,
          opacity: 0.9, buildUp: false, blend: 'multiply', tiltRound: 0.5,
          roundness: 0.45, angleMode: 'azimuth',
        },
      },
      {
        id: 'highlighter', name: 'Highlighter', mode: 'ribbon',
        p: {
          size: 30, minSize: 0.95, pSize: 0.08, hardness: 1, roundness: 0.62,
          angleMode: 'fixed', angle: 8, taperIn: 0, taperOut: 0.1, flow: 0.5,
          opacity: 0.55, buildUp: false, blend: 'multiply', stabilizer: 0.3,
        },
      },
    ],
  },
  {
    id: 'paint',
    label: 'Paint',
    brushes: [
      {
        id: 'round', name: 'Round Brush', mode: 'stamp',
        p: {
          size: 44, minSize: 0.35, pSize: 0.85, hardness: 0.85, spacing: 0.12,
          flow: 0.8, opacity: 1, bristles: 10, bristleSpread: 0.9, bristleSize: 0.22,
          bristleAlpha: 0.25, carrier: 0.55, taperOut: 0.35, grain: 0.12,
          pAlpha: 0.35, jitterAngle: 0.6,
        },
      },
      {
        id: 'flat', name: 'Flat Brush', mode: 'stamp',
        p: {
          size: 60, minSize: 0.5, pSize: 0.6, roundness: 0.22, hardness: 0.8,
          angleMode: 'azimuth', azimuthAngle: 0.9, tiltRound: 0.6, spacing: 0.09,
          flow: 0.75, opacity: 1, bristles: 16, bristleSpread: 1.05,
          bristleSize: 0.18, bristleAlpha: 0.3, carrier: 0.6, jitterAngle: 0.2,
          edgeRough: 0.22, tooth: 0.12,
        },
      },
      {
        id: 'filbert', name: 'Filbert', mode: 'stamp',
        p: {
          size: 50, minSize: 0.4, pSize: 0.75, roundness: 0.5, hardness: 0.75,
          angleMode: 'auto', spacing: 0.1, flow: 0.8, opacity: 1, bristles: 12,
          bristleSpread: 0.95, bristleSize: 0.2, bristleAlpha: 0.28, carrier: 0.5,
          edgeRough: 0.18, taperOut: 0.4,
        },
      },
      {
        id: 'gouache', name: 'Gouache Flat', mode: 'stamp',
        p: {
          size: 52, minSize: 0.7, pSize: 0.45, roundness: 0.3, hardness: 0.93,
          angleMode: 'azimuth', azimuthAngle: 0.85, spacing: 0.08, flow: 0.9,
          opacity: 1, tooth: 0.22, grain: 0.18, bristles: 14, bristleSpread: 1,
          bristleSize: 0.24, bristleAlpha: 0.22, carrier: 0.7, edgeRough: 0.3,
        },
      },
      {
        id: 'impasto', name: 'Impasto Oil', mode: 'impasto',
        p: {
          size: 36, minSize: 0.45, pSize: 0.8, roundness: 0.4, hardness: 0.97,
          angleMode: 'tilt', azimuthAngle: 0.9, tiltRound: 0.6, spacing: 0.07,
          opacityRamp: 1, paintLoad: 0.9, relief: 0.9, gloss: 0.55, mix: 0.35,
          streaks: 0.6, flow: 1, opacity: 1, bristles: 0,
        },
      },
      {
        id: 'knife', name: 'Palette Knife', mode: 'impasto',
        p: {
          size: 90, minSize: 0.7, pSize: 0.4, roundness: 0.1, angleMode: 'fixed',
          angle: 20, hardness: 0.9, spacing: 0.06, opacityRamp: 1, paintLoad: 1,
          relief: 1, gloss: 0.7, mix: 0.5, streaks: 0.85, flow: 1, opacity: 1,
        },
      },
      {
        id: 'acrylic', name: 'Acrylic Wash', mode: 'impasto',
        p: {
          size: 48, minSize: 0.5, pSize: 0.6, roundness: 0.45, hardness: 0.88,
          spacing: 0.09, opacityRamp: 0.85, paintLoad: 0.35, relief: 0.35,
          gloss: 0.2, mix: 0.25, streaks: 0.4, flow: 0.9, opacity: 1,
          angleMode: 'azimuth', azimuthAngle: 0.8, tiltRound: 0.5,
        },
      },
    ],
  },
  {
    id: 'wet',
    label: 'Watercolour',
    brushes: [
      {
        id: 'wc-round', name: 'Watercolour Round', mode: 'watercolor',
        p: {
          size: 52, minSize: 0.3, pSize: 0.85, hardness: 0.55, spacing: 0.1,
          wash: 0.07, bleed: 0.5, edgeDarken: 0.7, granulation: 0.45, blooms: 0.25,
          flow: 0.55, opacity: 1, blend: 'multiply', roundness: 0.78,
          angleMode: 'auto', tooth: 0.25, grain: 0.2, jitterAngle: 0.8,
          taperOut: 0.5, bristles: 8, bristleSpread: 0.9, bristleSize: 0.4,
          bristleAlpha: 0.2,
        },
      },
      {
        id: 'wc-wash', name: 'Wide Wash', mode: 'watercolor',
        p: {
          size: 150, minSize: 0.7, pSize: 0.35, hardness: 0.3, roundness: 0.32,
          angleMode: 'azimuth', azimuthAngle: 0.9, spacing: 0.05, wash: 0.028,
          bleed: 0.85, edgeDarken: 0.45, granulation: 0.6, blooms: 0.4, flow: 0.5,
          opacity: 1, blend: 'multiply', tooth: 0.4, grain: 0.35, edgeRough: 0.7,
          taperIn: 0.2, taperOut: 0.2, speedAlpha: 0.2,
        },
      },
      {
        id: 'wc-mop', name: 'Mop & Granulate', mode: 'watercolor',
        p: {
          size: 96, minSize: 0.4, pSize: 0.7, hardness: 0.42, spacing: 0.07,
          wash: 0.045, bleed: 0.7, edgeDarken: 0.9, granulation: 0.85, blooms: 0.55,
          flow: 0.5, opacity: 1, blend: 'multiply', roundness: 0.6, tooth: 0.5,
          grain: 0.5, edgeRough: 0.85, bristles: 18, bristleSpread: 1.1,
          bristleSize: 0.5, bristleAlpha: 0.18,
        },
      },
    ],
  },
  {
    id: 'effects',
    label: 'Air & effects',
    brushes: [
      {
        id: 'airbrush', name: 'Airbrush', mode: 'airbrush',
        p: {
          size: 70, minSize: 0.5, pSize: 0.55, hardness: 0.28, rate: 260,
          spacing: 0.4, scatter: 0.45, jitterSize: 0.35, flow: 0.05, opacity: 1,
          grain: 0.35, pAlpha: 0.7, pAlphaCurve: 'multiply', blend: 'source-over',
        },
      },
      {
        id: 'speckle', name: 'Fine Speckle', mode: 'airbrush',
        p: {
          size: 26, minSize: 0.6, pSize: 0.3, hardness: 1, rate: 140, spacing: 0.6,
          scatter: 0.9, jitterSize: 0.75, jitterAlpha: 0.5, flow: 0.14, opacity: 1,
          edgeRough: 0.4, pAlpha: 0.6, blend: 'multiply',
        },
      },
      {
        id: 'spatter', name: 'Ink Spatter', mode: 'airbrush',
        p: {
          size: 120, minSize: 0.6, pSize: 0.2, hardness: 0.95, rate: 55,
          spacing: 1.1, scatter: 1.4, jitterSize: 0.9, jitterAlpha: 0.6, flow: 0.3,
          opacity: 1, edgeRough: 0.75, blend: 'multiply', speedAlpha: 0.4,
          valJitter: 0.05,
        },
      },
      {
        id: 'finger', name: 'Smudge Finger', mode: 'smudge',
        p: {
          size: 46, minSize: 0.6, pSize: 0.4, hardness: 0.45, spacing: 0.1,
          smudge: 0.8, smear: 0.55, pick: 0.25, flow: 1, opacity: 1,
        },
      },
      {
        id: 'stump', name: 'Blending Stump', mode: 'smudge',
        p: {
          size: 26, minSize: 0.7, pSize: 0.3, hardness: 0.35, spacing: 0.08,
          smudge: 0.5, smear: 0.85, pick: 0.12, flow: 1, opacity: 1, tooth: 0.2,
        },
      },
      {
        id: 'eraser', name: 'Eraser', mode: 'eraser',
        p: {
          size: 46, minSize: 0.5, pSize: 0.6, hardness: 0.85, spacing: 0.1,
          flow: 1, opacity: 1, taperOut: 0.2, roundness: 1,
        },
      },
      {
        id: 'kneaded', name: 'Kneaded Eraser', mode: 'eraser',
        p: {
          size: 70, minSize: 0.7, pSize: 0.3, hardness: 0.3, spacing: 0.12,
          flow: 0.45, opacity: 1, tooth: 0.3, taperOut: 0.3, roundness: 0.8,
        },
      },
    ],
  },
];

/** All presets keyed by id. */
export const PRESETS = {};
for (const group of PRESET_GROUPS) {
  for (const b of group.brushes) {
    PRESETS[b.id] = normalizeBrush({ id: b.id, name: b.name, group: group.id, mode: b.mode, ...b.p });
  }
}

export function listPresets() {
  return PRESET_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    brushes: g.brushes.map((b) => PRESETS[b.id]),
  }));
}

/** Deep clone a preset so edits never mutate the library. */
export function cloneBrush(id, overrides = {}) {
  const src = PRESETS[id] || PRESETS.fineliner;
  return normalizeBrush({ ...src, ...overrides, id: overrides.id || src.id, name: overrides.name || src.name });
}

export function blankBrush() {
  return normalizeBrush({ id: 'custom', name: 'Custom', group: 'custom', mode: 'stamp' });
}
