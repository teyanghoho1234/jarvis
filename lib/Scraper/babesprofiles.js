const cheerio = require('cheerio');

const BASE_URL = 'https://babesprofiles.com';
const FINDER_URL = `${BASE_URL}/finder/all.json`;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: '*/*'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const CACHE_TTL = 6 * 60 * 60 * 1000;
let finderCache = null;
let finderLoadedAt = 0;

async function getFinder() {
  if (finderCache && Date.now() - finderLoadedAt < CACHE_TTL) return finderCache;
  const raw = JSON.parse(await fetchText(FINDER_URL));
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
    photo: it.photo?.src ? new URL(it.photo.src, BASE_URL).href : null,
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

async function profile(url) {
  const $ = cheerio.load(await fetchText(url));
  const h2 = $('h2').first();
  const name = h2.text().trim();

  const rawImg =
    $(`img[alt="${name}"]`).first().attr('src') ||
    $('meta[property="og:image"]').attr('content');

  const profileData = {
    name,
    url,
    photo: rawImg ? new URL(rawImg, url).href : null,
    aliases: [],
    tags: [],
    summary: '',
    stats: {},
    socials: {},
    timeline: [],
    biography: '',
    awards: [],
    faq: []
  };

  const aliasText = $('*:contains("Also known as:")')
    .filter((_, el) => $(el).children().length === 0)
    .first()
    .text();
  if (aliasText) {
    profileData.aliases = aliasText
      .replace(/Also known as:/i, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  h2.nextAll('ul').first().find('li a').each((_, a) => {
    const tag = $(a).text().trim();
    if (tag) profileData.tags.push(tag);
  });

  profileData.summary = h2.nextAll('p').first().text().trim();

  const statLabels = new Set([
    'AGE', 'BIRTHDAY', 'ZODIAC', 'NATIONALITY', 'ETHNICITY', 'HEIGHT',
    'WEIGHT', 'MEASUREMENTS', 'BRA SIZE', 'BREASTS', 'HAIR', 'EYES',
    'TATTOOS', 'PROFESSION', 'STATUS', 'YEARS ACTIVE', 'STUDIOS'
  ]);

  $('th, dt, td, dd, div, span').each((_, el) => {
    const label = $(el).text().replace(/\s+/g, ' ').trim().toUpperCase();
    if (statLabels.has(label) && $(el).children().length === 0) {
      const value = $(el).next().text().replace(/\s+/g, ' ').trim();
      const key = label.toLowerCase().replace(/\s+/g, '_');
      if (value && !profileData.stats[key]) {
        profileData.stats[key] = value;
      }
    }
  });

  $('h2').each((_, el) => {
    const heading = $(el).text().trim();
    const section = $(el).nextUntil('h2');

    if (/OnlyFans & social media/i.test(heading)) {
      section.find('a[href]').each((_, a) => {
        const label = $(a).text().trim();
        const href = new URL($(a).attr('href'), url).href;
        if (label && href) {
          const platform = label.split(/\s+/)[0].toLowerCase();
          profileData.socials[platform] = { handle: label, url: href };
        }
      });
    }

    if (/Where is .* now\?/i.test(heading)) {
      const items = section.find('ol li, ul li');
      if (items.length) {
        items.each((_, li) => {
          const t = $(li).text().replace(/\s+/g, ' ').trim();
          if (t) profileData.timeline.push(t);
        });
      } else {
        section.filter('p').each((_, p) => {
          const t = $(p).text().replace(/\s+/g, ' ').trim();
          if (t) profileData.timeline.push(t);
        });
      }
    }

    if (/biography/i.test(heading)) {
      profileData.biography = section
        .filter('p')
        .map((_, p) => $(p).text().trim())
        .get()
        .join('\n\n');
    }

    if (/career & awards/i.test(heading)) {
      section.find('table tr').each((i, tr) => {
        if (i === 0) return;
        const cols = $(tr).find('td, th').map((_, td) => $(td).text().trim()).get();
        if (cols.length >= 2) {
          profileData.awards.push({
            year: cols[0] || '',
            award: cols[1] || '',
            result: cols[2] || 'Won'
          });
        }
      });
    }

    if (/FAQ/i.test(heading)) {
      section.filter('h3').each((_, q) => {
        const question = $(q).text().replace(/^\d+\s*/, '').trim();
        const answer = $(q).next('p').text().trim();
        if (question && answer) profileData.faq.push({ question, answer });
      });
    }
  });

  return profileData;
}

module.exports = { list, search, profile };
