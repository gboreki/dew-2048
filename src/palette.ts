export interface PigmentStyle {
  value: number;
  name: string;
  base: string;
  core: string;
  edge: string;
  bleed: string;
  ink: string;
  highlightOpacity: number;
  glow?: string;
}

export const PIGMENT_SCALE: PigmentStyle[] = [
  {
    value: 2,
    name: 'Morning Dew',
    base: '#cfe2d2',
    core: '#e2efe4',
    edge: '#8eb197',
    bleed: 'rgba(154, 194, 163, 0.36)',
    ink: '#2d4534',
    highlightOpacity: 0.52,
  },
  {
    value: 4,
    name: 'Celadon Leaf',
    base: '#a9ccb2',
    core: '#c4dfc9',
    edge: '#689577',
    bleed: 'rgba(117, 170, 134, 0.42)',
    ink: '#1f3a29',
    highlightOpacity: 0.48,
  },
  {
    value: 8,
    name: 'Sunlit Apricot',
    base: '#ebbf8d',
    core: '#f6d6b0',
    edge: '#c28344',
    bleed: 'rgba(232, 173, 108, 0.45)',
    ink: '#4d2c11',
    highlightOpacity: 0.46,
  },
  {
    value: 16,
    name: 'Terracotta',
    base: '#de8d68',
    core: '#eeaa88',
    edge: '#ad5332',
    bleed: 'rgba(218, 121, 79, 0.46)',
    ink: '#fff8f0',
    highlightOpacity: 0.42,
  },
  {
    value: 32,
    name: 'Poppy Vermilion',
    base: '#d4614f',
    core: '#e6806e',
    edge: '#9c3224',
    bleed: 'rgba(212, 92, 74, 0.48)',
    ink: '#fff8f2',
    highlightOpacity: 0.4,
  },
  {
    value: 64,
    name: 'Hibiscus Rose',
    base: '#b63e52',
    core: '#d15a6e',
    edge: '#7c1c2f',
    bleed: 'rgba(182, 62, 82, 0.48)',
    ink: '#fff7f8',
    highlightOpacity: 0.38,
  },
  {
    value: 128,
    name: 'Saffron Ochre',
    base: '#e1b84c',
    core: '#f2d275',
    edge: '#a87d1a',
    bleed: 'rgba(225, 184, 76, 0.48)',
    ink: '#3a2909',
    highlightOpacity: 0.5,
  },
  {
    value: 256,
    name: 'Amber Honey',
    base: '#d8952e',
    core: '#ebb254',
    edge: '#995e0b',
    bleed: 'rgba(216, 149, 46, 0.5)',
    ink: '#fffaf0',
    highlightOpacity: 0.46,
    glow: 'rgba(216, 149, 46, 0.28)',
  },
  {
    value: 512,
    name: 'Wisteria Plum',
    base: '#845f99',
    core: '#a17bb8',
    edge: '#533269',
    bleed: 'rgba(132, 95, 153, 0.48)',
    ink: '#fcf7ff',
    highlightOpacity: 0.42,
    glow: 'rgba(132, 95, 153, 0.28)',
  },
  {
    value: 1024,
    name: 'Aizome Indigo',
    base: '#435e87',
    core: '#5e7da9',
    edge: '#213759',
    bleed: 'rgba(67, 94, 135, 0.5)',
    ink: '#f6f3ea',
    highlightOpacity: 0.42,
    glow: 'rgba(67, 94, 135, 0.32)',
  },
  {
    value: 2048,
    name: 'Gilded Gold Leaf',
    base: '#cfa032',
    core: '#f0ca67',
    edge: '#8e620b',
    bleed: 'rgba(226, 178, 56, 0.58)',
    ink: '#fffdf5',
    highlightOpacity: 0.58,
    glow: 'rgba(217, 168, 52, 0.48)',
  },
];

const SUMI_INK: PigmentStyle = {
  value: 4096,
  name: 'Sumi Ink',
  base: '#2b2f36',
  core: '#434954',
  edge: '#14171c',
  bleed: 'rgba(43, 47, 54, 0.52)',
  ink: '#f5dca0',
  highlightOpacity: 0.38,
  glow: 'rgba(217, 168, 52, 0.35)',
};

const PIGMENT_MAP = new Map<number, PigmentStyle>(
  PIGMENT_SCALE.map((p) => [p.value, p])
);

export function getPigment(value: number): PigmentStyle {
  return PIGMENT_MAP.get(value) || SUMI_INK;
}

export function getNumeralFontSize(value: number): number {
  if (value < 100) return 34;
  if (value < 1000) return 28;
  if (value < 10000) return 23;
  return 19;
}
