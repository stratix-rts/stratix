export const SURFACE_ORACLE = {
  default: { field: '#0f1116', selected: '#2a3953', hover: '#262b37', 'hover-strong': '#263248', tint: 'rgba(110, 168, 255, 0.10)', ring: '#6ea8ff' },
  aurora: { field: '#060a12', selected: '#284255', hover: '#19273b', 'hover-strong': '#1f3343', tint: 'rgba(125, 211, 252, 0.10)', ring: '#7dd3fc' },
  crimson: { field: '#14090b', selected: '#54292e', hover: '#33191d', 'hover-strong': '#422024', tint: 'rgba(255, 122, 133, 0.10)', ring: '#ff7a85' },
  forest: { field: '#0b120d', selected: '#284633', hover: '#213024', 'hover-strong': '#213829', tint: 'rgba(111, 207, 151, 0.10)', ring: '#6fcf97' },
  mono: { field: '#101010', selected: '#3a3a3a', hover: '#272727', 'hover-strong': '#2e2e2e', tint: 'rgba(215, 215, 215, 0.10)', ring: '#d7d7d7' },
  ocean: { field: '#08111c', selected: '#22415d', hover: '#1a2d43', 'hover-strong': '#1c354d', tint: 'rgba(90, 176, 240, 0.10)', ring: '#5ab0f0' },
  pixel: { field: '#171b33', selected: '#616e9f', hover: '#4c598a', 'hover-strong': '#576495', tint: '#474f6c', ring: '#ffd45e' },
  sunset: { field: '#140d14', selected: '#543532', hover: '#332037', 'hover-strong': '#422a2c', tint: 'rgba(255, 158, 109, 0.10)', ring: '#ff9e6d' },
} as const;

export type SurfaceSkin = keyof typeof SURFACE_ORACLE;
export type SurfaceSemantic = keyof typeof SURFACE_ORACLE.default;

export const SURFACE_SKINS = Object.keys(SURFACE_ORACLE) as SurfaceSkin[];
export const SURFACE_SEMANTICS = Object.keys(SURFACE_ORACLE.default) as SurfaceSemantic[];

export const SURFACE_RATIOS: Record<SurfaceSkin, readonly [hover: number, strong: number, selected: number]> = {
  default: [40, 16, 21],
  aurora: [40, 16, 24],
  crimson: [40, 16, 24],
  forest: [40, 16, 24],
  mono: [40, 12, 18],
  ocean: [40, 18, 26],
  pixel: [19, 27, 34],
  sunset: [40, 16, 24],
};
