const cheerio = require('cheerio')

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`)
  return res
}

async function searchApk(query, limit = 10) {
  const res = await get(`https://search.f-droid.org/?q=${encodeURIComponent(query)}&lang=en`)
  const $ = cheerio.load(await res.text())

  return $('a.package-header').toArray().slice(0, limit).map(el => {
    const a = $(el)
    const url = a.attr('href')
    return {
      name: a.find('.package-name').text().trim(),
      summary: a.find('.package-summary').text().trim(),
      packageName: url.split('/').filter(Boolean).pop(),
      url,
    }
  })
}

async function getApk(id) {
  const res = await get(`https://f-droid.org/api/v1/packages/${id}`)
  const { suggestedVersionCode: code, packages } = await res.json()
  const $ = cheerio.load(await (await get(`https://f-droid.org/en/packages/${id}/`)).text())

  return {
    name: $('.package-name').first().text().trim() || id,
    packageName: id,
    versionName: packages.find(p => p.versionCode === code)?.versionName,
    apk: `https://f-droid.org/repo/${id}_${code}.apk`,
  }
};


module.exports = { fdroid: { search: searchApk, apk: getApk } };
