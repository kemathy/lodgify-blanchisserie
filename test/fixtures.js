import { DEFAULT_ITEMS, defaultSite, normalizeConfig } from '../src/config.js';

export const KB_STOCK = { parure160: 8, drap160: 8, taie: 8, parure90: 16, drap90: 16, grande: 32, petite: 32, main: 16, tapis: 8, torchon: 12 };

export function site(id = 'pins', extra = {}) {
  return { ...defaultSite(id, extra.name ?? 'Gîte Test'), stock: { ...KB_STOCK }, ...extra,
    laundry: { ...defaultSite(id).laundry, to: ['blanchisserie@exemple.fr'], cc: ['hote@exemple.fr'], greeting: 'Bonjour Madame,', signature: 'Hôte', ...(extra.laundry ?? {}) } };
}

export function property(id = '10', extra = {}) {
  return { id, name: extra.name ?? 'Gîte Test', siteId: 'pins', enabled: true, bedsDouble: 2, bedsSingle: 4, qty: {}, ...extra };
}

export function config(extra = {}) {
  return normalizeConfig({
    general: { mailFrom: 'hote@exemple.fr', mailFromName: 'Gîte Test', alertTo: ['hote@exemple.fr'] },
    items: DEFAULT_ITEMS,
    sites: [site()],
    properties: { 10: property('10') },
    ...extra,
  });
}
