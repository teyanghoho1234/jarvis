const cheerio = require('cheerio');

const BASE_URL = 'https://babesprofiles.com';
const FINDER_URL = `${BASE_URL}/finder/all.json`;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: '*/*'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s = '') => String(s).replace(/\s+/g, ' ').trim();

async function fetchText(url, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      await sleep(1000 * (i + 1));
    }
  }
  throw new Error(`Failed to fetch "${url}": ${lastErr.message}`);
}

async function fetchJson(url, retries = 2) {
  return JSON.parse(await fetchText(url, retries));
}


const CACHE_TTL = 6 * 60 * 60 * 1000;
let finderCache = null;
let finderLoadedAt = 0;

async function getFinder() {
  if (finderCache && Date.now() - finderLoadedAt < CACHE_TTL) return finderCache;
  const raw = await fetchJson(FINDER_URL, 3);
  finderCache = raw.map(toProfileCard);
  finderLoadedAt = Date.now();
  return finderCache;
}

function toProfileCard(it) {
  const [agePart, ...rest] = (it.fact || '').split('·').map((x) => x.trim());
  const d = it.data || {};
  return {
    name: it.name,
    age: parseInt(agePart, 10) || (d.agenum ? parseInt(d.agenum, 10) : null),
    country: rest.join(' · ') || null,
    url: new URL(it.href, BASE_URL).href,
    photo: it.photo?.src || null,
    rating: d.rating ? parseFloat(d.rating) : null,
    popularity: d.popular ? parseInt(d.popular, 10) : 0,
    tags: d.tag ? d.tag.split(' ').filter(Boolean) : [],
    _alt: norm(d.name || it.name)
  };
}

function norm(s) {
  return String(s)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function rank(card, q) {
  const name = norm(card.name);
  const alt = card._alt;
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (` ${alt}`.includes(` ${q}`)) return 2;
  if (alt.includes(q) || alt.replaceAll(' ', '').includes(q.replaceAll(' ', ''))) return 3;
  return -1;
}

function publicCard({ _alt, ...card }) {
  return card;
}

async function search(query, { limit = 20 } = {}) {
  const q = norm(query || '');
  if (!q) return [];

  const all = await getFinder();
  return all
    .map((card) => ({ card, s: rank(card, q) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || b.card.popularity - a.card.popularity)
    .slice(0, limit)
    .map((x) => publicCard(x.card));
}

async function list({ sort = 'popular', limit, country } = {}) {
  let items = [...(await getFinder())];

  if (country) {
    const c = norm(country);
    items = items.filter((x) => x.country && norm(x.country) === c);
  }

  if (sort === 'rating') items.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  else if (sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
  else items.sort((a, b) => b.popularity - a.popularity);

  if (limit) items = items.slice(0, limit);
  return items.map(publicCard);
}


const PROFILE_TTL = 30 * 60 * 1000;
const profileCache = new Map();

const abs = (href, base) => {
  try {
    return href ? new URL(href, base).href : '';
  } catch {
    return '';
  }
};

const slugOf = (url) => new URL(url).pathname.split('/').filter(Boolean).pop();


function sectionBy($, regex) {
  const h2 = $('h2').filter((_, el) => regex.test($(el).text())).first();
  return h2.length ? h2.closest('section') : $();
}

function parsePhotos($, url) {
  const seen = new Set();
  const photos = [];
  const add = (href) => {
    const u = abs(href, url);
    if (!u || seen.has(u)) return;
    if (!/img\.babesprofiles\.com\/models\//.test(u)) return;

    if (!/\.(jpe?g|png)(\?|$)/i.test(u)) return;
    seen.add(u);
    photos.push(u);
  };

  $('figure[data-lightbox] a[href], [data-gallery] a[href], a[data-photo-open]').each((_, a) => add($(a).attr('href')));
  $('[data-gallery] img, [data-lightbox] img').each((_, img) => add($(img).attr('data-full') || $(img).attr('src')));
  return photos;
}

function parseProfile(html, url) {
  const $ = cheerio.load(html);

  const name = clean($('h1').first().text()) || clean($('h2').first().text()).replace(/ age, height & measurements$/i, '');


  const photos = parsePhotos($, url);
  const photo =
    photos[0] ||
    abs($('meta[property="og:image"]').attr('content'), url) ||
    abs($('img[src*="img.babesprofiles.com/models/"]').first().attr('src'), url) ||
    '';
  const thumb = abs($('img[src*="img.babesprofiles.com/models/"][alt]').first().attr('src'), url);

  
  const aliasText = $('p')
    .filter((_, el) => /^Also known as:/i.test(clean($(el).text())))
    .first()
    .text();
  const aliases = clean(aliasText)
    .replace(/^Also known as:/i, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const tagsUl = $('ul[aria-label="Tags and rankings"]').first();
  const tags = tagsUl.find('li a').map((_, a) => clean($(a).text())).get().filter(Boolean);

  let summary = clean(tagsUl.parent().nextAll('p').first().text());
  if (!summary) summary = clean(tagsUl.nextAll('p').first().text());
  if (!summary) summary = clean($('meta[name="description"]').attr('content'));


  const stats = {};
  $('#facts tr').each((_, tr) => {
    const label = clean($(tr).find('th').text());
    const value = clean($(tr).find('td').text());
    if (!label || !value) return;
    stats[label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')] = value;
  });


  const socials = {};
  $('#links li a[href]').each((_, a) => {
    const spans = $(a).find('span.block').map((_, s) => clean($(s).text())).get();
    const label = spans[0] || clean($(a).text());
    const handle = spans[1] || '';
    const href = abs($(a).attr('href'), url);
    if (!label || !href) return;
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    socials[key] = { label, handle, url: href };
  });

  
  const nowSec = $('#now');
  const now = {
    status: clean(nowSec.find('span.rounded-full').first().text()),
    text: clean(nowSec.find('p').first().clone().children('span.rounded-full').remove().end().text()),
    timeline: nowSec.find('li').map((_, li) => clean($(li).text())).get().filter(Boolean)
  };


  const bioSec = sectionBy($, /biography/i);
  const biography = bioSec
    .find('p')
    .map((_, p) => clean($(p).text()))
    .get()
    .filter(Boolean)
    .join('\n\n');

  
  const moneySec = sectionBy($, /make money/i);
  const income = {
    sources: moneySec.find('li').map((_, li) => clean($(li).text())).get().filter(Boolean),
    note: clean(moneySec.find('p').first().text())
  };

  
  const compare = [];
  $('#compare tbody tr').each((_, tr) => {
    const measure = clean($(tr).find('th').text());
    const tds = $(tr).find('td');
    const value = clean(tds.eq(0).text());
    const text = clean(tds.eq(1).text());
    if (measure) compare.push({ measure, value, text });
  });


  const awards = [];
  sectionBy($, /career & awards|awards/i)
    .find('table tbody tr, table tr')
    .each((_, tr) => {
      const cols = $(tr).find('td').map((_, td) => clean($(td).text())).get();
      if (cols.length >= 2) awards.push({ year: cols[0], award: cols[1], result: cols[2] || '' });
    });


  const faq = [];
  sectionBy($, /\bFAQ\b/).find('h3').each((_, q) => {
    const question = clean($(q).text()).replace(/^\d+\s*/, '');
    const answer = clean($(q).next('p').text());
    if (question && answer) faq.push({ question, answer });
  });

  
  const similar = [];
  sectionBy($, /similar to/i)
    .find('li a[href]')
    .each((_, a) => {
      const sName = clean($(a).find('p').first().text()) || clean($(a).find('img').attr('alt'));
      const sUrl = abs($(a).attr('href'), url);
      const sPhoto = abs($(a).find('img').attr('src'), url);
      if (sName && sUrl) similar.push({ name: sName, url: sUrl, photo: sPhoto });
    });

  
  const srcSec = sectionBy($, /^\s*Sources\s*$/i);
  const sources = { data: [], photos: [] };
  srcSec.find('p').each((_, p) => {
    const text = clean($(p).text());
    const links = $(p).find('a[href]').map((_, a) => ({ label: clean($(a).text()), url: abs($(a).attr('href'), url) })).get();
    if (/^Data:/i.test(text)) sources.data = links;
    else if (/^Photos?:/i.test(text)) sources.photos = links;
  });
  const updated = srcSec.find('time').first().attr('datetime') || '';

  return {
    name,
    url,
    slug: slugOf(url),
    photo,
    thumb,
    photos,
    aliases,
    tags,
    summary,
    stats,
    socials,
    now,
    biography,
    income,
    compare,
    awards,
    faq,
    similar,
    sources,
    updated,
    rating: null,
    comments: []
  };
}


async function profile(url, { extras = true, cache = true } = {}) {
  if (!/^https?:\/\//i.test(url)) url = new URL(`/model/${url}`, BASE_URL).href; // allow plain slug
  const key = `${url}|${extras}`;
  const hit = profileCache.get(key);
  if (cache && hit && Date.now() - hit.at < PROFILE_TTL) return hit.data;

  const data = parseProfile(await fetchText(url), url);

  if (extras) {
    const slug = data.slug;
    const [votes, comments] = await Promise.allSettled([
      fetchJson(`${BASE_URL}/api/votes/${slug}`),
      fetchJson(`${BASE_URL}/api/comments/${slug}`)
    ]);
    if (votes.status === 'fulfilled') {
      data.rating = { average: votes.value.average ?? null, count: votes.value.count ?? 0, sum: votes.value.sum ?? 0 };
    }
    if (comments.status === 'fulfilled' && Array.isArray(comments.value)) data.comments = comments.value;
  }

  profileCache.set(key, { at: Date.now(), data });
  return data;
}

module.exports = { list, search, profile, parseProfile };
