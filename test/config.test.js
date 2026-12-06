import { describe, expect, it } from 'vitest';
import { DEFAULT_ITEMS, defaultSite, emails, normalizeConfig, siteProperties, slug } from '../src/config.js';

describe('configuration', () => {
  it('fournit des valeurs par défaut', () => {
    const c = normalizeConfig(null);
    expect(c.items.map((i) => i.key)).toEqual(DEFAULT_ITEMS.map((i) => i.key));
    expect(c.general).toMatchObject({ sendFrom: 9, sendUntil: 19, alertTo: [] });
    expect(c.sites).toEqual([]);
  });

  it('borne les règles de calcul', () => {
    expect(normalizeConfig({ calc: { fillOrder: 'x', infants: 'y', unknownGuests: '99', pairAdults: false } }).calc)
      .toEqual({ pairAdults: false, smallGroupOneDouble: true, fillOrder: 'singles', infants: 'ignore', unknownGuests: 40 });
  });

  it('nettoie les saisies', () => {
    expect(emails('a@b.fr; pas-un-mail, c@d.com')).toEqual(['a@b.fr', 'c@d.com']);
    expect(slug('Le Gîte des Pins !')).toBe('le-gite-des-pins');
    const c = normalizeConfig({
      sites: [{ ...defaultSite('pins', 'Pins'), noticeDays: '99', stock: { grande: '32', inconnu: 4 }, laundry: { to: 'x@y.fr', smsTo: '0612', smsSender: 'Les Pins!' } }],
      properties: { 10: { siteId: 'pins', enabled: true, bedsDouble: '2', qty: { main: '3', torchon: '' } }, 11: { siteId: 'nulle-part', enabled: true } },
    });
    const site = c.sites[0];
    expect(site.noticeDays).toBe(10);
    expect(site.stock.grande).toBe(32);
    expect(site.stock.inconnu).toBeUndefined();
    expect(site.laundry.to).toEqual(['x@y.fr']);
    expect(site.laundry.smsTo).toBe('');
    expect(site.laundry.smsSender).toBe('LesPins');
    expect(c.properties['10']).toMatchObject({ enabled: true, bedsDouble: 2, qty: { main: 3 } });
    expect(c.properties['11']).toMatchObject({ enabled: false, siteId: '' });
    expect(siteProperties(c, 'pins').map((p) => p.id)).toEqual(['10']);
  });

  it('dédoublonne les articles', () => {
    const c = normalizeConfig({ items: [{ label: 'Torchon', basis: 'stay', qty: 3 }, { key: 'torchon', label: 'Doublon' }, { label: 'Alèse', basis: 'bed', qty: 1 }] });
    expect(c.items).toEqual([
      { key: 'torchon', label: 'Torchon', basis: 'stay', qty: 3 },
      { key: 'alese', label: 'Alèse', basis: 'bed', qty: 1 },
    ]);
  });
});
