const cheerio = require('cheerio');

const BASE_URL = 'https://babesprofiles.com';
const LIST_URL = `${BASE_URL}/pornstars`;
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


const cache = new Map();
const TTL = 10 * 60 * 1000;
const cached = async (key, fn) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await fn();
  cache.set(key, { v, t: Date.now() });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return v;
};


async function fetchHtml(url, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: HEADERS,
        signal: AbortSignal.timeout(15000)
      });
      if (res.status === 404) {
        const e = new Error('Not found');
        e.status = 404;
        throw e;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (err.status === 404) break;
      await sleep(1000 * (i + 1));
    }
  }
  const e = new Error(`Failed to fetch: ${lastErr.message}`);
  e.status = lastErr.status || 502;
  throw e;
}

function assertProfileUrl(input) {
  let u;
  try {
    u = new URL(input, BASE_URL);
  } catch {
    const e = new Error('Invalid URL');
    e.status = 400;
    throw e;
  }
  if (u.origin !== BASE_URL) {
    const e = new Error('URL must be on babesprofiles.com');
    e.status = 400;
    throw e;
  }
  return u.href;
}


async function getList(page = 1) {
  page = Math.max(1, parseInt(page, 10) || 1);
  return cached(`list:${page}`, async () => {
    const url = page > 1 ? `${LIST_URL}?page=${page}` : LIST_URL;
    const $ = cheerio.load(await fetchHtml(url));
    const seen = new Set();
    const profiles = [];

    $('a[href]').each((_, el) => {
      const text = $(el).text().replace(/\s+/g, ' ').trim();
      if (!text.includes('·')) return; // "Name Age · Country"
      const [left, right] = text.split('·');
      const country = (right || '').trim();
      const m = left.trim().match(/^(.+?)\s+(\d+)$/);
      if (!m || !country) return;

      const href = new URL($(el).attr('href'), LIST_URL).href;
      if (seen.has(href)) return;
      seen.add(href);
      profiles.push({
        name: m[1].trim(),
        age: parseInt(m[2], 10),
        country,
        url: href
      });
    });

    return profiles;
  });
}

async function search(query, { maxPages = 5, delay = 800 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) {
    const e = new Error('Query is required');
    e.status = 400;
    throw e;
  }
  const results = [];
  for (let p = 1; p <= maxPages; p++) {
    const items = await getList(p);
    if (!items.length) break;
    results.push(...items.filter((i) => i.name.toLowerCase().includes(q)));
    if (p < maxPages) await sleep(delay);
  }
  return results;
}

const STAT_LABELS = [
  'AGE', 'BIRTHDAY', 'ZODIAC', 'NATIONALITY', 'HEIGHT',
  'HAIR', 'EYES', 'PROFESSION', 'STATUS', 'YEARS ACTIVE', 'STUDIOS'
];

async function getProfile(input) {
  const url = assertProfileUrl(input);
  return cached(`profile:${url}`, async () => {
    const $ = cheerio.load(await fetchHtml(url));
    const h2 = $('h2').first();

    const profile = {
      name: h2.text().trim(),
      url,
      aliases: [],
      tags: [],
      summary: h2.nextAll('p').first().text().trim(),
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
      profile.aliases = aliasText
        .replace(/Also known as:/i, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }

  
    h2.nextAll('ul').first().find('li a').each((_, a) => {
      const t = $(a).text().trim();
      if (t) profile.tags.push(t);
    });

  
    $('table tr, div, dl').each((_, el) => {
      const text = $(el).text().replace(/\s+/g, ' ').trim();
      if (text.length >= 100) return;
      for (const label of STAT_LABELS) {
        if (text.toUpperCase().startsWith(label + ' ')) {
          const value = text.slice(label.length).trim();
          const key = label.toLowerCase().replace(/\s+/g, '_');
          if (value && !profile.stats[key]) profile.stats[key] = value;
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
            profile.socials[platform] = { handle: label, url: href };
          }
        });
      }

      if (/Where is .* now\?/i.test(heading)) {
        section.find('ol li, ul li').each((_, li) => {
          const t = $(li).text().replace(/\s+/g, ' ').trim();
          if (t) profile.timeline.push(t);
        });
      }

      if (/biography/i.test(heading)) {
        profile.biography = section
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
            profile.awards.push({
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
          if (question && answer) profile.faq.push({ question, answer });
        });
      }
    });

    if (!profile.name) {
      const e = new Error('Profile not found or page layout changed');
      e.status = 404;
      throw e;
    }
    return profile;
  });
}

module.exports = { profile, search };
