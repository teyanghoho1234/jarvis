const cheerio = require('cheerio');
const BASE_URL = 'https://babesprofiles.com';
const LIST_URL = `${BASE_URL}/pornstars`;
const SEARCH_URL = `${BASE_URL}/search`;
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchHtml(url, retries = 3) {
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

/**
 * Shared parser for model cards matching the pattern: "Name Age · Country"
 */
function parseCards($, baseUrl) {
  const profiles = [];
  const seen = new Set();

  $('a[href]').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text.includes('·')) return;

    const [left, right] = text.split('·');
    const country = (right || '').trim();
    const match = left.trim().match(/^(.+?)\s+(\d+)$/);
    if (!match || !country) return;

    const fullUrl = new URL($(el).attr('href'), baseUrl).href;
    if (seen.has(fullUrl)) return;
    seen.add(fullUrl);

    profiles.push({
      name: match[1].trim(),
      age: parseInt(match[2], 10),
      country,
      url: fullUrl
    });
  });

  return profiles;
}

async function search(query) {
  if (!query || !query.trim()) return [];
  const url = `${SEARCH_URL}?q=${encodeURIComponent(query.trim())}`;
  const $ = cheerio.load(await fetchHtml(url));
  return parseCards($, url);
}

async function scrapeListPage(pageNum) {
  const url = pageNum > 1 ? `${LIST_URL}?page=${pageNum}` : LIST_URL;
  const $ = cheerio.load(await fetchHtml(url));
  return parseCards($, LIST_URL);
}

async function list(totalPages = 15, delay = 1500) {
  const all = [];
  const seen = new Set();

  for (let page = 1; page <= totalPages; page++) {
    try {
      const items = await scrapeListPage(page);
      if (items.length === 0) break;
      for (const p of items) {
        if (!seen.has(p.url)) {
          seen.add(p.url);
          all.push(p);
        }
      }
      console.error(`[list] page ${page}: ${items.length} items (total ${all.length})`);
      await sleep(delay);
    } catch (err) {
      console.error(`[list] error on page ${page}: ${err.message}`);
      break;
    }
  }
  return all;
}

async function profile(url) {
  const $ = cheerio.load(await fetchHtml(url));
  const h2 = $('h2').first();

  const profile = {
    name: h2.text().trim(),
    url,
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
    profile.aliases = aliasText
      .replace(/Also known as:/i, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  h2.nextAll('ul').first().find('li a').each((_, a) => {
    const tag = $(a).text().trim();
    if (tag) profile.tags.push(tag);
  });

  profile.summary = h2.nextAll('p').first().text().trim();

  const statLabels = [
    'AGE', 'BIRTHDAY', 'ZODIAC', 'NATIONALITY', 'HEIGHT',
    'HAIR', 'EYES', 'PROFESSION', 'STATUS', 'YEARS ACTIVE', 'STUDIOS'
  ];
  $('table tr, div, dl').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text.length >= 100) return;
    for (const label of statLabels) {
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
        if (i === 0) return; // header row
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

  return profile;
}

module.exports = { list, search, profile };
