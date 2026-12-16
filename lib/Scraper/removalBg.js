const BASE = "https://removal.ai";
const UPLOAD_PAGE = `${BASE}/upload/`;
const MAX_SIZE = 12 * 1024 * 1024;
const UA = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36";
const HEADERS = { "user-agent": UA, "accept-language": "en-GB,en-US;q=0.9,en;q=0.8" };

let lastRequest = 0;

const saveCookies = (res, jar) => {
    for (const c of res.headers.getSetCookie?.() || []) {
        const [k, v] = c.split(";")[0].split("=");
        jar[k.trim()] = v;
    };
};
const cookieString = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");

async function getConfig() {
    const jar = {};
    const res = await fetch(UPLOAD_PAGE, { headers: HEADERS });
    if (!res.ok) throw new Error(`upload page ${res.status}`);
    saveCookies(res, jar);
    const html = await res.text();
    const m = html.match(/var\s+ajax_upload_object\s*=\s*(\{.*?\});/s);
    if (!m) throw new Error("ajax_upload_object not found");
    return { cfg: JSON.parse(m[1]), jar };
}

async function getWebToken(cfg, jar) {
    const url = new URL(cfg.webtoken_url);
    url.searchParams.set("action", "ajax_get_webtoken");
    url.searchParams.set("security", cfg.security);
    const res = await fetch(url, {
        headers: { ...HEADERS, accept: "application/json", "x-requested-with": "XMLHttpRequest", referer: UPLOAD_PAGE, cookie: cookieString(jar) }
    });
    if (!res.ok) throw new Error(`webtoken ${res.status}`);
    const token = (await res.json())?.data?.webtoken;
    if (!token) throw new Error("no webtoken");
    return token;
}

/**
 * @param {Buffer|string} input image buffer or image url
 * @param {string} [mime] mime type of the buffer (default image/png)
 * @returns {Promise<Buffer|false>} png buffer or false on failure
 */
async function removalBg(input, mime = "image/png") {
    try {
        const wait = 2000 - (Date.now() - lastRequest);
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        lastRequest = Date.now();

        const { cfg, jar } = await getConfig();
        const token = await getWebToken(cfg, jar);

        const form = new FormData();
        if (Buffer.isBuffer(input)) {
            if (input.length > MAX_SIZE) return false;
            form.append("image_file", new Blob([input], { type: mime }), `image.${mime.split("/")[1] || "png"}`);
        } else {
            form.append("image_url", input);
        };

        const headers = { ...HEADERS, accept: "*/*", origin: BASE, referer: UPLOAD_PAGE, "web-token": token };
        if (cfg.api_token) headers["rm-token"] = cfg.api_token;

        const res = await fetch(cfg.api_url, { method: "POST", headers, body: form, signal: AbortSignal.timeout(60000) });
        if (!res.ok) return false;
        const data = await res.json();
        const url = data.high_resolution || data.low_resolution || data.preview_demo;
        if (!url) return false;

        const img = await fetch(url, { headers: { "user-agent": UA, referer: BASE + "/" } });
        if (!img.ok) return false;
        return Buffer.from(await img.arrayBuffer());
    } catch (e) {
        console.error("removalBg error:", e.message);
        return false;
    };
}

module.exports = { bgRemoval };
