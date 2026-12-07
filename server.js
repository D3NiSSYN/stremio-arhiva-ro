const { addonBuilder, serveHTTP } = require('stremio-addon-sdk');

// Cheie gratuita: https://pro.europeana.eu/page/get-api  ("api2demo" merge doar pentru teste)
const KEY = process.env.EUROPEANA_KEY || 'api2demo';
const PORT = process.env.PORT || 7000;
const MAX_PER_CATALOG = 2000;
const PAGE = 100;

// Interogari configurabile (le poti ajusta fara sa schimbi codul)
const SOURCES = [
  {
    kind: 'cinema',
    query: process.env.Q_CINEMA || '"Actualitatea în imagini" OR "Săptămâna în imagini"',
  },
  {
    kind: 'tvr',
    query: process.env.Q_TVR || '"Televiziunea Română" OR "Societatea Română de Televiziune"',
  },
];

const decades = [];
for (let y = 1930; y <= 2010; y += 10) decades.push(`${y}-${y + 9}`);

const manifest = {
  id: 'ro.arhiva.deschisa',
  version: '1.0.0',
  name: 'Arhiva Românească',
  description: 'Jurnale de cinema și înregistrări TVR (1937–2014), licență deschisă CC BY-SA 4.0. Surse: Arhiva Națională de Filme și TVR, via Culturalia/Europeana.',
  resources: ['catalog', 'meta', 'stream'],
  types: ['movie'],
  idPrefixes: ['roarh_'],
  catalogs: [
    {
      type: 'movie',
      id: 'ro-cinema',
      name: 'Jurnale de cinema (1937–1973)',
      extra: [
        { name: 'genre', options: decades, isRequired: false },
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
      ],
    },
    {
      type: 'movie',
      id: 'ro-tvr',
      name: 'Arhiva TVR',
      extra: [
        { name: 'genre', options: decades, isRequired: false },
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
      ],
    },
  ],
};

const items = new Map(); // id -> item
let byKind = { cinema: [], tvr: [] };

const norm = (s) =>
  (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function toItem(rec, kind) {
  const url = (rec.edmIsShownBy && rec.edmIsShownBy[0]) || null;
  if (!url) return null;
  const title = (rec.title && rec.title[0]) || 'Fără titlu';
  let year = rec.year && parseInt(rec.year[0], 10);
  if (!year) {
    const m = title.match(/(19|20)\d{2}/);
    year = m ? parseInt(m[0], 10) : null;
  }
  return {
    id: 'roarh_' + rec.id.replace(/[^A-Za-z0-9]/g, '_'),
    kind,
    name: title,
    year,
    url,
    poster: (rec.edmPreview && rec.edmPreview[0]) || undefined,
    description: (rec.dcDescription && rec.dcDescription[0]) || '',
    link: rec.guid,
  };
}

async function harvest(source) {
  const out = [];
  let cursor = '*';
  while (out.length < MAX_PER_CATALOG && cursor) {
    const params = new URLSearchParams({
      wskey: KEY,
      query: source.query,
      rows: String(PAGE),
      cursor,
      profile: 'standard',
    });
    params.append('qf', 'TYPE:VIDEO');
    params.append('qf', 'REUSABILITY:open');
    params.append('qf', 'COUNTRY:romania');
    const res = await fetch('https://api.europeana.eu/record/v2/search.json?' + params);
    if (!res.ok) throw new Error(`Europeana ${res.status}`);
    const data = await res.json();
    for (const rec of data.items || []) {
      const it = toItem(rec, source.kind);
      if (it) out.push(it);
    }
    cursor = data.nextCursor;
    if (!data.items || data.items.length === 0) break;
  }
  return out;
}

async function refresh() {
  try {
    const next = { cinema: [], tvr: [] };
    for (const s of SOURCES) {
      const list = await harvest(s);
      list.sort((a, b) => (a.year || 9999) - (b.year || 9999));
      next[s.kind] = list;
      list.forEach((it) => items.set(it.id, it));
    }
    byKind = next;
    console.log(`Incarcate: ${next.cinema.length} cinema, ${next.tvr.length} TVR`);
  } catch (e) {
    console.error('Eroare la incarcare (se pastreaza cache-ul vechi):', e.message);
  }
}

const builder = new addonBuilder(manifest);

const toMeta = (it) => ({
  id: it.id,
  type: 'movie',
  name: it.name,
  poster: it.poster,
  posterShape: 'landscape',
  releaseInfo: it.year ? String(it.year) : undefined,
  description: it.description,
  links: it.link ? [{ name: 'Culturalia / Europeana', category: 'source', url: it.link }] : [],
});

builder.defineCatalogHandler(({ id, extra }) => {
  const kind = id === 'ro-tvr' ? 'tvr' : 'cinema';
  let list = byKind[kind];
  if (extra && extra.genre) {
    const [from, to] = extra.genre.split('-').map(Number);
    list = list.filter((it) => it.year && it.year >= from && it.year <= to);
  }
  if (extra && extra.search) {
    const q = norm(extra.search);
    list = list.filter((it) => norm(it.name + ' ' + it.description).includes(q));
  }
  const skip = parseInt((extra && extra.skip) || '0', 10);
  return Promise.resolve({ metas: list.slice(skip, skip + PAGE).map(toMeta) });
});

builder.defineMetaHandler(({ id }) => {
  const it = items.get(id);
  return Promise.resolve({ meta: it ? toMeta(it) : null });
});

builder.defineStreamHandler(({ id }) => {
  const it = items.get(id);
  if (!it) return Promise.resolve({ streams: [] });
  return Promise.resolve({
    streams: [{ url: it.url, name: 'Culturalia', title: 'Redare directă (CC BY-SA 4.0)' }],
  });
});

refresh().then(() => {
  setInterval(refresh, 24 * 60 * 60 * 1000);
  serveHTTP(builder.getInterface(), { port: PORT });
  console.log(`Addon pornit: http://127.0.0.1:${PORT}/manifest.json`);
});
