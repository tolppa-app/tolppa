// Hakee latauspaikat ja hinnat Digitrafficista (Fintraffic, CC BY 4.0) ja tallentaa koko Suomen tiedot sovellukselle.
import {readFile, writeFile} from 'node:fs/promises';
const API = process.env.API || 'https://afir.digitraffic.fi/api/charging-network/v1';
const OUT = process.env.OUT || 'sivu/data.json';
const ALV = 25.5;
const katu = t => (t || '').replace(/^(\d+\w?), (.+)$/, '$2 $1');   // "9, Katu" muotoon "Katu 9"
const NIMET = {KCH: 'K-Lataus', '001': 'Virta', FIN: 'Virta', WLT: 'Wolttinen', HLN: 'Helen', PLG: 'Plugit', NES: 'Neste', EVE: 'Evenli', FPP: 'Finnpark', 911: 'Porsche', KAR: 'Kärkkäinen', WTY: 'Wattery'};

async function json(url) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, {headers: {'Accept-Encoding': 'gzip', 'Digitraffic-User': 'Tolppa'}, signal: AbortSignal.timeout(120000)});
      if (!r.ok) throw new Error(r.status + ' ' + url);
      return await r.json();
    } catch (e) { if (i === 3) throw e; await new Promise(f => setTimeout(f, 5000 * i)); }
  }
}
// Sivu kerrallaan, 500 riviä sivulla
async function kaikki(polku, kentta) {
  const rivit = []; let cursor = '';
  for (let i = 0; i < 100; i++) {
    const d = await json(`${API}/${polku}${cursor ? '?cursor=' + encodeURIComponent(cursor) : ''}`);
    rivit.push(...d[kentta]); cursor = d.pagination?.nextCursor;
    if (!cursor) return rivit;
  }
  throw new Error('Liikaa sivuja: ' + polku);
}
const snt = v => Math.round(v * 100 + 1e-6) / 100, fi = (v, n = 2) => v.toFixed(n).replace('.', ',');
const klo = t => t.replace(/^0/, '').replace(':00', '').replace(':', '.');
const koko = r => !r?.startTime || (r.startTime === '00:00' && ['23:59', '24:00', '00:00'].includes(r.endTime));

const kesto = s => s % 1800 ? Math.round(s / 60) + ' min' : fi(s / 3600, s % 3600 ? 1 : 0) + (s === 3600 ? ' tunti' : ' tuntia');

// Yksi hinnasto sovelluksen muotoon: w = [alku, loppu, €/kWh, viikonpäivät], x = lisämaksut, l = maksu, joka tulee aina kWh-hinnan päälle
export function hinnasto(t) {
  const vero = c => t.taxIncluded === 'NO' ? c.price * (1 + (c.vat ?? ALV) / 100) : c.price;
  const w = [], x = new Set(); let l = 0;
  for (const e of t.elements || []) {
    const r = e.restrictions || {};
    if (r.reservation || r.minKwh > 0) continue;
    const aika = koko(r) ? '' : ` klo ${klo(r.startTime)}–${klo(r.endTime)}`;
    const min = r.minDuration > 0 ? `yli ${kesto(r.minDuration)}${aika}: ` : '';
    for (const c of e.priceComponents) {
      const v = vero(c); if (!(v > 0)) { if (c.type === 'ENERGY') x.add('kWh-hinnaksi ilmoitettu 0 €'); continue; }
      if (c.type === 'ENERGY' && !(r.minDuration > 0)) w.push([koko(r) ? '00:00' : r.startTime, koko(r) ? '24:00' : r.endTime, snt(v), r.dayOfWeek?.length < 7 ? r.dayOfWeek : null]);
      else if (/TIME/.test(c.type) && v / 60 < 0.005) continue;   // alle puoli senttiä minuutissa
      else if (c.type === 'TIME') (l ||= min ? 0 : 1), x.add(`${min}+${fi(v / 60)} €/min${min ? '' : ' koko latauksen ajan'}`);
      else if (c.type === 'FLAT') (l = 1), x.add(`aloitusmaksu ${fi(v)} €`);
      else if (c.type === 'CONGESTION_TIME') x.add('ruuhkassa voi tulla lisämaksu');
      else if (c.type === 'PARKING_TIME' && !e.priceComponents.some(o => o.type === 'TIME')) x.add(`${min}pysäköinti +${fi(v / 60)} €/min`);
    }
  }
  for (const a of [...x]) if (a.includes('pysäköinti ') && x.has(a.replace('pysäköinti ', ''))) x.delete(a);
  const sama = new Set(w.map(a => a[2])).size === 1;
  return {w: sama ? [['00:00', '24:00', w[0][2], null]] : w, x: [...x].join(', '), l};
}
export function paikka(f, hinnat) {
  const p = f.properties, [lo, la] = f.geometry.coordinates, o = p.operator;
  const n = NIMET[o.partyId] || o.details?.name || o.partyId, g = new Map(); let upd = '';
  for (const e of p.evses) for (const c of e.connectors.slice(0, 1)) {
    const t = [...new Set(c.tariffIds || [])].map(i => hinnat.get(`${o.partyId}*${i}`)).filter(Boolean)
      .sort((a, b) => (b.type === 'AD_HOC_PAYMENT') - (a.type === 'AD_HOC_PAYMENT')).find(t => !/^PROFILE/.test(t.type || ''));
    const h = t ? hinnasto(t) : {w: [], x: '', l: 0}; if (t?.lastUpdated > upd) upd = t.lastUpdated;
    const r = {kw: Math.round((c.maxElectricPower || 0) / 1000), n: 1, c: c.standard === 'CHADEMO' ? 'CHAdeMO' : '', d: c.powerType === 'DC' ? 1 : 0, ...h};
    const k = JSON.stringify([r.kw, r.c, r.d, r.w, r.x]); g.has(k) ? g.get(k).n++ : g.set(k, r);
  }
  const k = siisti(p.address.city || ''), pois = [n, o.details?.name, 'Lataus'];
  let w = (p.name || '').replace(/, ?Finland$/, '');
  for (const s of pois) { w = w.trim(); if (s && (w + ' ').toLowerCase().startsWith(s.toLowerCase() + ' ')) w = w.slice(s.length); }
  // Kaupungin nimi näkyy erikseen, joten se poistetaan paikan nimestä
  w = w.replace(/\bID ?\d+\b/g, '').split(/\s+/).filter(x => x.replace(/[^\p{L}-]/gu, '').toLowerCase() !== k.toLowerCase()).join(' ').replace(/^[\s,\/-]+|[\s,\/-]+$/g, '');
  w = w.charAt(0).toUpperCase() + w.slice(1);
  w = w.replace(/^GmbH IONITY ?/, '');
  const os = siisti(katu(p.address.street));
  return {id: `${o.partyId}-${p.id}`.replace(/[^\w-]/g, '_'), n, w: w || os || k, os, k, at: [+la.toFixed(5), +lo.toFixed(5)], upd: upd.slice(0, 10), g: [...g.values()].sort((a, b) => a.kw - b.kw)};
}
// PORVOO -> Porvoo
const siisti = t => t.trim().replace(/\s+/g, ' ').replace(/^[\p{Lu}\s\d-]{4,}$/u, x => x.toLowerCase().replace(/(^|[\s-])\p{L}/gu, y => y.toUpperCase()));
const sisalla = f => { const [lo, la] = f.geometry?.coordinates || []; return f.properties.address?.countryCode === 'FIN' && lo > 19 && lo < 32 && la > 59.7 && la < 70.2; };
// Pois jäävät taloyhtiöiden ja vuokralaisten laturit, henkilökunnan laturit ja yhtiöiden testilaitteet
const TALO = /^(as|asunto|bost)\b|(^|[\s,(-])(as\.? ?oy|asoy|asunto ?-?(oy|osake)|bostads ?ab|bab)\b|taloyhti|asuinkiinteist|asunnot oy|palveluasun|psoas|asukkaa|asukaspys|vuokralais|vuokraaj/i;
const TYO = /henkilökun|henkilöst|\bstaff\b|\bprivate\b|\byksityinen\b/i, TESTI = /\btest(ing|i)?\b/i;
const pois = f => { const n = f.properties.name || ''; return !/julkinen/i.test(n) && (TALO.test(n) || TYO.test(n)) || TESTI.test(n); };


const [paikat, tariffit] = [await kaikki('locations', 'features'), await kaikki('tariffs', 'tariffs')];
const hinnat = new Map(tariffit.map(t => [`${t.partyId}*${t.id}`, t]));
const tulos = paikat.filter(f => sisalla(f) && !pois(f) && f.properties.evses?.length).map(f => paikka(f, hinnat)).sort((a, b) => a.id < b.id ? -1 : 1);
let vanha = null; try { vanha = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
// Jos tietoja tulee epäilyttävän vähän, vanhat jätetään voimaan
const raja = Number(process.env.VAHINTAAN ?? 3000);
if (tulos.length < raja || (vanha && tulos.length < vanha.paikat.length / 2)) throw new Error(`Vain ${tulos.length} paikkaa, vanhat tiedot säilytetään`);
await writeFile(OUT, JSON.stringify({haettu: new Date().toISOString(), paikat: tulos}));
// Tiedosto tallennetaan projektiin kerran vuorokaudessa, sivulle viedään aina tuorein
const muuttui = !vanha || Date.now() - new Date(vanha.haettu) > 20 * 36e5 || vanha.paikat.length < raja;
if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, `muuttui=${muuttui}\n`, {flag: 'a'});
console.log(`${paikat.length} paikkaa koko maassa, ${tulos.length} mukana, ${tulos.filter(p => !p.g.some(g => g.w.length)).length} ilman kWh-hintaa. Tallennetaan: ${muuttui}`);
