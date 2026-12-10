/**
 * 禁漫天堂 · Venera 漫画源 v1.1.0（R-18，请自行确认年龄与所在地法规）
 * 双通路：APP 同域 JSON 接口 + jcomic.net 网页线路（接口全挂时自动降级）
 *
 * 接口：/setting?app_img_shunt=1 · /categories/filter · /search · /album · /chapter · /login
 *   x-requested-with: com.example.app 决定服务端回加密 JSON 还是 HTML
 *   token = hex(md5(ts+"18comicAPPContent")) · tokenparam = "<ts>,2.0.16"（ts 必须与请求头一致）
 *   {"data":"<base64>"} → AES-256-ECB，key = utf8(hex(md5(ts+"185Hcomic3PAPP7R")))
 *   图 {img}/media/albums/{aid}_3x4.jpg · {img}/media/photos/{ep}/{name}
 *   切片还原：epId<220980 不处理；<268850 固定 10 块；否则 md5(epId+文件名) 末位 % (8|10) * 2 + 2
 *
 * 网页：/cat/<分区>[/n] · /search/<词>[/n] · /eps/<作品名> · /page/<作品名>/<话号>
 *   id：作品 "w_<作品名>"、章节 "w_<话号>"（与纯数字 id 隔离）
 *   img.jcomic.net 是假直链（404），真图在 data-fallback / onerror 的 images.jcomic.net 签名地址
 *
 * 排障：日志「[线路] 方法 路径 → 状态 · 原因 · 摘要」；报错含「归因统计 + 逐条明细」。
 */

/* ---------------- 常量 ---------------- */

/* 内置线路：旧镜像族实测为停放/广告/404，保留以便站点恢复时直接接上 */
const JM_LINES = [
  { id: "web_vip", name: "主站·18comic.vip", host: "https://18comic.vip", kind: "web" },
  { id: "web_org", name: "主站·18comic.org", host: "https://18comic.org", kind: "web" },
  { id: "web_me", name: "东南亚·jmcomic.me", host: "https://jmcomic.me", kind: "web" },
  { id: "web_me1", name: "东南亚·jmcomic1.me", host: "https://jmcomic1.me", kind: "web" },
  { id: "mirror_sha", name: "旧镜像·cdnsha", host: "https://www.cdnsha.org", kind: "legacy" },
  { id: "mirror_twice", name: "旧镜像·cdntwice", host: "https://www.cdntwice.org", kind: "legacy" },
  { id: "mirror_aspa", name: "旧镜像·cdnaspa", host: "https://www.cdnaspa.cc", kind: "legacy" },
  { id: "mirror_ntr", name: "旧镜像·cdnntr", host: "https://www.cdnntr.cc", kind: "legacy" }
];

const JM_WEB_HOST = "https://jcomic.net";
const JM_WEB_PREFIX = "w_";
const JM_EP_PREFIX = "c_";
const JM_ORDERS = ["mr", "mv", "mv_m", "mv_w", "mv_t", "mp", "tf"];
const JM_PAGE_SIZE = 80;
const JM_SCRAMBLE_ID = 220980;
const JM_SNIPPET_LEN = 160;
const JM_DEFAULT_IMG = "https://cdn-msp.jmapinodeudzn.net";
const JM_WEB_IMG_DIRECT = "img.jcomic.net";
const JM_UA = "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36";
const JM_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const JM_APP_TOKEN_SALT = "18comicAPPContent";
const JM_AES_SALT = "185Hcomic3PAPP7R";
const JM_APP_VERSION = "2.0.16";
const JM_APP_PKG = "com.example.app";
const JM_PROBE_PATH = "/setting?app_img_shunt=1&express=";

/* 毫秒常量 */
const JM_API_TIMEOUT = 6000, JM_API_BUDGET = 15000;
const JM_WEB_TIMEOUT = 10000, JM_HTML_TIMEOUT = 6000, JM_IMG_TIMEOUT = 4000;
const JM_IMG_PROBE_ALT = 3500; /* 兜底图床探测：首图已失败过，别再按满额等 */
const JM_PROBE_TIMEOUT = 2500, JM_PROBE_GRACE = 180;
const JM_PROBE_KEEP = 600000, JM_PROBE_RETRY = 60000;
const JM_WEB_KEEP = 600000, JM_WEB_RETRY = 60000;
const JM_IMG_KEEP = 600000, JM_IMG_KEEP_BAD = 60000;
const JM_BACKUP_PAGE = "https://18mh.net/index/backup";
const JM_BACKUP_PAGE_ALT = "https://18comic.vip/stray/";
const JM_BACKUP_MAX = 10, JM_BACKUP_KEEP = 21600000;

/* 接口分类码 → 网页站分区（映射不到退回「最近更新」） */
const JM_WEB_CATS = {
  doujin: "同人", single: "單行本", short: "短篇", hanman: "WEBTOON", meiman: "歐美",
  another_cosplay: "Cosplay", "3D": "CG雜圖", another: "長篇", "0": "最近更新"
};
const JM_WEB_HOME_CAT = "最近更新";
const JM_WEB_CARD_SEL = "div.row.col-lg-4.col-md-6.col-xs-12";

/* 响应形态特征（小写匹配） */
const JM_HTML_MARKS = ["<!doctype", "<html", "<head", "<body", "<script", "<title"];
const JM_WALL_MARKS = [
  "cloudflare", "cf-chl", "challenge-platform", "just a moment", "attention required", "captcha",
  "verify you are human", "checking your browser", "access denied", "人机验证", "安全验证", "请稍候", "enable javascript"
];
const JM_PARK_MARKS = ["domain is for sale", "buy this domain", "domain for sale", "域名出售", "域名转让"];
const JM_AD_MARKS = ["ahr0ch", "ahr0cd"];

/* 网络异常归因表：按序命中，先 cert 后 tls、先 dns 后 reset */
const JM_NET_CATS = [
  [["certificate", "cert_", "x509", "self signed", "self-signed", "invalid cert", "unable to get local issuer", "证书"], "cert", "证书无效/不受信任（TLS 证书错误）"],
  [["handshake", "tls", "ssl", "protocol_version", "wrong version number", "握手"], "tls", "TLS 握手失败（可能被代理/中间盒改写）"],
  [["getaddrinfo", "nodename", "name or service not known", "failed host lookup", "host lookup", "dns", "域名解析"], "dns", "DNS 解析失败（域名可能已失效）"],
  [["refused", "econnrefused"], "refused", "连接被拒绝（端口/服务不可用）"],
  [["reset", "broken pipe", "aborted", "connection closed", "socketexception", "socket closed"], "reset", "连接被重置/中断"],
  [["timeout", "timed out", "etimedout", "超时"], "timeout", "请求超时（超时上限）"],
  [["tunnel", "proxy", "502"], "proxy", "代理/隧道失败"],
  [["unreachable", "no route", "enetunreach"], "net", "网络不可达"]
];

/* 最优线路的进程内副本 */
let JM_LINE_MEM = "";

class JmcomicSource extends ComicSource {
  name = "禁漫天堂";
  key = "jmcomic";
  version = "1.2.0";
  minAppVersion = "1.16.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/jmcomic.js";

  settings = {
    apiBase: { title: "自定义入口地址（留空自动选择）", type: "input", validator: null, default: "" },
    apiPrefix: { title: "接口路径前缀（留空=根路径，如 /jm）", type: "input", validator: null, default: "" },
    apiLine: {
      title: "线路偏好", type: "select", default: "auto",
      options: [{ value: "auto", text: "自动测速（推荐）" }].concat(JM_LINES.map((l) => ({ value: l.id, text: l.name })))
    },
    webMode: {
      title: "线路类型（接口 / 网页）", type: "select", default: "auto",
      options: [
        { value: "auto", text: "自动（接口优先，全挂转网页）" },
        { value: "web", text: "只用网页线路（推荐，当前接口域已失效）" },
        { value: "off", text: "只用接口线路（不降级）" }
      ]
    },
    webBase: { title: "网页入口地址（留空=jcomic.net）", type: "input", validator: null, default: "" },
    imgBase: { title: "自定义图床地址（留空自动获取）", type: "input", validator: null, default: "" },
    webImgSigned: { title: "网页图片用签名地址（推荐）", type: "switch", default: true },
    webImgHost: { title: "网页图床替换（留空=用页面域名）", type: "input", validator: null, default: "" },
    imgProbe: { title: "进章节时探测首图（自动纠正图床）", type: "switch", default: true },
    imgReferer: { title: "图片请求附带 Referer", type: "switch", default: true },
    refreshDomains: { title: "全挂时从发布页补充候选域名", type: "switch", default: true },
    probeNow: { title: "重新测速选线", type: "callback", buttonText: "立即测速", callback: () => this.refreshLines() }
  };

  /* 运行期状态 */
  _lineBest = -1; _lineMs = []; _lineFails = []; _lineWhy = []; _lineCat = []; _diagLog = [];
  _probeUntil = 0; _probing = null; _lineRestored = false; _failStreak = 0; _probedOnce = false;
  _routeWeb = false; _routeUntil = 0; _webDeadUntil = 0; _webWhy = "";
  _imgCache = {}; _linesCache = null; _linesKey = ""; _lastHost = ""; _imgCdn = "";
  _discHosts = null; _discUntil = 0;

  /* ---------------- 安全取值（桥接值可能是 null / Map / List，禁止直接调方法） ---------------- */

  _s(v) {
    if (v === null || v === undefined) return "";
    const t = typeof v;
    if (t === "string") return v;
    if (t === "number" || t === "boolean") return String(v);
    return "";
  }
  _num(v, def) {
    if (typeof v === "number") return isFinite(v) ? v : def;
    const s = this._s(v).trim();
    if (!s) return def;
    const n = Number(s);
    return isFinite(n) ? n : def;
  }
  _field(obj, name) {
    if (!obj || typeof obj !== "object") return undefined;
    let v;
    try { v = obj[name]; } catch (e) { v = undefined; }
    if (v === undefined || v === null) {
      try { if (typeof obj.get === "function") v = obj.get(name); } catch (e) { v = undefined; }
    }
    return v;
  }
  _obj(v) {
    if (!v || typeof v !== "object") return null;
    try { if (Array.isArray(v)) return null; } catch (e) { return null; }
    return v;
  }
  _arr(v) {
    if (!v) return [];
    try {
      if (typeof v.length === "number" && typeof v !== "string") {
        const out = [];
        for (let i = 0; i < v.length; i++) out.push(v[i]);
        return out;
      }
    } catch (e) { return []; }
    return [];
  }
  _clean(s) {
    const t = this._s(s);
    if (!t) return "";
    return t.replace(/[\u0000-\u001F\u007F]/g, "").replace(/[\u200B-\u200F\u2028\u2029\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  }
  _text(el) {
    if (!el) return "";
    let raw;
    try { raw = el.text; } catch (e) { return ""; }
    return this._clean(raw);
  }
  _attr(el, name) {
    if (!el) return "";
    let attrs;
    try { attrs = el.attributes; } catch (e) { return ""; }
    if (!attrs || typeof attrs !== "object") return "";
    const v = attrs[name];
    return v === undefined || v === null ? "" : this._s(v);
  }
  _strList(arr) {
    const out = [];
    const list = this._arr(arr);
    for (let i = 0; i < list.length; i++) {
      const v = this._clean(list[i]);
      if (v && out.indexOf(v) < 0) out.push(v);
    }
    return out;
  }
  _joinList(arr) { return this._strList(arr).join(" / "); }
  _join(parts, sep) {
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._s(parts[i]).trim();
      if (v) out.push(v);
    }
    return out.join(sep || " · ");
  }
  _collect(list, parseOne) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      let item = null;
      try { item = parseOne(list[i]); } catch (e) { item = null; }
      if (item) out.push(item);
    }
    return out;
  }
  _setting(key, dft) {
    try {
      if (typeof this.loadSetting !== "function") return dft;
      const v = this.loadSetting(key);
      return v === undefined || v === null ? dft : v;
    } catch (e) { return dft; }
  }

  /* ---------------- 入口地址规范化 ---------------- */

  _customBase() { return this._normBase(this._setting("apiBase", "")); }

  _pathPrefix() {
    let s = this._s(this._setting("apiPrefix", "")).trim();
    if (!s) return "";
    s = s.replace(/^https?:\/\/[^/]+/i, "").replace(/\/+$/, "");
    if (!s) return "";
    return s.charAt(0) === "/" ? s : "/" + s;
  }

  /** 域名规范化：补协议、去引号、保留反代子路径；具体页面（/album 等）收敛回站点根 */
  _normBase(raw) {
    let s = this._s(raw).trim().replace(/^[<"'`\s]+/, "").replace(/[>"'`\s]+$/, "");
    if (!s) return "";
    if (s.indexOf("//") === 0) s = "https:" + s;
    let scheme = "https";
    let rest = s;
    const mm = s.match(/^([a-zA-Z][a-zA-Z0-9+.\-]*):\/\//);
    if (mm) {
      scheme = this._s(mm[1]).toLowerCase() === "http" ? "http" : "https";
      rest = s.slice(mm[0].length);
    }
    while (rest.charAt(0) === "/") rest = rest.slice(1);
    let host = rest;
    let tail = "";
    const cut = rest.indexOf("/");
    if (cut >= 0) { host = rest.slice(0, cut); tail = rest.slice(cut); }
    const at = host.lastIndexOf("@");
    if (at >= 0) host = host.slice(at + 1);
    host = this._s(host).trim().toLowerCase();
    if (!host) return "";
    if (host.indexOf(".") < 0 && host.indexOf(":") < 0 && host !== "localhost") return "";
    if (!/^[a-z0-9._\-:\[\]]+$/.test(host)) return "";
    tail = this._s(tail).replace(/\/{2,}/g, "/");
    if (/^\/(index|album|search|chapter|photo|setting|stray|promo|static|cat|eps|page|author)/i.test(tail)) tail = "";
    while (tail.length > 0 && tail.charAt(tail.length - 1) === "/") tail = tail.slice(0, -1);
    return scheme + "://" + host + tail;
  }

  /* ---------------- 发布页 → 候选域名（仅在整轮全挂 / 手动测速时跑） ---------------- */

  async _getHtml(url) {
    const res = await this._raceTimeout(
      Network.get(url, {
        "user-agent": JM_UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9"
      }),
      JM_HTML_TIMEOUT,
      "发布页"
    );
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status < 200 || status >= 300) throw new Error("发布页请求失败（HTTP " + status + "）");
    const body = this._s(res && res.body);
    if (!body) throw new Error("发布页返回空内容");
    return body;
  }

  /** URL → 主机名（小写、无协议无路径） */
  _hostName(url) {
    let s = this._s(url).trim().replace(/^https?:\/\//i, "");
    const cut = s.indexOf("/");
    if (cut >= 0) s = s.slice(0, cut);
    return s.toLowerCase();
  }
  _hostOf(url) { return this._hostName(url); }

  /** 只收同名站群域名，过滤社交 / 广告 / 统计链接 */
  _familyHost(v) {
    let s = this._s(v).trim();
    if (!s) return "";
    if (s.indexOf("//") === 0) s = "https:" + s;
    if (!/^https?:\/\//i.test(s)) {
      if (!/^[a-z0-9][a-z0-9.\-]*\.[a-z]{2,}(\/|$)/i.test(s)) return "";
      s = "https://" + s;
    }
    let h = this._hostName(s);
    if (h.indexOf("www.") === 0) h = h.slice(4);
    if (h.indexOf(".") < 0 || !/^[a-z0-9.\-]+$/.test(h) || h === "18mh.net") return "";
    return /(18comic|jmcomic|jm18c|18mh|cdnsha|cdntwice|cdnaspa|cdnntr|jmapinodeudzn)/.test(h) ? h : "";
  }

  _pushHost(out, host) {
    const h = this._s(host).trim();
    if (!h || out.indexOf(h) >= 0) return;
    for (let i = 0; i < JM_LINES.length; i++) {
      const b = this._s(JM_LINES[i].host).replace(/^https?:\/\//i, "").replace(/^www\./, "");
      if (b === h) return;
    }
    out.push(h);
  }

  async _parseBackupPage(url) {
    let html = "";
    try { html = await this._getHtml(url); } catch (e) { return []; }
    if (!html) return [];
    let doc = null;
    try {
      doc = new HtmlDocument(html);
      const anchors = doc.querySelectorAll("a");
      const total = anchors && typeof anchors.length === "number" ? anchors.length : 0;
      const out = [];
      for (let i = 0; i < total && out.length < JM_BACKUP_MAX; i++) {
        this._pushHost(out, this._familyHost(this._attr(anchors[i], "href")));
        this._pushHost(out, this._familyHost(this._text(anchors[i])));
      }
      return out;
    } catch (e) {
      return [];
    } finally {
      if (doc) doc.dispose(); // 句柄必须释放
    }
  }

  _backupHosts() {
    if (this._discHosts) return this._discHosts;
    let list = [];
    try {
      if (typeof this.loadData === "function") {
        const raw = this._s(this.loadData("jm_backup_hosts"));
        if (raw) list = this._strList(this._field(JSON.parse(raw), "hosts"));
      }
    } catch (e) { list = []; }
    this._discHosts = list;
    return list;
  }

  _saveBackupHosts(hosts) {
    this._discHosts = hosts;
    this._discUntil = Date.now() + JM_BACKUP_KEEP;
    try {
      if (typeof this.saveData === "function") this.saveData("jm_backup_hosts", JSON.stringify({ t: this._discUntil, hosts: hosts }));
    } catch (e) { /* 落盘失败不影响会话 */ }
  }

  async _refreshBackupHosts(force) {
    const now = Date.now();
    if (!force && this._discUntil > now) return;
    this._discUntil = now + JM_BACKUP_KEEP;
    const pages = [JM_BACKUP_PAGE, JM_BACKUP_PAGE_ALT];
    for (let i = 0; i < pages.length; i++) {
      const hosts = await this._parseBackupPage(pages[i]);
      if (hosts.length) {
        this._log("发布页补充候选 " + hosts.length + " 个：" + hosts.join(","));
        this._saveBackupHosts(hosts);
        return;
      }
    }
    this._log("发布页未取到候选域名，继续使用内置表");
    this._discUntil = now + JM_PROBE_RETRY;
  }

  /* ---------------- 线路表 ---------------- */

  _prefLineId() {
    const v = this._s(this._setting("apiLine", "auto")).trim();
    if (!v || v === "auto") return "";
    for (let i = 0; i < JM_LINES.length; i++) if (JM_LINES[i].id === v) return v;
    return "";
  }

  _allLines() {
    const base = this._customBase();
    const extra = this._backupHosts();
    const key = base + "|" + this._prefLineId() + "|" + extra.join(",");
    if (this._linesKey === key && this._linesCache) return this._linesCache;

    const list = [];
    if (base) list.push({ id: "custom", name: "自定义入口", host: base });
    for (let i = 0; i < JM_LINES.length; i++) list.push(JM_LINES[i]);
    for (let i = 0; i < extra.length; i++) {
      list.push({ id: "disc_" + i, name: "发布页·" + extra[i], host: "https://" + extra[i], unverified: true });
    }

    const seen = {};
    const uniq = [];
    for (let i = 0; i < list.length; i++) {
      const h = this._s(list[i].host).toLowerCase().replace(/\/+$/, "");
      if (!h || seen[h]) continue;
      seen[h] = true;
      uniq.push(list[i]);
    }
    this._linesKey = key;
    this._linesCache = uniq;
    // 线路表变了：测速结果与记忆线路全部作废
    this._lineBest = -1; this._lineMs = []; this._lineFails = []; this._lineCat = []; this._probeUntil = 0;
    return uniq;
  }

  _preferIdx() {
    if (this._customBase()) return 0;
    const pref = this._prefLineId();
    if (!pref) return -1;
    const list = this._allLines();
    for (let i = 0; i < list.length; i++) if (list[i].id === pref) return i;
    return -1;
  }

  get baseUrl() {
    const h = this._s(this._lastHost).trim();
    if (h) return h;
    const list = this._allLines();
    return list.length ? list[0].host : JM_LINES[0].host;
  }

  /* ---------------- 超时 / 测速选优 ---------------- */

  _raceTimeout(promise, ms, label) {
    let canTimer = false;
    try { canTimer = typeof setTimeout === "function"; } catch (e) { canTimer = false; }
    if (!canTimer) return promise; // 无定时器：不设超时，至少不报错

    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      try {
        timer = setTimeout(() => {
          if (done) return;
          done = true;
          reject(new Error((label || "请求") + " 超时"));
        }, ms);
      } catch (e) { resolve(promise); return; }
      const fin = (fn, v) => {
        if (done) return;
        done = true;
        try { clearTimeout(timer); } catch (e) { /* ignore */ }
        fn(v);
      };
      promise.then((v) => fin(resolve, v), (e) => fin(reject, e));
    });
  }

  /** 权重越小越好；-1 = 判死（200 非 JSON / 5xx / 404 / 无状态） */
  _probeWeight(status, kind, ms) {
    const cost = ms >= 0 ? ms : 0;
    if (!status || status >= 500) return -1;
    if (status === 200) return kind === "json" ? cost : -1;
    if (status === 401 || status === 403) {
      if (kind === "wall" || kind === "html" || kind === "park" || kind === "ad") return -1;
      return cost + 1200;
    }
    if (status === 404 || status === 410) return -1;
    if (status >= 400 && status < 500) return cost + 1500;
    return -1;
  }

  /** 探针 GET /setting：必须「有 data + 能解密 + 是对象」才算可用 */
  async _probeOne(line, idx) {
    const start = Date.now();
    const time = Math.floor(start / 1000);
    const probePath = this._pathPrefix() + JM_PROBE_PATH;
    this._lineWhy[idx] = "";
    this._lineCat[idx] = "";

    let res = null;
    try {
      res = await this._raceTimeout(Network.get(line.host + probePath, this._tokenHeaders(time)), JM_PROBE_TIMEOUT, line.name);
    } catch (e) {
      const info = this._netCat(this._s(e && e.message));
      this._lineWhy[idx] = info.why;
      this._lineCat[idx] = info.cat;
      this._diag(line, "GET", probePath, 0, "", info.why);
      return { idx: idx, weight: -1 };
    }

    const ms = Math.max(0, Date.now() - start);
    const status = res && typeof res.status === "number" ? res.status : 0;
    const text = this._s(res && res.body);
    const seen = this._readEnv(text);
    let kind = seen.kind;
    let why = seen.why;

    if (status === 200 && seen.ok) {
      const got = this._payload(seen.env, time);
      if (!got.ok) {
        kind = got.cat;
        why = got.why;
      } else if (!this._obj(got.data)) {
        kind = "decrypt";
        why = "解密结果不是对象";
      } else {
        kind = "json";
        why = "";
        const host = this._imgHost(this._field(got.data, "img_host"));
        if (host && !this._imgCdn) this._imgCdn = host; // 顺带取回图床
      }
    } else if (status !== 200) {
      kind = this._httpCat(status);
      why = this._httpWhy(status, kind);
      if (status === 401 || status === 403) {
        if (seen.kind === "wall") why = "HTTP " + status + " + " + seen.why + "（被风控拦截）";
        else if (seen.kind === "html" || seen.kind === "park" || seen.kind === "ad") why = "HTTP " + status + "（" + seen.why + "）";
        else why = "HTTP " + status + "（匿名被拒，线路本身可达）";
      }
    }

    const weight = this._probeWeight(status, kind, ms);
    if (kind !== "json") {
      this._lineWhy[idx] = why;
      this._lineCat[idx] = kind;
      this._diag(line, "GET", probePath, status, status === 200 ? text : "", why);
    }
    return { idx: idx, weight: weight };
  }

  /** 并发测速：首条可用结果后再等 GRACE 收口，不等最慢那条 */
  async _doProbe() {
    const lines = this._allLines();
    const total = lines.length;
    const weights = [];
    this._lineWhy = [];

    let best = -1;
    let bestW = 0;
    let settled = 0;
    let done = false;
    let graceTimer = null;
    let open = null;
    const gate = new Promise((res) => { open = res; });

    const publish = () => {
      if (done) return;
      done = true;
      if (graceTimer) {
        try { clearTimeout(graceTimer); } catch (e) { /* ignore */ }
        graceTimer = null;
      }
      if (this._linesCache !== lines) { // 测速期间线路表被改动 → 索引错位，丢弃结果
        if (open) open();
        return;
      }
      this._lineMs = weights;
      this._probeUntil = Date.now() + (best >= 0 ? JM_PROBE_KEEP : JM_PROBE_RETRY);
      if (best >= 0) {
        this._lineBest = best;
        this._lineFails[best] = 0;
        this._lineWhy[best] = "";
        this._saveLine(lines[best].id);
      } else if (total > 0) {
        this._log("测速全失败：" + this._whyLines(lines));
      }
      if (open) open();
    };

    const take = (r) => {
      settled++;
      if (r) {
        weights[r.idx] = r.weight >= 0 ? r.weight : -1;
        if (r.weight >= 0) {
          if (best < 0 || r.weight < bestW) { best = r.idx; bestW = r.weight; }
          if (!graceTimer && !done) {
            try { graceTimer = setTimeout(publish, JM_PROBE_GRACE); } catch (e) { graceTimer = null; }
          }
        }
      }
      if (settled >= total) publish();
    };

    for (let i = 0; i < total; i++) this._probeOne(lines[i], i).then(take, () => take(null));
    await gate;
    return this._lineBest;
  }

  _startProbe() {
    if (this._probing) return this._probing;
    this._probedOnce = true;
    const p = this._doProbe();
    this._probing = p;
    const clear = () => { if (this._probing === p) this._probing = null; };
    p.then(clear, clear);
    return p;
  }

  /** 确保有首选线路：缓存命中零开销，已有线路时后台预热，冷启动才等待 */
  async _ensureLine(force) {
    if (!this._lineRestored) {
      this._lineRestored = true;
      this._restoreLine();
    }
    const prefIdx = this._preferIdx();
    if (prefIdx >= 0) {
      if (force) { try { await this._startProbe(); } catch (e) { /* ignore */ } }
      else if (this._probeUntil === 0) this._startProbe();
      return prefIdx;
    }
    if (!force && Date.now() < this._probeUntil) return this._lineBest;
    if (this._probing) {
      if (force || this._lineBest < 0) { try { await this._probing; } catch (e) { /* ignore */ } }
      return this._lineBest;
    }
    if (!force && this._lineBest >= 0) {
      this._startProbe();
      return this._lineBest;
    }
    // 已经测过一轮仍无可用线：后台重测，本次按索引顺序逐条试，不再让每个请求都干等一轮 2.5s 测速
    if (!force && this._probedOnce) {
      this._startProbe();
      return this._lineBest;
    }
    await this._startProbe();
    return this._lineBest;
  }

  async refreshLines() {
    if (this._setting("refreshDomains", true)) {
      try { await this._refreshBackupHosts(true); } catch (e) { /* 发布页失败不影响测速 */ }
    }
    return await this._ensureLine(true);
  }

  _lineOrder() {
    const total = this._allLines().length;
    const out = [];
    const used = [];
    const push = (i) => { if (i >= 0 && i < total && !used[i]) { used[i] = true; out.push(i); } };
    push(this._preferIdx());
    push(this._lineBest);

    const rest = [];
    for (let i = 0; i < total; i++) {
      if (used[i]) continue;
      const w = this._lineMs[i];
      rest.push({ i: i, w: typeof w === "number" && w >= 0 ? w : 9007199254740991, o: i });
    }
    rest.sort((a, b) => (a.w === b.w ? a.o - b.o : a.w - b.w));
    for (let k = 0; k < rest.length; k++) push(rest[k].i);
    return out;
  }

  _noteLineFail(idx, hard, cat) {
    if (idx < 0) return;
    const c = this._s(cat);
    if (c) this._lineCat[idx] = c;
    const n = this._num(this._lineFails[idx], 0) + 1;
    this._lineFails[idx] = n;
    if (!hard) {
      if (idx === this._lineBest && n >= 2) { this._lineFails[idx] = 0; this._probeUntil = 0; }
      return;
    }
    this._lineMs[idx] = -1;
    if (idx === this._lineBest) { this._lineBest = -1; this._probeUntil = 0; }
  }

  /** 停放 / 广告 / 404 / 410 属域名客观状态，本轮直接跳过 */
  _lineSkip(idx) {
    const c = this._s(this._lineCat[idx]);
    return c === "park" || c === "ad" || c === "http404" || c === "http410";
  }

  _saveLine(id) {
    const v = this._s(id).trim();
    if (!v) return;
    JM_LINE_MEM = v;
    try { if (typeof this.saveData === "function") this.saveData("jm_line_best", v); } catch (e) { /* ignore */ }
  }

  _restoreLine() {
    let id = "";
    try { if (typeof this.loadData === "function") id = this._s(this.loadData("jm_line_best")).trim(); } catch (e) { id = ""; }
    if (!id) id = this._s(JM_LINE_MEM).trim();
    if (!id) return;
    const lines = this._allLines();
    for (let i = 0; i < lines.length; i++) if (lines[i].id === id) { this._lineBest = i; return; }
  }

  /* ---------------- 诊断（形态判定 / 归因 / 报错） ---------------- */

  _log(msg) {
    const s = this._s(msg);
    if (!s) return;
    this._diagLog.push(s);
    if (this._diagLog.length > 24) this._diagLog.shift();
    try {
      if (typeof console === "object" && console && typeof console.log === "function") console.log("[jmcomic] " + s);
    } catch (e) { /* 宿主无 console */ }
  }

  _prep(text) {
    let s = this._s(text);
    let i = 0;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c !== 0xfeff && c !== 0x200b && c !== 0x200c && c !== 0x200d && c !== 0x0000) break;
      i++;
    }
    return (i > 0 ? s.slice(i) : s).trim();
  }

  /** 单行摘要：压空白后截断（默认 160 字） */
  _brief(text, max) {
    const n = this._num(max, 0) > 0 ? this._num(max, 0) : JM_SNIPPET_LEN;
    let s = this._prep(text);
    if (!s) return "";
    if (s.length > n * 3) s = s.slice(0, n * 3);
    s = s.replace(/[\r\n\t\u0000]+/g, " ").replace(/ {2,}/g, " ");
    if (s.charAt(0) === " ") s = s.slice(1);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }

  /** 小写文本里按表找特征词，返回命中的那个（无命中返回 ""） */
  _mark(low, list) {
    for (let i = 0; i < list.length; i++) if (low.indexOf(list[i]) >= 0) return list[i];
    return "";
  }

  /** 响应形态：json | empty | html | wall | park | ad | text | json_bad */
  _readEnv(text) {
    const body = this._prep(text);
    if (!body) return { ok: false, env: null, kind: "empty", why: "空响应（HTTP 200 但响应体为空）" };

    const first = body.charAt(0);
    const head = body.length > 8192 ? body.slice(0, 8192) : body;
    const low = head.toLowerCase();
    let isHtml = first === "<";
    // 首字符是 { / [ 的合法 JSON 可能内嵌 HTML 片段，不扫标记
    if (!isHtml && first !== "{" && first !== "[") isHtml = !!this._mark(low, JM_HTML_MARKS);

    if (isHtml) {
      const w = this._mark(low, JM_WALL_MARKS);
      if (w) return { ok: false, env: null, kind: "wall", why: '返回拦截/验证页（命中 "' + w + '"）' };
      const p = this._mark(low, JM_PARK_MARKS);
      if (p) return { ok: false, env: null, kind: "park", why: '返回域名停放/待售页（命中 "' + p + '"）' };
      if (this._mark(low, JM_AD_MARKS)) {
        return { ok: false, env: null, kind: "ad", why: "返回广告跳转页（内嵌 base64 落地地址，非本站内容）" };
      }
      if (/http-equiv=["']refresh["']|window\.location\.(replace|href)/i.test(head)) {
        const ext = this._adTarget(head);
        return {
          ok: false, env: null, kind: "ad",
          why: ext ? "返回跳转页（会跳到 " + ext + "，非本站内容）" : "返回跳转页（会跳转到其它站点）"
        };
      }
      return { ok: false, env: null, kind: "html", why: "返回 HTML 网页（该入口没走 JSON 接口）" };
    }

    if (first !== "{" && first !== "[") return { ok: false, env: null, kind: "text", why: "返回非 JSON 文本" };
    let env = null;
    try { env = JSON.parse(body); } catch (e) { env = null; }
    if (!env || typeof env !== "object") {
      return { ok: false, env: null, kind: "json_bad", why: "JSON 解析失败（响应可能被截断）" };
    }
    return { ok: true, env: env, kind: "json", why: "" };
  }

  /** 跳转页落地域名（仅诊断） */
  _adTarget(head) {
    const s = this._s(head);
    if (!s) return "";
    const pats = [/url=([^"'\s>]+)/i, /location(?:\.href|\.replace)?\s*[=(]\s*["']([^"']+)["']/i, /https?:\/\/[a-z0-9.\-]+\.[a-z]{2,}/i];
    for (let i = 0; i < pats.length; i++) {
      const m = s.match(pats[i]);
      if (!m) continue;
      const host = this._hostName(this._s(m[1] || m[0]));
      if (host) return host;
    }
    return "";
  }

  _catName(cat) {
    const map = {
      cert: "证书无效", tls: "TLS 握手失败", dns: "DNS 解析失败", refused: "连接被拒绝", reset: "连接被重置",
      timeout: "请求超时", proxy: "代理/隧道失败", net: "网络不可达", http404: "HTTP 404", http410: "HTTP 410",
      http429: "HTTP 429 限流", http4xx: "HTTP 4xx", http5xx: "HTTP 5xx", http3xx: "HTTP 3xx",
      html: "200-HTML 网页", wall: "拦截/验证页", park: "域名停放/待售", ad: "广告跳转页", empty: "空响应",
      json_bad: "JSON 解析失败", nodata: "缺少 data 字段", decrypt: "解密失败",
      budget: "本轮未尝试", skip: "已知失效（跳过）"
    };
    return map[this._s(cat)] || "未知";
  }

  /** 网络异常归因（cert 先于 tls，dns 先于 reset） */
  _netCat(msg) {
    const raw = this._s(msg).trim();
    const m = raw.toLowerCase();
    if (!m) return { cat: "net", why: "网络异常（宿主持久化异常无文案）" };
    for (let i = 0; i < JM_NET_CATS.length; i++) {
      const row = JM_NET_CATS[i];
      if (this._mark(m, row[0])) return { cat: row[1], why: row[2] + "：" + raw };
    }
    return { cat: "net", why: "网络异常：" + raw };
  }

  _httpCat(status) {
    const s = this._num(status, 0);
    if (s === 404) return "http404";
    if (s === 410) return "http410";
    if (s === 429) return "http429";
    if (s >= 500) return "http5xx";
    if (s >= 400) return "http4xx";
    if (s >= 300) return "http3xx";
    return "net";
  }

  _httpWhy(status, cat) {
    const s = this._num(status, 0);
    if (cat === "http404") return "HTTP 404（该域没有这个接口路径：多为只提供网页路径如 /cat、/eps，或接口路径已变更）";
    if (cat === "http410") return "HTTP 410（接口已下线）";
    if (cat === "http429") return "HTTP 429（请求被限流，稍后重试）";
    if (cat === "http5xx") return "HTTP " + s + "（服务端错误）";
    if (cat === "http3xx") return "HTTP " + s + "（跳转未跟随到内容）";
    return "HTTP " + s;
  }

  _diag(line, method, path, status, text, why) {
    const name = line ? this._s(line.name) || this._s(line.host) : "未知线路";
    const snip = this._brief(text);
    let out = "[" + name + "] " + (method || "GET") + " " + this._s(path) + " → HTTP " + this._num(status, 0);
    out += " · " + (this._s(why) || "未知");
    if (snip) out += " · 摘要「" + snip + "」";
    this._log(out);
    return out;
  }

  _whyLines(lines) {
    const list = lines && typeof lines.length === "number" ? lines : [];
    const shown = Math.min(list.length, 6);
    const rows = [];
    for (let i = 0; i < shown; i++) {
      rows.push((this._s(list[i].name) || this._s(list[i].host)) + "=" + (this._s(this._lineWhy[i]) || "未知"));
    }
    if (list.length > shown) rows.push("另 " + (list.length - shown) + " 条略");
    return rows.join("；");
  }

  /** 全挂报错：归因统计 + 逐条明细（≤6）+ 按主因一句处置建议 */
  _failMsg(path, fails, attempted, skippedCount) {
    const list = this._arr(fails);
    const shown = Math.min(list.length, 6);
    const rows = [];
    for (let i = 0; i < shown; i++) {
      const f = list[i] || {};
      const line = f.line || {};
      rows.push((this._s(line.name) || this._s(line.host) || "线路") + "：" + (this._s(f.why) || "未知"));
    }

    const order = [];
    const count = [];
    for (let i = 0; i < list.length; i++) {
      const cat = this._s((list[i] || {}).cat) || "unknown";
      const k = order.indexOf(cat);
      if (k < 0) { order.push(cat); count.push(1); } else count[k]++;
    }
    const stats = [];
    let topCat = "";
    let topN = 0;
    for (let i = 0; i < order.length; i++) {
      stats.push(this._catName(order[i]) + " " + count[i] + " 条");
      if (count[i] > topN) { topN = count[i]; topCat = order[i]; }
    }

    const att = typeof attempted === "number" ? attempted : list.length;
    const skp = typeof skippedCount === "number" ? skippedCount : 0;
    let msg = "禁漫天堂：所有线路均不可用（" + this._s(path) + "，实际尝试 " + att + " 条" +
      (skp ? "，跳过 " + skp + " 条已知失效线路" : "") + "）";
    if (stats.length) msg += "。归因：" + stats.join(" / ");
    if (rows.length) msg += "。明细：" + rows.join("；") + (list.length > shown ? "；另 " + (list.length - shown) + " 条略" : "");
    msg += "。";
    const base = this._customBase();
    if (base) msg += "当前在用自定义入口 " + base + "，请确认该地址可访问、是否需要代理或路径前缀；";
    msg += "下次请求会自动重新全量测速选线。";

    // 主因 → 一句处置建议
    const noApi = "主因是该域没有 APP 接口（停放/广告/404/只回网页）：请更新候选域名，或把自定义入口指向真正提供 JSON 的镜像/反代。";
    const tlsTip = "主因是 TLS/证书/代理层：多为代理或中间盒改写 https，可关代理直连或固定一条线路再试。";
    const netTip = "主因是网络不可达/超时：请确认本机网络与代理能否到达该站，必要时更换 DNS 或出口。";
    const TIP = {
      park: noApi, ad: noApi, http404: noApi, html: noApi,
      cert: tlsTip, tls: tlsTip, proxy: tlsTip,
      wall: "主因是被 Cloudflare/风控挑战：当前出口 IP 过不了验证，需换网络或配置可用镜像/反代。",
      decrypt: "主因是密文解不开：接口已连通但密钥口径变了（包名/版本号），需抓包核对 x-requested-with 与 tokenparam。",
      dns: netTip, refused: netTip, reset: netTip, net: netTip, timeout: netTip,
      empty: "主因是该域只回空响应：请改用镜像域或指定可用入口。"
    };
    if (TIP[topCat]) msg += TIP[topCat];
    if (topCat === "park" || topCat === "ad" || topCat === "http404" || topCat === "html") {
      if (this._webMode() === "off") msg += "也可把「线路类型」改成自动或只用网页线路。";
    }
    return msg;
  }

  /* ---------------- 加密 / 单线尝试 / 统一请求 ---------------- */

  _cryptoCheck() {
    let isObj = false;
    try { isObj = typeof Convert === "object" && Convert !== null; } catch (e) { isObj = false; }
    if (!isObj) throw new Error("禁漫天堂：当前 Venera 未提供 Convert（接口响应需 AES 解密），请升级到 1.16.0 及以上");
    const need = ["md5", "hexEncode", "encodeUtf8", "decodeBase64", "decryptAesEcb", "decodeUtf8"];
    for (let i = 0; i < need.length; i++) {
      let has = false;
      try { has = typeof Convert[need[i]] === "function"; } catch (e) { has = false; }
      if (!has) throw new Error("禁漫天堂：当前 Venera 缺少 Convert." + need[i] + "，无法解析接口响应（需 1.16.0 及以上）");
    }
  }

  _md5Hex(s) {
    this._cryptoCheck();
    return this._s(Convert.hexEncode(Convert.md5(Convert.encodeUtf8(this._s(s))))).toLowerCase();
  }

  /** APP 协议头：X-Requested-With 决定服务端回 JSON 还是 HTML */
  _tokenHeaders(time) {
    return {
      "user-agent": JM_UA,
      accept: "application/json, text/plain, */*",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      origin: "https://localhost",
      referer: "https://localhost/",
      "x-requested-with": JM_APP_PKG,
      authorization: "Bearer",
      token: this._md5Hex(String(time) + JM_APP_TOKEN_SALT),
      tokenparam: String(time) + "," + JM_APP_VERSION
    };
  }

  _lineDead(status) { return !status || status >= 500; }

  _decrypt(raw, time) {
    this._cryptoCheck();
    const keyHex = this._md5Hex(String(time) + JM_AES_SALT);
    const plain = this._s(
      Convert.decodeUtf8(Convert.decryptAesEcb(Convert.decodeBase64(this._s(raw)), Convert.encodeUtf8(keyHex)))
    );
    if (!plain) throw new Error("解密结果为空");

    let start = 0;
    while (start < plain.length && plain.charAt(start) !== "{" && plain.charAt(start) !== "[") start++;
    let end = plain.length - 1;
    while (end > start && plain.charAt(end) !== "}" && plain.charAt(end) !== "]") end--;
    const body = plain.slice(start, end + 1);
    if (!body) throw new Error("解密结果不是 JSON");
    try {
      return JSON.parse(body);
    } catch (e) {
      throw new Error("解密后内容不是 JSON（密钥口径可能已变更）");
    }
  }

  /**
   * data 段 → 数据。三种形态都认：AES 密文（APP 默认）/ 明文对象（/login 与不加密镜像）/ 明文字符串化 JSON。
   * 只认密文会把「明文 data」误判成「缺少 data 字段」，进而把可用线路判死、把登录失败说成接口不可用。
   */
  _payload(env, time) {
    const raw = this._field(env, "data");
    if (raw === undefined || raw === null) return { cat: "nodata", why: "响应缺少 data 字段（接口口径不符）" };

    let isObj = false;
    try { isObj = typeof raw === "object"; } catch (e) { isObj = false; }
    if (isObj) return { ok: true, data: raw };

    const s = this._s(raw).trim();
    if (!s) return { cat: "nodata", why: "data 字段为空字符串" };
    const first = s.charAt(0);
    if (first === "{" || first === "[") {
      try { return { ok: true, data: JSON.parse(s) }; } catch (e) { /* 不是明文 JSON，按密文再试 */ }
    }
    try {
      return { ok: true, data: this._decrypt(s, time) };
    } catch (e) {
      return { cat: "decrypt", why: "密文解密失败（" + (this._s(e && e.message) || "未知") + "）" };
    }
  }

  /**
   * 单条线路尝试一次（GET/POST 共用）：网络归因、状态归因、形态校验、解密。
   * wait：本条线路的等待上限（整轮预算递减，避免后段线路还按满额 6s 等）
   * 返回 { ok, data } 或 { cat, why, status, text, seen, auth?, biz? }
   */
  async _tryLine(line, req, time, method, body, wait) {
    const headers = this._tokenHeaders(time);
    const ms = this._num(wait, 0) > 0 ? this._num(wait, 0) : JM_API_TIMEOUT;
    let res = null;
    try {
      if (method === "POST") {
        headers["content-type"] = "application/x-www-form-urlencoded";
        res = await this._raceTimeout(Network.post(line.host + req, headers, this._s(body)), ms, line.name);
      } else {
        res = await this._raceTimeout(Network.get(line.host + req, headers), ms, line.name);
      }
    } catch (e) {
      const info = this._netCat(this._s(e && e.message));
      return { cat: info.cat, why: info.why, status: 0, text: "", seen: null };
    }

    const status = res && typeof res.status === "number" ? res.status : 0;
    if (this._lineDead(status)) {
      const cat = status ? this._httpCat(status) : "net";
      return { cat: cat, why: status ? this._httpWhy(status, cat) : "无 HTTP 状态（连接被拦截/未返回）", status: status, text: "", seen: null };
    }

    const text = this._s(res && res.body);
    const seen = this._readEnv(text);
    if (status === 401 || status === 403) return { status: status, text: text, seen: seen, auth: true };
    if (status >= 400 && status < 500) {
      const cat = this._httpCat(status);
      let why = this._httpWhy(status, cat);
      if (!seen.ok && (seen.kind === "html" || seen.kind === "wall" || seen.kind === "park")) why += "，响应体是 HTML 网页";
      return { cat: cat, why: why, status: status, text: text, seen: seen };
    }
    if (!seen.ok) return { cat: seen.kind, why: seen.why, status: status, text: text, seen: seen };

    const env = seen.env;
    const got = this._payload(env, time);
    if (!got.ok) {
      // 有业务错误文案就按业务错误报，别把「账号/参数不对」说成「结构异常」
      if (got.cat === "nodata") {
        const biz =
          this._clean(this._field(env, "errorMsg")) ||
          this._clean(this._field(env, "msg")) ||
          this._clean(this._field(env, "error"));
        if (biz) return { biz: biz, status: status, text: text, seen: seen };
      }
      return { cat: got.cat, why: got.why, status: status, text: text, seen: seen };
    }
    return { ok: true, data: got.data, status: status };
  }

  /**
   * 统一请求（GET/POST 共用）：单线 6s + 整轮 15s 预算；
   * 200 非 JSON / 解密失败 → 该线降权立刻换线；401/403 + JSON → 账号问题直抛；
   * 全挂 → 清缓存 + 可选发布页自愈 + 归因报错。
   */
  async _req(path, method, body, retried) {
    const p = this._s(path);
    const isPost = method === "POST";
    if (!p) throw new Error("禁漫天堂：接口路径为空");

    await this._ensureLine(false);
    const lines = this._allLines();
    const order = this._lineOrder();
    const req = this._pathPrefix() + p;
    const fails = [];
    const authFails = [];
    const skipped = [];
    const startedAt = Date.now();
    let attempted = 0;

    for (let n = 0; n < order.length; n++) {
      if (n > 0 && Date.now() - startedAt > JM_API_BUDGET) break;
      const idx = order[n];
      const line = lines[idx];
      const tag = isPost ? "POST" : "GET";

      // 已知永久失效（停放/广告/404）直接跳过，仍计入明细便于看占比
      if (!isPost && this._lineSkip(idx)) {
        const cat = this._s(this._lineCat[idx]);
        skipped.push((this._s(line.name) || this._s(line.host)) + "（" + this._catName(cat) + "）");
        fails.push({ line: line, cat: cat, why: "已知永久失效，本轮跳过（" + (this._s(this._lineWhy[idx]) || this._catName(cat)) + "）" });
        continue;
      }
      attempted++;

      // 剩余预算决定本条线路的等待上限：后段线路不再按满额 6s 干等
      const left = JM_API_BUDGET - (Date.now() - startedAt);
      const wait = left <= 0 ? JM_API_TIMEOUT : Math.min(JM_API_TIMEOUT, Math.max(2500, left));
      const r = await this._tryLine(line, req, Math.floor(Date.now() / 1000), tag, body, wait);

      if (r.auth) {
        const seen = r.seen;
        const kind = seen ? this._s(seen.kind) : "";
        const env = seen ? seen.env : null;
        const msg =
          this._clean(this._field(env, "errorMsg")) ||
          this._clean(this._field(env, "msg")) ||
          this._clean(this._field(env, "error"));
        // 登录请求的空响应体也算「凭据被拒」，不该归到风控
        const plain = isPost || !seen || seen.ok === true || kind === "empty" || kind === "text";
        const why = "HTTP " + r.status + (msg ? "（" + msg + "）" : "") + (plain ? "" : "，" + (this._s(seen.why) || "响应体不是 JSON 业务数据"));

        if (!plain) { // 401/403 + 网页/拦截页 → 风控，不是「需要登录」
          fails.push({ line: line, cat: kind || "wall", why: "HTTP " + r.status + " 且" + this._s(seen.why) + "（疑似风控拦截）" });
          this._diag(line, tag, req, r.status, r.text, why);
          this._noteLineFail(idx, true, kind || "wall");
          continue;
        }

        // 真·鉴权响应：先记下再换线。不同镜像匿名松紧不同，一条 401 不代表全线都要登录
        authFails.push({ line: line, why: why, msg: msg, status: r.status });
        fails.push({ line: line, cat: "http4xx", why: why });
        this._diag(line, tag, req, r.status, r.text, why);
        continue;
      }
      if (r.biz) throw new Error("禁漫天堂：" + r.biz);

      if (!r.ok) {
        fails.push({ line: line, cat: r.cat, why: r.why });
        this._diag(line, tag, req, r.status, r.text, r.why);
        this._noteLineFail(idx, true, r.cat);
        continue;
      }

      this._lastHost = line.host;
      this._lineFails[idx] = 0;
      this._failStreak = 0;
      this._lineWhy[idx] = "";
      this._lineCat[idx] = "";
      // 真能跑通的线路即当前最优
      if (idx !== this._lineBest) { this._lineBest = idx; this._saveLine(line.id); }
      return r.data;
    }

    // 有鉴权拒绝：优先按「需要登录 / 凭据被拒」报，别吞成「全线不可用」；线路本身是活的，不重置测速
    if (authFails.length) {
      const first = authFails[0];
      const rows = [];
      for (let i = 0; i < authFails.length && i < 4; i++) {
        const a = authFails[i];
        rows.push((this._s(a.line && a.line.name) || "线路") + "：" + this._s(a.why));
      }
      const rowText = rows.join("；") + (authFails.length > 4 ? "；另 " + (authFails.length - 4) + " 条略" : "");
      if (isPost) {
        throw new Error(
          "禁漫天堂：登录失败（" + (first.msg || "账号或密码不正确") + "，HTTP " + first.status + "）。" +
          "已尝试 " + attempted + " 条线路。" + (rowText ? "明细：" + rowText + "。" : "") +
          "密码确认无误仍失败时，多为该站要求网页端/验证码校验，或当前出口 IP 被风控。"
        );
      }
      let logged = false;
      try { logged = !!this.isLogged; } catch (e) { logged = false; }
      if (first.msg && first.msg.indexOf("登入") >= 0 && logged) throw new Error("Login expired");
      throw new Error(
        "禁漫天堂：该接口需要登录（HTTP " + first.status + (first.msg ? "，" + first.msg : "") + "）。请在源详情页的「账号」里登录后重试" +
        (authFails.length > 1 ? "（" + authFails.length + " 条线路均如此）" : "")
      );
    }

    if (isPost) throw new Error("禁漫天堂：登录请求全部线路失败。" + this._failMsg(req, fails));

    if (skipped.length) {
      fails.push({ line: { name: "跳过 " + skipped.length + " 条" }, cat: "skip", why: "上次已判定永久失效，本轮未重试：" + skipped.join(" / ") });
    }
    if (attempted + skipped.length < order.length) {
      fails.push({
        line: { name: "其余 " + (order.length - attempted - skipped.length) + " 条" },
        cat: "budget",
        why: "本轮耗时预算用尽，未再尝试"
      });
    }

    // 全挂：清空权重与测速缓存，下一轮强制重新测速；_lineCat 保留以便继续快速跳过
    this._failStreak = this._num(this._failStreak, 0) + 1;
    this._probeUntil = 0; this._lineMs = []; this._lineFails = []; this._lineBest = -1;

    // 仅在「不降级网页」时自愈：补候选域名后重跑（每请求最多一次、60s 冷却）
    if (!retried && this._webMode() === "off" && this._setting("refreshDomains", true)) {
      const cost = Date.now() - startedAt;
      if (cost < 5000 && Date.now() >= this._discUntil) {
        const before = this._backupHosts().length;
        try { await this._refreshBackupHosts(true); } catch (e) { /* ignore */ }
        if (this._backupHosts().length > before) return await this._req(p, "GET", null, true);
      }
    }

    const err = new Error(this._failMsg(req, fails, attempted, skipped.length));
    err.jmNoRoute = true;
    throw err;
  }

  _api(path, retried) { return this._req(path, "GET", null, retried); }
  _apiPost(path, body) { return this._req(path, "POST", body, false); }

  async _getObj(path, label) {
    const obj = this._obj(await this._api(path));
    if (!obj) throw new Error("禁漫天堂：" + label + " 返回结构异常（期望对象）");
    return obj;
  }

  /* ---------------- 网页线路 ---------------- */

  _webBase() { return this._normBase(this._setting("webBase", "")) || JM_WEB_HOST; }

  _webMode() {
    const v = this._s(this._setting("webMode", "auto")).trim();
    return v === "web" || v === "off" ? v : "auto";
  }

  _webFirst() {
    if (this._webMode() === "off") return false;
    if (this._webMode() === "web") return true;
    return this._routeWeb && Date.now() < this._routeUntil;
  }

  _markWeb(on) {
    this._routeWeb = !!on;
    this._routeUntil = on ? Date.now() + JM_WEB_KEEP : 0;
  }

  _isWebId(id) { return this._s(id).indexOf(JM_WEB_PREFIX) === 0; }

  _webTitleId(id) {
    const s = this._s(id).trim();
    return s.indexOf(JM_WEB_PREFIX) === 0 ? this._clean(s.slice(JM_WEB_PREFIX.length)) : "";
  }

  _webHeaders() {
    return {
      "user-agent": JM_WEB_UA,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      referer: this._webBase() + "/"
    };
  }

  _webImageHeaders() {
    return {
      "user-agent": JM_WEB_UA,
      accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      referer: this._webBase() + "/"
    };
  }

  _webErr(msg, down) {
    const err = new Error("禁漫天堂（网页线路）：" + (this._s(msg) || "未知错误"));
    if (down) err.jmWebDown = true;
    return err;
  }

  _noteWebFail(why) {
    this._webWhy = this._s(why);
    this._webDeadUntil = Date.now() + JM_WEB_RETRY;
    if (this._webMode() !== "web") this._markWeb(false);
  }

  /** 网页 GET：非 2xx / 拦截 / 停放 / 广告 / 非网页 → 线路故障（404 只算本页没有） */
  async _webFetch(path, label) {
    const base = this._webBase();
    const tag = "网页·" + this._hostName(base);

    let res = null;
    try {
      res = await this._raceTimeout(Network.get(base + path, this._webHeaders()), JM_WEB_TIMEOUT, label || "网页");
    } catch (e) {
      const info = this._netCat(this._s(e && e.message));
      this._log("[" + tag + "] GET " + path + " → " + info.why);
      this._noteWebFail(info.why);
      throw this._webErr(info.why, true);
    }

    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status < 200 || status >= 300) {
      const cat = status ? this._httpCat(status) : "net";
      const why = status ? this._httpWhy(status, cat) : "无 HTTP 状态（连接被拦截/未返回）";
      this._log("[" + tag + "] GET " + path + " → " + why);
      const down = !status || status >= 500 || status === 429;
      if (down) this._noteWebFail(why);
      throw this._webErr(why, down);
    }

    const body = this._s(res && res.body);
    if (!body) {
      this._noteWebFail("空响应");
      throw this._webErr("返回空内容（HTTP " + status + "）", true);
    }
    const seen = this._readEnv(body);
    if (seen.kind === "wall" || seen.kind === "park" || seen.kind === "ad") {
      this._log("[" + tag + "] GET " + path + " → HTTP " + status + " · " + seen.why + " · 摘要「" + this._brief(body) + "」");
      this._noteWebFail(seen.why);
      throw this._webErr(seen.why, true);
    }
    if (seen.kind === "text" || seen.kind === "json" || seen.kind === "json_bad") {
      const why = "返回的不是网页（" + this._catName(seen.kind) + "），入口可能指向了接口域或反代";
      this._log("[" + tag + "] GET " + path + " → HTTP " + status + " · " + why);
      this._noteWebFail(why);
      throw this._webErr(why, true);
    }

    this._webWhy = "";
    this._webDeadUntil = 0;
    this._lastHost = base;
    return body;
  }

  /** 打开 HTML 并解析：必然 try / finally { doc.dispose(); } */
  async _webParse(path, label, parse) {
    const body = await this._webFetch(path, label);
    let doc = null;
    try {
      doc = new HtmlDocument(body);
    } catch (e) {
      throw this._webErr("HTML 解析失败（" + (this._s(e && e.message) || "HtmlDocument 初始化异常") + "）", false);
    }
    try {
      return parse(doc);
    } finally {
      try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
    }
  }

  _one(root, sel) {
    if (!root) return null;
    try { return root.querySelector(sel); } catch (e) { return null; }
  }

  _nodes(root, sel) {
    if (!root) return [];
    let list = null;
    try { list = root.querySelectorAll(sel); } catch (e) { return []; }
    if (!list) return [];
    if (typeof list.length === "number") return list;
    try { return Array.from(list); } catch (e) { return []; }
  }

  _hrefs(root, prefix) {
    const out = [];
    const as = this._nodes(root, "a");
    for (let i = 0; i < as.length; i++) {
      const h = this._attr(as[i], "href");
      if (!h || (prefix && h.indexOf(prefix) !== 0)) continue;
      out.push({ href: h, el: as[i] });
    }
    return out;
  }

  _webDecode(s) {
    const v = this._s(s);
    if (!v) return "";
    try { return decodeURIComponent(v); } catch (e) { return v; }
  }

  _webSeg(s) {
    const v = this._s(s);
    if (!v) return "";
    try { return encodeURIComponent(v); } catch (e) { return v; }
  }

  _webSegs(href) {
    const parts = this._s(href).split("#")[0].split("?")[0].split("/");
    const out = [];
    for (let i = 0; i < parts.length; i++) if (parts[i]) out.push(this._webDecode(parts[i]));
    return out;
  }

  _webIdOf(href) {
    const parts = this._webSegs(href);
    if (parts.length < 2) return "";
    return parts[0] === "eps" || parts[0] === "page" ? this._clean(parts[1]) : "";
  }

  /** 标题去掉结尾的「 (35)」总页数标记 */
  _webTitleOf(raw) {
    const s = this._clean(raw);
    if (!s) return "";
    const m = s.match(/\s*\((\d+)\)\s*$/);
    return this._clean(m && typeof m.index === "number" ? s.slice(0, m.index) : s);
  }

  _webTotalOf(raw) {
    const s = this._clean(raw);
    const m = s ? s.match(/\((\d+)\)\s*$/) : null;
    return m ? this._num(m[1], 1) : 1;
  }

  _webIsHash(s) {
    const v = this._s(s).trim();
    return v.length >= 16 && /^[0-9a-f]+$/i.test(v);
  }

  /** /author/ 与 /cat/ 链接的按钮文案（去重） */
  _webLinks(root, prefix, skipHash) {
    const out = [];
    const links = this._hrefs(root, prefix);
    for (let i = 0; i < links.length; i++) {
      const t = this._text(links[i].el) || this._text(this._one(links[i].el, "button"));
      if (t && (!skipHash || !this._webIsHash(t)) && out.indexOf(t) < 0) out.push(t);
    }
    return out;
  }
  _webAuthors(root) { return this._webLinks(root, "/author/", false); }
  _webTags(root) { return this._webLinks(root, "/cat/", true); }

  _webDate(root) {
    const m = this._text(this._one(root, "p.comic-date")).match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return "";
    const mm = this._num(m[2], 0);
    const dd = this._num(m[3], 0);
    return m[1] + "-" + (mm < 10 ? "0" + mm : String(mm)) + "-" + (dd < 10 ? "0" + dd : String(dd));
  }

  _webCard(card) {
    const title = this._webIdOf(this._attr(this._one(card, "a"), "href"));
    if (!title) return null;
    const shown = this._webTitleOf(this._text(this._one(card, "p.comic-title"))) || title;
    const img = this._one(card, "img.comic-thumb") || this._one(card, "img");
    return new Comic({
      id: JM_WEB_PREFIX + title,
      title: shown,
      subTitle: this._webAuthors(card).join(" / "),
      cover: this._webPickOne(this._webCandOf(img), this._webImgMode()),
      tags: this._webTags(card),
      description: this._webDate(card)
    });
  }

  _webListFrom(doc) {
    const comics = this._collect(this._nodes(doc, JM_WEB_CARD_SEL), (c) => this._webCard(c));
    let maxPage = 1;
    const pag = this._one(doc, "ul.pagination");
    if (pag) {
      const as = this._nodes(pag, "a");
      for (let i = 0; i < as.length; i++) {
        const n = this._num(this._text(as[i]), 0);
        if (n > maxPage) maxPage = n;
      }
    }
    return { comics: comics, maxPage: maxPage };
  }

  _webCatName(code) { return this._s(JM_WEB_CATS[this._s(code).trim()]) || JM_WEB_HOME_CAT; }

  async _webList(cat, page) {
    const p = Math.max(1, this._num(page, 1));
    const path = "/cat/" + this._webSeg(this._webCatName(cat)) + (p > 1 ? "/" + p : "");
    return await this._webParse(path, "分类列表", (doc) => this._webListFrom(doc));
  }

  async _webSearch(keyword, page) {
    const kw = this._s(keyword).trim();
    if (!kw) return { comics: [], maxPage: 1 };
    const p = Math.max(1, this._num(page, 1));
    const path = "/search/" + this._webSeg(kw) + (p > 1 ? "/" + p : "");
    return await this._webParse(path, "搜索结果", (doc) => this._webListFrom(doc));
  }

  async _webInfo(id) {
    const title = this._webTitleId(id);
    if (!title) throw new Error("禁漫天堂（网页线路）：作品 ID 非法：" + this._s(id));
    const path = "/eps/" + this._webSeg(title);

    return await this._webParse(path, "作品详情", (doc) => {
      let block = null;
      const rows = this._nodes(doc, "div.row.col-md-6.col-xs-12");
      for (let i = 0; i < rows.length; i++) {
        if (this._one(rows[i], "p.comic-title")) { block = rows[i]; break; }
      }
      if (!block) block = doc;

      const rawTitle = this._text(this._one(block, "p.comic-title"));
      const shown = this._webTitleOf(rawTitle) || title;
      const authors = this._webAuthors(block);
      const tags = this._webTags(block);
      const img = this._one(block, "img.comic-thumb") || this._one(block, "img");

      // 章节：全文档 /page/<当前标题>/<话号>
      const items = [];
      const links = this._hrefs(doc, "/page/");
      for (let i = 0; i < links.length; i++) {
        const parts = this._webSegs(links[i].href);
        if (parts.length < 3 || parts[1] !== title) continue;
        const ep = this._clean(parts[2]);
        if (!ep) continue;
        const name = this._text(links[i].el) || this._text(this._one(links[i].el, "button")) || "第" + ep + "話";
        if (items.length && items[items.length - 1].id === ep) continue;
        items.push({ id: ep, name: name });
      }

      // 章节 key 加 w_ 前缀：标明来源，也避免纯数字 key 被按数值重排
      const chapters = {};
      if (!items.length) chapters[JM_WEB_PREFIX + "1"] = "第1話";
      else for (let i = 0; i < items.length; i++) chapters[JM_WEB_PREFIX + items[i].id] = items[i].name;

      const tagMap = {};
      if (authors.length) tagMap["作者"] = authors;
      if (tags.length) tagMap["分类"] = tags;

      const totalPages = this._webTotalOf(rawTitle);
      return new ComicDetails({
        title: shown,
        subTitle: authors.join(" / "),
        cover: this._webPickOne(this._webCandOf(img), this._webImgMode()),
        tags: tagMap,
        chapters: chapters,
        description: "",
        updateTime: this._webDate(block),
        maxPage: totalPages > 1 ? totalPages : 1,
        recommend: [],
        url: this._webBase() + path
      });
    });
  }

  /** 从 onerror 内联脚本抠签名地址（必须解 &amp;，否则参数名被污染） */
  _webSignedOf(text) {
    const s = this._s(text);
    if (!s) return "";
    let m = s.match(/src\s*=\s*['"]([^'"]+)['"]/i);
    if (!m) m = s.match(/(https?:\/\/images\.[^\s'";]+)/i);
    if (!m) m = s.match(/(https?:\/\/[^\s'";]+X-Amz-Signature[^\s'";]+)/i);
    return m && m[1] ? this._absImg(m[1]) : "";
  }

  _webImgPlaceholder(u) {
    const s = this._s(u).toLowerCase();
    if (!s) return true;
    return s.indexOf("data:") === 0 || /(loading|placeholder|lazy|blank|spacer|1x1)/.test(s);
  }

  /** 单个 <img> → { direct, signed, locked }（列表封面 / 详情封面 / 正文图共用） */
  _webCandOf(node) {
    if (!node) return null;

    let direct = this._s(this._attr(node, "data-src")) || this._s(this._attr(node, "src"));
    if (this._webImgPlaceholder(direct)) direct = "";
    direct = this._absImg(direct);

    // 前 3 张图把签名地址放在 onerror，其余在 data-fallback，两处都要读
    let signed = this._s(this._attr(node, "data-fallback")) || this._webSignedOf(this._attr(node, "onerror"));
    signed = this._absImg(signed);
    if (this._webImgPlaceholder(signed)) signed = "";

    let locked = "";
    const rawLocked = this._attr(node, "data-locked");
    if (rawLocked) locked = this._absImg(this._webUnlock(rawLocked));

    return direct || signed || locked ? { direct: direct, signed: signed, locked: locked } : null;
  }

  _webImgCands(doc) {
    let nodes = this._nodes(doc, "img.comic-thumb");
    if (!nodes.length) nodes = this._nodes(doc, "img.jcomic-img");
    const out = [];
    const seen = [];
    for (let i = 0; i < nodes.length; i++) {
      const cand = this._webCandOf(nodes[i]);
      if (!cand) continue;
      const sig = cand.direct + "|" + cand.signed + "|" + cand.locked;
      if (seen.indexOf(sig) >= 0) continue;
      seen.push(sig);
      out.push(cand);
    }
    return out;
  }

  /** 网页图床替换（webImgHost）：只换主机，路径与签名查询串原样保留 */
  _webImgRewrap(url) {
    const base = this._imgHost(this._setting("webImgHost", ""));
    if (!base) return url;
    const u = this._absImg(url);
    if (!u) return "";
    const m = u.match(/^https?:\/\/[^/]+(\/.*)?$/i);
    return base + (m && m[1] ? m[1] : "");
  }

  _webImgMode() { return this._setting("webImgSigned", true) ? "signed" : "direct"; }

  _webPickOne(cand, mode) {
    if (!cand) return "";
    const u = mode === "direct" ? cand.direct || cand.locked || cand.signed : cand.signed || cand.locked || cand.direct;
    return u ? this._webImgRewrap(u) : "";
  }

  _webPickAll(cands, mode) {
    const out = [];
    for (let i = 0; i < cands.length; i++) {
      const u = this._webPickOne(cands[i], mode);
      if (u && out.indexOf(u) < 0) out.push(u);
    }
    return out;
  }

  /** 还原 data-locked：去前缀 → 反转 → base64 → UTF-8 */
  _webUnlock(locked) {
    let s = this._s(locked).trim();
    if (!s) return "";
    const tag = "JCOMIC_TRAPS_";
    if (s.indexOf(tag) === 0) s = s.slice(tag.length);
    s = s.split("").reverse().join("");

    let bin = "";
    try {
      if (typeof atob !== "function") return "";
      bin = atob(s);
    } catch (e) {
      return "";
    }
    let enc = "";
    for (let i = 0; i < bin.length; i++) {
      let h = bin.charCodeAt(i).toString(16);
      if (h.length < 2) h = "0" + h;
      enc += "%" + h;
    }
    try { return decodeURIComponent(enc); } catch (e) { return bin; }
  }

  /** 首图自检：当前策略失败即换另一种策略，结果按「主机+策略」缓存 */
  async _webImgFix(cands, mode, label) {
    const preferred = mode === "direct" ? "direct" : "signed";
    const urls = this._webPickAll(cands, preferred);
    if (!cands.length || !urls.length || !this._setting("imgProbe", true)) {
      return { mode: preferred, urls: urls, tried: [] };
    }

    const headers = this._webImageHeaders();
    const first = this._webPickOne(cands[0], preferred);
    const r1 = await this._checkImg(first, "web|" + preferred + "|" + this._hostOf(first), headers, label + "·" + preferred);
    if (r1.ok) return { mode: preferred, urls: urls, tried: [r1] };

    const altMode = preferred === "signed" ? "direct" : "signed";
    const altFirst = this._webPickOne(cands[0], altMode);
    const tried = [r1];
    if (!altFirst || altFirst === first) return { mode: preferred, urls: urls, tried: tried };

    const r2 = await this._checkImg(altFirst, "web|" + altMode + "|" + this._hostOf(altFirst), headers, label + "·" + altMode);
    tried.push(r2);
    if (r2.ok) {
      this._log("[图片] 策略切换：" + preferred + " 不可用（HTTP " + r1.status + "）→ 改用 " + altMode + "（HTTP 200）");
      return { mode: altMode, urls: this._webPickAll(cands, altMode), tried: tried };
    }
    return { mode: preferred, urls: urls, tried: tried };
  }

  async _webEp(comicId, epId) {
    const title = this._webTitleId(comicId);
    let ep = this._s(epId).trim();
    if (ep.indexOf(JM_WEB_PREFIX) === 0) ep = ep.slice(JM_WEB_PREFIX.length);
    ep = this._clean(ep);
    if (!title || !ep) return { images: [] };

    const path = "/page/" + this._webSeg(title) + "/" + this._webSeg(ep);
    const cands = await this._webParse(path, "章节图片", (doc) => this._webImgCands(doc));
    if (!cands.length) {
      throw new Error("禁漫天堂（网页线路）：该章节没有解析到图片（" + title + " / " + ep + "），页面结构可能已变更");
    }

    const fixed = await this._webImgFix(cands, this._webImgMode(), "章节首图");
    if (!fixed.urls.length) throw new Error("禁漫天堂（网页线路）：图片地址解析为空（" + title + " / " + ep + "）");

    // 两种策略都被明确拒绝（404/403）才报错：否则只会得到整章破图
    const last = fixed.tried.length ? fixed.tried[fixed.tried.length - 1] : null;
    if (last && !last.ok && (last.status === 404 || last.status === 403)) throw new Error(this._imgFailMsg(fixed, cands.length));
    return { images: fixed.urls };
  }

  /** 图片全挂：状态 + 示例地址 + 请求头 + 处理建议（日志留完整签名地址） */
  _imgFailMsg(fixed, count) {
    const tried = fixed && fixed.tried ? fixed.tried : [];
    const rows = [];
    for (let i = 0; i < tried.length; i++) {
      const t = tried[i];
      rows.push((i === 0 ? "首选 " : "备选 ") + this._hostOf(t.url) + " → HTTP " + this._num(t.status, 0) + (t.why ? "（" + t.why + "）" : ""));
    }
    let msg = "禁漫天堂（网页线路）：图片取不到（共 " + count + " 张）" + (rows.length ? "：" + rows.join("；") : "：");
    const first = tried.length ? tried[0].url : "";
    if (first) {
      msg += "。示例地址：" + this._brief(first, 140);
      this._log("[图片] 完整示例地址：" + first);
    }
    msg += "。请求头：" + (this._setting("imgReferer", true) ? "带 Referer(" + this._webBase() + "/)" : "不带 Referer") + "。";
    msg += "两条都 404 → 直链是假地址且签名也被拒；一条 0 + 一条 404 → 图床域名不可达；两条 403 → 防盗链，先关「图片请求附带 Referer」。";
    msg += "可尝试：①「网页图床替换」填自己的反代（/ <key> 与查询串原样转发到 images.jcomic.net）；②关掉「进章节时探测首图」后重进。";
    this._log("[图片] " + msg);
    return msg;
  }

  /** 路由：仅「整轮全挂」（jmNoRoute）才降级网页，业务错误原样抛 */
  async _route(apiFn, webFn) {
    const mode = this._webMode();
    const allowWeb = mode !== "off";

    if (mode === "web" && this._webDeadUntil > Date.now()) {
      const left = Math.ceil((this._webDeadUntil - Date.now()) / 1000);
      throw this._webErr("最近一次失败：" + (this._s(this._webWhy) || "未知") + "（约 " + left + " 秒后可重试）", true);
    }

    if (allowWeb && this._webFirst()) {
      try {
        const r = await webFn();
        this._markWeb(true);
        return r;
      } catch (e) {
        if (mode === "web") throw e;
        this._markWeb(false);
        if (e && e.jmWebDown) this._log("[网页线路] 不可用，转回接口线路：" + (this._s(e.message) || "未知"));
      }
    }

    try {
      const r = await apiFn();
      if (this._routeWeb) this._markWeb(false);
      return r;
    } catch (e) {
      if (!allowWeb || !(e && e.jmNoRoute)) throw e;
      this._markWeb(true);
      this._log("[接口线路] 全部不可用 → 改用网页线路（" + this._webBase() + "）：" + (this._s(e.message) || ""));
      try {
        return await webFn();
      } catch (we) {
        const err = new Error((this._s(e.message) || "接口线路全挂") + "；网页线路同样失败：" + (this._s(we.message) || "未知"));
        err.jmNoRoute = true;
        throw err;
      }
    }
  }

  /* ---------------- 图片地址（接口线路） ---------------- */

  /** 图床规范化：补协议、去引号/数组、去 /media 尾巴、折叠斜杠（否则 /media/media/photos → 404） */
  _imgHost(raw) {
    const list = this._arr(raw);
    if (list.length) {
      for (let i = 0; i < list.length; i++) {
        const one = this._imgHost(list[i]);
        if (one) return one;
      }
      return "";
    }
    const o = this._obj(raw);
    if (o) return this._imgHost(this._field(o, "host") || this._field(o, "url") || this._field(o, "domain"));

    let s = this._s(raw).trim().replace(/^[\s"'`<>]+/, "").replace(/[\s"'`<>]+$/, "").replace(/&amp;/gi, "&");
    if (!s || s === "null" || s === "undefined") return "";
    if (s.indexOf("//") === 0) s = "https:" + s;
    else if (!/^https?:\/\//i.test(s)) s = "https://" + s.replace(/^\/+/, "");
    s = s.replace(/^(https?:\/\/)[^/@]+@/i, "$1");
    s = s.replace(/([^:])\/{2,}/g, "$1/").replace(/\/+$/, "");
    s = s.replace(/\/(media(\/(albums|photos|users))?)$/i, "").replace(/\/+$/, "");
    return /^https?:\/\/[^/]+/.test(s) ? s : "";
  }

  _imgSource() {
    if (this._imgHost(this._setting("imgBase", ""))) return "custom";
    return this._imgHost(this._imgCdn) ? "setting" : "default";
  }

  _imgBase() {
    return this._imgHost(this._setting("imgBase", "")) || this._imgHost(this._imgCdn) || JM_DEFAULT_IMG;
  }

  _albumId(id) {
    let s = this._s(id).trim();
    if (/^jm\d+$/i.test(s)) s = s.slice(2);
    return s;
  }

  _coverUrl(id) {
    const aid = this._albumId(id);
    return aid ? this._imgBase() + "/media/albums/" + aid + "_3x4.jpg" : "";
  }

  /** 正文图：完整 URL 透传；name 自带 media/photos 前缀时自动补/去 */
  _photoUrl(epId, name) {
    let n = this._s(name).trim();
    if (!n) return "";
    if (/^https?:\/\//i.test(n) || n.indexOf("//") === 0) return this._absImg(n);
    n = n.replace(/&amp;/gi, "&").replace(/^\/+/, "");
    if (/^media\//i.test(n)) return this._imgBase() + "/" + n;
    if (/^photos\//i.test(n)) return this._imgBase() + "/media/" + n;
    return this._imgBase() + "/media/photos/" + this._s(epId).trim() + "/" + n;
  }

  _apiPhotos(epId, names) {
    const list = this._arr(names);
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const u = this._photoUrl(epId, list[i]);
      if (u && out.indexOf(u) < 0) out.push(u);
    }
    return out;
  }

  /** 接口图床自检：setting 来源失败时退回内置兜底（custom 尊重用户，不动） */
  async _apiImgFix(epId, names, images) {
    if (!images.length || !this._setting("imgProbe", true)) return images;

    const headers = this._imgHeaders();
    const first = images[0];
    const r1 = await this._checkImg(first, "api|" + this._hostOf(first), headers, "章节首图");
    if (r1.ok) return images;

    const src = this._imgSource();
    this._log(
      "[图片] 接口图床不可用（来源 " + src + "，HTTP " + r1.status + "，referer=" + (headers.referer || "无") + "）：" +
        this._imgBase() + " · 示例 " + this._brief(first, 110)
    );
    if (src !== "setting") return images;

    const saved = this._imgCdn;
    this._imgCdn = "";
    const alt = this._apiPhotos(epId, names);
    const altFirst = alt.length ? alt[0] : "";
    const r2 = await this._checkImg(altFirst, "api|" + this._hostOf(altFirst), headers, "章节首图·兜底", JM_IMG_PROBE_ALT);
    if (r2.ok) {
      this._log("[图片] 图床切换：img_host 404 → 内置 " + this._imgBase() + " 可读，本章改用兜底图床");
      return alt;
    }
    this._imgCdn = saved;
    this._log("[图片] 兜底图床同样不可用（HTTP " + r2.status + "），保留原图床地址");
    return images;
  }

  /** 图片 URL 规范化：解 &amp;、补协议、去重复拼接；签名查询串原样保留 */
  _absImg(raw) {
    let s = this._s(raw).trim().replace(/&amp;/gi, "&");
    if (!s || s.indexOf("data:") === 0 || s.indexOf("blob:") === 0) return "";
    if (s.indexOf("//") === 0) s = "https:" + s;
    else if (!/^https?:\/\//i.test(s)) {
      s = /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(s) ? "https://" + s : this._webBase() + (s.charAt(0) === "/" ? s : "/" + s);
    }
    const qi = s.indexOf("?");
    let head = qi >= 0 ? s.slice(0, qi) : s;
    const tail = qi >= 0 ? s.slice(qi) : "";
    const again = head.indexOf("http", 1);
    if (again > 0) head = head.slice(again);
    head = head.replace(/([^:])\/{2,}/g, "$1/");
    return head + tail;
  }

  /** 图片可用性探测：只关心状态码，成功 10 分钟 / 失败 60 秒缓存；wait 可覆盖默认上限 */
  async _checkImg(url, key, headers, label, wait) {
    const u = this._s(url);
    if (!u) return { ok: false, status: 0, why: "图片地址为空", at: Date.now(), url: "" };

    const ck = this._s(key) || this._hostOf(u);
    const hit = this._imgCache[ck];
    if (hit && Date.now() - this._num(hit.at, 0) < (hit.ok ? JM_IMG_KEEP : JM_IMG_KEEP_BAD)) return hit;

    const ms = this._num(wait, 0) > 0 ? this._num(wait, 0) : JM_IMG_TIMEOUT;
    let status = 0;
    let why = "";
    try {
      const res = await this._raceTimeout(Network.get(u, headers), ms, label || "图片");
      status = res && typeof res.status === "number" ? res.status : 0;
      if (!status) why = "无 HTTP 状态（连接被拦截/未返回）";
    } catch (e) {
      status = 0;
      why = this._netCat(this._s(e && e.message)).why;
    }

    const rec = {
      ok: status === 200,
      status: status,
      why: status === 200 ? "" : why || this._httpWhy(status, this._httpCat(status)),
      at: Date.now(),
      url: u
    };
    this._imgCache[ck] = rec;
    this._log(
      "[图片] " + (label || "首图") + " → HTTP " + status + (rec.ok ? " · 可读" : " · " + rec.why) +
        " · " + (headers && headers.referer ? "referer=" + headers.referer : "无 referer") + " · " + this._brief(u, 110)
    );
    return rec;
  }

  /** 自定义图床用同站 Referer；内置接口图床对齐 APP 的 localhost */
  _imgReferer() {
    const base = this._imgHost(this._setting("imgBase", ""));
    return base ? base + "/" : "https://localhost/";
  }

  _imgHeaders() {
    const h = {
      "user-agent": JM_UA,
      accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      "x-requested-with": JM_APP_PKG
    };
    if (this._setting("imgReferer", true)) h.referer = this._imgReferer();
    return h;
  }

  /* ---------------- 数据 → Comic ---------------- */

  _dateOf(sec) {
    const n = this._num(sec, 0);
    if (!n) return "";
    const d = new Date(n * 1000);
    if (isNaN(d.getTime())) return "";
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" + m : String(m)) + "-" + (day < 10 ? "0" + day : String(day));
  }

  _authorOf(obj) {
    return this._joinList(this._arr(this._field(obj, "author"))) || this._clean(this._field(obj, "author"));
  }

  /** 排序值白名单：兼容 "mr" / "mr-最近" / "o=mr" */
  _orderOf(v, def) {
    let s = this._s(v).trim();
    if (!s) return def;
    const eq = s.indexOf("=");
    if (eq >= 0) s = s.slice(eq + 1).trim();
    const dash = s.indexOf("-");
    if (dash > 0) s = s.slice(0, dash).trim();
    return JM_ORDERS.indexOf(s) >= 0 ? s : def;
  }

  _firstOption(options, def) {
    if (!options) return def;
    if (typeof options === "string") return this._orderOf(options, def);
    const list = this._arr(options);
    for (let i = 0; i < list.length; i++) {
      const v = this._orderOf(this._s(list[i]).trim(), "");
      if (v) return v;
    }
    return def;
  }

  _comicFrom(item) {
    const c = this._obj(item);
    if (!c) return null;
    const id = this._s(this._field(c, "id")).trim();
    const title = this._clean(this._field(c, "name")) || this._clean(this._field(c, "title"));
    if (!id || !title) return null;

    const tags = [];
    const t1 = this._clean(this._field(this._obj(this._field(c, "category")), "title"));
    const t2 = this._clean(this._field(this._obj(this._field(c, "category_sub")), "title"));
    if (t1) tags.push(t1);
    if (t2 && tags.indexOf(t2) < 0) tags.push(t2);

    return new Comic({
      id: id,
      title: title,
      subTitle: this._authorOf(c),
      cover: this._coverUrl(id),
      tags: tags,
      description: this._clean(this._field(c, "description"))
    });
  }

  /** 接口列表分页：total / 每页 80 */
  _paged(data, p) {
    const comics = this._collect(this._arr(this._field(data, "content")), (e) => this._comicFrom(e));
    const total = this._num(this._field(data, "total"), 0);
    let maxPage = total > 0 ? Math.ceil(total / JM_PAGE_SIZE) : 1;
    if (maxPage < p) maxPage = p;
    return { comics: comics, maxPage: maxPage };
  }

  async _filter(order, cat, page) {
    const o = this._orderOf(order, "mr");
    const c = this._s(cat).trim() || "0";
    const p = Math.max(1, this._num(page, 1));
    return await this._route(
      async () => {
        const data = await this._getObj(
          "/categories/filter?o=" + encodeURIComponent(o) + "&c=" + encodeURIComponent(c) + "&page=" + p,
          "分类列表"
        );
        return this._paged(data, p);
      },
      // 网页站无排序参数，只按 /cat/<分类> 分页
      async () => await this._webList(c, p)
    );
  }

  /* ---------------- 探索 / 分类 / 搜索 ---------------- */

  explore = [
    { title: "禁漫天堂·最近更新", type: "multiPageComicList", load: async (page) => await this._filter("mr", "0", page) },
    { title: "禁漫天堂·同人", type: "multiPageComicList", load: async (page) => await this._filter("mr", "doujin", page) },
    { title: "禁漫天堂·短篇", type: "multiPageComicList", load: async (page) => await this._filter("mr", "short", page) }
  ];

  category = {
    title: "禁漫天堂",
    enableRankingPage: true,
    parts: [
      {
        name: "类型",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部", param: "" } } },
          { label: "同人", target: { page: "category", attributes: { category: "同人", param: "doujin" } } },
          { label: "单本", target: { page: "category", attributes: { category: "单本", param: "single" } } },
          { label: "短篇", target: { page: "category", attributes: { category: "短篇", param: "short" } } },
          { label: "韩漫", target: { page: "category", attributes: { category: "韩漫", param: "hanman" } } },
          { label: "美漫", target: { page: "category", attributes: { category: "美漫", param: "meiman" } } },
          { label: "Cosplay", target: { page: "category", attributes: { category: "Cosplay", param: "another_cosplay" } } },
          { label: "3D", target: { page: "category", attributes: { category: "3D", param: "3D" } } },
          { label: "其他类", target: { page: "category", attributes: { category: "其他类", param: "another" } } }
        ]
      }
    ]
  };

  categoryComics = {
    optionList: [
      { label: "排序", options: ["mr-最近更新", "mv-总排行", "mv_m-月排行", "mv_w-周排行", "mv_t-日排行", "mp-最多图片", "tf-最多喜欢"] }
    ],
    load: async (category, param, options, page) => {
      const c = this._s(param).trim() || "0";
      return await this._filter(this._orderOf(this._firstOption(options, "mr"), "mr"), c, page);
    },
    ranking: {
      options: ["mv-总排行", "mv_m-月排行", "mv_w-周排行", "mv_t-日排行"],
      // 网页站无排行分区：降级为「最近更新」
      load: async (option, page) => await this._filter(this._orderOf(option, "mv"), "0", page)
    }
  };

  search = {
    optionList: [
      { label: "排序", options: ["mr-最近更新", "mv-总排行", "mv_m-月排行", "mv_w-周排行", "mv_t-日排行", "mp-最多图片", "tf-最多喜欢"] }
    ],
    load: async (keyword, options, page) => {
      const kw = this._s(keyword).trim();
      if (!kw) return { comics: [], maxPage: 1 };
      const o = this._orderOf(this._firstOption(options, "mr"), "mr");
      const p = Math.max(1, this._num(page, 1));
      return await this._route(
        async () => {
          // 站点把空格当 "+" 处理
          let url = "/search?search_query=" + encodeURIComponent(kw).replace(/%20/g, "+") + "&o=" + encodeURIComponent(o);
          if (p > 1) url += "&page=" + p;
          return this._paged(await this._getObj(url, "搜索结果"), p);
        },
        async () => await this._webSearch(kw, p)
      );
    }
  };

  /* ---------------- 详情 / 章节 / 图片 ---------------- */

  comic = {
    idMatch: "^(w_.+|\\d+|jm\\d+)$",

    link: {
      domains: [
        "18comic.vip", "www.18comic.vip", "18comic.org", "jmcomic.me", "jmcomic1.me",
        "www.cdnsha.org", "www.cdntwice.org", "www.cdnaspa.cc", "www.cdnntr.cc", "jcomic.net"
      ],
      linkToId: (url) => {
        const s = this._s(url);
        if (!s) return null;
        if (/jcomic\.net/i.test(s)) {
          const m = s.match(/\/(?:eps|page)\/([^/?#]+)/i);
          if (!m || !m[1]) return null;
          const t = this._clean(this._webDecode(m[1]));
          return t ? JM_WEB_PREFIX + t : null;
        }
        if (/\/chapter[/?]/i.test(s) || /[?&]cid=\d+/i.test(s)) return null;
        const m = s.match(/\/album\/(\d+)/i) || s.match(/\/comic\/(\d+)/i) || s.match(/[?&](?:id|aid)=(\d+)/i);
        return m && m[1] ? m[1] : null;
      }
    },

    loadInfo: async (id) => {
      const raw = this._s(id).trim();
      if (this._isWebId(raw)) return await this._webInfo(raw);

      let aid = raw;
      if (aid.indexOf("jm") === 0) aid = aid.slice(2);
      if (!/^\d+$/.test(aid)) throw new Error("禁漫天堂：作品 ID 非法：" + this._s(id));

      // 网页线路用作品名做 id，数字 id 无法定位
      if (this._webFirst()) {
        throw new Error(
          "禁漫天堂：当前走网页线路（jcomic.net），数字作品 ID " + aid + " 无法定位到该站作品；请从「最近更新 / 搜索」列表重新打开该作品。"
        );
      }

      const data = await this._getObj("/album?id=" + aid, "作品详情");
      const title = this._clean(this._field(data, "name"));
      if (!title) throw new Error("禁漫天堂：详情接口未返回作品名（ID " + aid + "），站点结构可能已变更");

      const author = this._authorOf(data);
      const views = this._clean(this._field(data, "total_views"));

      const tags = {};
      const authors = this._strList(this._arr(this._field(data, "author")));
      if (authors.length) tags["作者"] = authors;
      const works = this._strList(this._arr(this._field(data, "works")));
      if (works.length) tags["作品"] = works;
      const actors = this._strList(this._arr(this._field(data, "actors")));
      if (actors.length) tags["角色"] = actors;
      const tagNames = this._strList(this._arr(this._field(data, "tags")));
      if (tagNames.length) tags["标签"] = tagNames;
      if (views) tags["观看"] = [views];

      // 章节：按 sort 升序（旧 → 新），缺失 sort 保持接口顺序
      const series = this._arr(this._field(data, "series"));
      const items = [];
      for (let i = 0; i < series.length; i++) {
        const e = this._obj(series[i]);
        if (!e) continue;
        const eid = this._s(this._field(e, "id")).trim();
        if (!eid) continue;
        items.push({ id: eid, sort: this._num(this._field(e, "sort"), items.length + 1), name: this._clean(this._field(e, "name")) });
      }
      items.sort((a, b) => (a.sort === b.sort ? 0 : a.sort < b.sort ? -1 : 1));

      // 纯数字 key 会被 JS 按数值升序枚举，加 c_ 前缀锁序
      const chapters = {};
      for (let i = 0; i < items.length; i++) chapters[JM_EP_PREFIX + items[i].id] = items[i].name || "第" + (i + 1) + "話";
      if (!items.length) chapters[JM_EP_PREFIX + aid] = "第1話";

      const recommend = [];
      const related = this._arr(this._field(data, "related_list"));
      for (let i = 0; i < related.length && recommend.length < 12; i++) {
        const c = this._comicFrom(related[i]);
        if (c) recommend.push(c);
      }

      return new ComicDetails({
        title: title,
        subTitle: this._join([author, views ? "观看 " + views : ""], " · "),
        cover: this._coverUrl(aid),
        tags: tags,
        chapters: chapters,
        description: this._clean(this._field(data, "description")),
        updateTime: this._dateOf(this._field(data, "addtime")),
        likesCount: this._num(this._field(data, "likes"), 0),
        recommend: recommend,
        url: this.baseUrl + "/album/" + aid
      });
    },

    loadEp: async (comicId, epId) => {
      if (this._isWebId(comicId) || this._isWebId(epId)) return await this._webEp(comicId, epId);

      let eid = this._s(epId).trim();
      if (eid.indexOf(JM_EP_PREFIX) === 0) eid = eid.slice(JM_EP_PREFIX.length);
      if (!/^\d+$/.test(eid)) return { images: [] };

      const data = await this._getObj("/chapter?id=" + eid, "章节图片");
      const names = this._arr(this._field(data, "images"));
      let images = this._apiPhotos(eid, names);
      if (!images.length) throw new Error("禁漫天堂：该章节没有返回图片（epId " + eid + "）");
      images = await this._apiImgFix(eid, names, images);
      return { images: images };
    },

    /** 正文图：按 epId 判定是否切块还原；网页线路（jcomic）不还原 */
    onImageLoad: (url, comicId, epId) => {
      const u = this._absImg(url);
      if (this._isWebId(comicId) || this._isWebId(epId) || u.indexOf("jcomic.") >= 0) {
        if (u.indexOf(JM_WEB_IMG_DIRECT) >= 0) {
          this._log("[图片] 正文图仍是直链（已确认 404）：" + this._brief(u, 110) + "，建议开启「网页图片用签名地址」");
        }
        return { url: this._webImgRewrap(u), headers: this._webImageHeaders() };
      }

      const out = { url: u, headers: this._imgHeaders() };
      let eid = this._s(epId).trim();
      if (eid.indexOf(JM_EP_PREFIX) === 0) eid = eid.slice(JM_EP_PREFIX.length);
      const num = this._scrambleNum(eid, this._pictureName(u));
      if (num > 1 && !/\.gif(\?|$)/i.test(u)) out.modifyImage = this._modifyImageCode(num);
      return out;
    },

    onThumbnailLoad: (url) => {
      const u = this._absImg(url);
      return u.indexOf("jcomic.") >= 0
        ? { url: this._webImgRewrap(u), headers: this._webImageHeaders() }
        : { url: u, headers: this._imgHeaders() };
    },

    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      return t ? { page: "search", attributes: { text: t, keyword: t } } : null;
    }
  };

  /* ---------------- 切片还原 ---------------- */

  _pictureName(url) {
    let s = this._s(url);
    const q = s.indexOf("?");
    if (q >= 0) s = s.slice(0, q);
    const f = s.indexOf("#");
    if (f >= 0) s = s.slice(0, f);
    const slash = s.lastIndexOf("/");
    const name = slash >= 0 ? s.slice(slash + 1) : s;
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(0, dot) : name;
  }

  _scrambleNum(epId, name) {
    const id = this._num(epId, 0);
    if (!id || id < JM_SCRAMBLE_ID) return 0;
    if (id < 268850) return 10;
    let hash = "";
    try { hash = this._md5Hex(String(id) + this._s(name)); } catch (e) { return 0; }
    if (!hash) return 0;
    return (hash.charCodeAt(hash.length - 1) % (id > 421926 ? 8 : 10)) * 2 + 2;
  }

  /** 宿主侧执行的反切块脚本：把命中块倒序写回 */
  _modifyImageCode(num) {
    return [
      "let modifyImage = (image) => {",
      "const num = " + num + ";",
      "const bs = Math.floor(image.height / num), rm = image.height % num, blocks = [];",
      "for (let i = 0; i < num; i++) { const s = i * bs; blocks.push({ start: s, end: s + bs + (i !== num - 1 ? 0 : rm) }); }",
      "const res = Image.empty(image.width, image.height);",
      "let y = 0;",
      "for (let i = blocks.length - 1; i >= 0; i--) { const h = blocks[i].end - blocks[i].start; res.fillImageRangeAt(0, y, image, 0, blocks[i].start, image.width, h); y += h; }",
      "return res;",
      "};"
    ].join("\n");
  }

  /* ---------------- 账号 ---------------- */

  account = {
    login: async (username, password) => {
      // 宿主有两种传法：login(u, p) 与 login({ username, password })，都接住
      const box = this._obj(username);
      const u = this._clean(box ? (this._field(box, "username") || this._field(box, "email") || this._field(box, "account")) : username);
      const pw = this._s(box ? this._field(box, "password") : password);
      if (!u || !pw) throw new Error("禁漫天堂：请输入账号与密码");
      const body = "username=" + encodeURIComponent(u) + "&password=" + encodeURIComponent(pw);
      const data = await this._apiPost("/login", body);
      const uid = this._clean(this._field(data, "uid"));
      if (!uid) {
        const msg =
          this._clean(this._field(data, "errorMsg")) ||
          this._clean(this._field(data, "msg")) ||
          this._clean(this._field(data, "error"));
        throw new Error(
          "禁漫天堂：登录未返回 uid" + (msg ? "（" + msg + "）" : "") +
          "。账号或密码可能不正确，或该线路对登录加了网页端/验证码校验。"
        );
      }
      try {
        if (typeof this.saveData === "function") this.saveData("jm_uid", uid);
      } catch (e) { /* cookie 已由宿主保存 */ }
      return "登录成功（uid " + uid + "）";
    },

    logout: async () => {
      const lines = this._allLines();
      for (let i = 0; i < lines.length; i++) {
        const host = this._s(lines[i].host).replace(/\/+$/, "");
        if (!host) continue;
        // 传 origin 与 origin/ 两种形态：宿主对两种键的匹配口径不一致，漏一个就会「退出后仍已登录」
        try { Network.deleteCookies(host); } catch (e) { /* 宿主不支持时忽略 */ }
        try { Network.deleteCookies(host + "/"); } catch (e) { /* 同上 */ }
      }
      try {
        if (typeof this.saveData === "function") this.saveData("jm_uid", "");
      } catch (e) { /* ignore */ }
    },

    registerWebsite: null
  };
}
