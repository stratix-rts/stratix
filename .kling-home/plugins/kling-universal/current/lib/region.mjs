import { PLUGIN_REGIONS } from './region-data.mjs';

export { PLUGIN_REGIONS };

export const PUBLIC_PLUGIN_PUBLISH_CONFIG = Object.freeze({
  access: 'public',
  registry: 'https://registry.npmjs.org/',
});

export function pluginRegion(id) {
  const region = PLUGIN_REGIONS[id];
  if (!region) throw new Error(`Unknown plugin region: ${id}`);
  return region;
}

export function pluginRegionForPackage(packageName) {
  if (packageName === '@klingai/plugin') return PLUGIN_REGIONS.cn;
  const region = Object.values(PLUGIN_REGIONS).find((item) => item.packageName === packageName);
  if (!region) throw new Error(`Unsupported plugin package name: ${packageName}`);
  return region;
}
