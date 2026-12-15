>async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`)
  return res
}

async function searchApk(query, limit = 10) {
  const res = await get(`https://ws75.aptoide.com/api/7/apps/search?query=${encodeURIComponent(query)}&limit=${limit}`)
  const json = await res.json()

  return (json?.datalist?.list || []).slice(0, limit).map(a => ({
    name: a.name,
    summary: a.store?.name || '',
    packageName: a.package,
    version: a.file?.vername,
    size: a.file?.filesize,
    icon: a.icon,
    url: `https://${a.uname}.en.aptoide.com/app`,
  }))
}

async function getApk(id) {
  const res = await get(`https://ws75.aptoide.com/api/7/app/getMeta?package_name=${encodeURIComponent(id)}`)
  const { data } = await res.json()
  if (!data) throw new Error(`Package not found: ${id}`)

  return {
    name: data.name || id,
    packageName: data.package || id,
    versionName: data.file?.vername,
    size: data.file?.filesize,
    apk: data.file?.path,
  }
}

module.exports = { aptoide: { search: searchApk, apk: getApk } }
