/**
 * 哔咔漫画 · Venera 漫画源 v1.1.0
 * 入口：https://bikawebapp.com/ （PicaWeb 网页版；manhuabika.com 仅作 link 识别，实测 502）
 *
 * 一、纯 JSON 源，不使用 HtmlDocument；`/comic/<id>` 这类路由只用于 link 回填。
 * 二、签名：8 个签名头 + HMAC-SHA256，原文 = (path+query 去前导 "/" + time + nonce + METHOD + 固定后缀)
 *     整体转小写。**必须包含 query**：截掉 query 会让服务端静默降级成 200 + 无 data。
 *     accept 必须是 application/vnd.picacomic.com.v1+json（用 application/json 会 400/1001）。
 *     签名正确 + 未登录 → 401 1005；签名错误 → 200 且无 data。
 * 三、登录：POST /auth/sign-in {email,password}，data.token 原样放进 authorization 头（无 Bearer）。
 *     token 存 cookie + 进程内存，跨实例复用。该站内容接口全部要求登录，
 *     未登录的两种表现（401、200 但无 data）分别给可读提示；已登录遇 401 抛 Login expired。
 * 四、线路：内置 6 条分流域名 + 官方直连，并发打 /status.json（单条 2.5s，首条可用后等 180ms 收口），
 *     最优线路落 cookie + 内存（成功有效 10 分钟 / 全失败 60 秒后重测）；首选线路连挂 2 次即作废缓存。
 * 五、接口：GET /comics?page&s=<dd|da|ld|vd>[&c=分类]、/comics/{id}、/comics/{id}/eps?page、
 *     /comics/{id}/order/{order}/pages?page、/comics/leaderboard?tt=<H24|D7|D30>&ct=VC、
 *     /categories、POST /comics/advanced-search?page&s、POST /auth/sign-in。
 *     浏览榜在部分线路对有效 token 也回 401，故走 soft401：逐线重试，全被拒则降级「最多观看」。
 * 六、响应：列表/搜索 data.comics = {docs,total,limit,page,pages}（对象）；榜单/随机是数组；
 *     详情 data.comic；章节 data.eps.docs；看图 data.pages.docs。
 * 七、图片：url = fileServer(+"/static") + "/" + path；旧 bidobido 图床改写为 s3.picacomic.com；
 *     官方图床按前端 no-referrer 只发 UA（跨站 Referer 会被 CDN 判 403），
 *     可在设置里打开「图床附带 Referer」用于自建图床。
 */

const PICA_WEB = "https://bikawebapp.com";
const PICA_BACKUP_WEB = "https://manhuabika.com";

/* 线路池：初始顺序即测速全失败时的兜底顺序；官方直连放最后（对匿名更严格） */
const PICA_LINES = [
  { id: "proxy2_direct", name: "分流2", host: "https://picaapi.part26.art" },
  { id: "proxy3_direct", name: "分流3", host: "https://picaapi.part26.click" },
  { id: "proxy4_direct", name: "分流4", host: "https://picaapi.part26.help" },
  { id: "proxy5_direct", name: "分流5", host: "https://picaapi.part26.sbs" },
  { id: "proxy6_direct", name: "分流6", host: "https://picaapi.part26.top" },
  { id: "proxy1_direct", name: "分流1", host: "https://picaapi.go2778.com" },
  { id: "official_direct", name: "官方直连", host: "https://picaapi.picacomic.com" }
];

const PICA_PROBE_PATH = "/status.json";
const PICA_PROBE_TIMEOUT = 2500;
const PICA_PROBE_GRACE = 180;
const PICA_PROBE_KEEP = 600000;
const PICA_PROBE_RETRY = 60000;

/** 接口请求上限：单线等待 / 整轮预算（无上限时黑洞线会一直挂到宿主默认超时） */
const PICA_API_TIMEOUT = 8000, PICA_API_BUDGET = 16000;

/** 最快线路落盘用的 cookie 键（值 = 线路 id） */
const PICA_LINE_COOKIE = "pica_line";
/** 最优线路的进程内副本（跨实例复用，避免每次都读 cookie） */
let PICA_LINE_MEM = "";

/** 用户直接粘入口页地址时自动改写成官方接口域名 */
const PICA_WEB_HOSTS = [
  "bikawebapp.com", "www.bikawebapp.com", "manhuabika.com", "www.manhuabika.com",
  "picacomic.com", "www.picacomic.com", "m.picacomic.com", "api.picacomic.com"
];
/** 分流域名：用户漏填 `picaapi.` 前缀时自动补齐 */
const PICA_PROXY_DOMAINS = ["part26.art", "part26.click", "part26.help", "part26.sbs", "part26.top", "go2778.com"];

/** 图床兜底域名（旧 bidobido 与空 fileServer 都走它） */
const PICA_IMG_FALLBACK = "https://s3.picacomic.com";

/** 签名常量：前端 live 协议内置材料经 base64 + 置乱 + XOR 42 还原后的明文 */
const PICA_SIG_KEY = "~d}$Q7$eIni=V)9\\RK/P.RM4;9[7|@/CA}b~OW!3?EV`:<>M7pddUBL5n|0/*Cn";
const PICA_SIG_SUFFIX = "C69BAF41DA5ABD1FFEDC6D2FEA56B";
const PICA_APP_CHANNEL = "1";
const PICA_APP_UUID = "webUUIDv2";
const PICA_APP_VERSION = "20251017";
const PICA_APP_PLATFORM = "android";
const PICA_ACCEPT = "application/vnd.picacomic.com.v1+json";
const PICA_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** token 落在入口域 cookie 上（Venera 按源持久化 cookie jar） */
const PICA_TOKEN_COOKIE = "pica_token";
/** token 进程内副本：宿主重建源实例后仍能读到，避免「登录成功但请求又变未登录」 */
let PICA_TOKEN_MEM = "";

/** 排序白名单（前端同样只接受这 4 个值） */
const PICA_SORTS = ["dd", "da", "ld", "vd"];
const PICA_SORT_TEXT = { dd: "最近更新", da: "最早上架", ld: "最多喜欢", vd: "最多观看" };

/** 排行榜时间段（前端只接受 H24 / D7 / D30，频道固定 VC） */
const PICA_RANK_TABS = [["H24", "24小时"], ["D7", "7天"], ["D30", "30天"]];

/** 常见题材分类名；未登录无法拉 /categories 校准，登录后 _assertCategory 会校验并纠错 */
const PICA_CATEGORY_GUESS = ["同人", "短篇", "單本", "長篇", "全彩", "美漫", "韓漫", "Cosplay", "圖片", "其他"];

class PicaSource extends ComicSource {
  name = "哔咔漫画";
  key = "pica";
  version = "1.2.0";
  minAppVersion = "1.16.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/pica.js";

  baseUrl = PICA_WEB;

  /** 站点无 HTML 内容，这里的头只用于 link 打开网页与兜底请求 */
  headers = {
    "User-Agent": PICA_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: PICA_WEB + "/"
  };

  settings = {
    apiBase: { title: "自定义接口地址（留空自动选择）", type: "input", validator: null, default: "" },
    apiLine: {
      title: "线路偏好", type: "select", default: "auto",
      options: [{ value: "auto", text: "自动测速（推荐）" }].concat(
        PICA_LINES.map((l) => ({ value: l.id, text: l.name + " · " + l.host.replace(/^https:\/\/picaapi\./, "") }))
      )
    },
    imgReferer: { title: "图床附带 Referer（自建图床防盗链用）", type: "switch", default: false }
  };

  /* 运行期状态 */
  _tokenCache = ""; _lineBest = -1; _lineMs = []; _lineFails = []; _probeUntil = 0; _probing = null;
  _lineRestored = false; _failStreak = 0; _linesCache = null; _linesKey = ""; _probedOnce = false;
  _seq = 1; _cats = null; _lastLine = ""; _lastStatus = 0;

  /* ---------------- 安全取值（桥接值可能是 null / Map / List，禁止直接调方法） ---------------- */

  _s(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") {
      try { return String(v); } catch (e) { return ""; }
    }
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
      if (typeof v.length === "number") {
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
  _str(obj, name) { return this._clean(this._field(obj, name)); }
  _setting(key, dft) {
    try {
      if (typeof this.loadSetting !== "function") return dft;
      const v = this.loadSetting(key);
      return v === undefined || v === null ? dft : v;
    } catch (e) { return dft; }
  }

  /* ---------------- 签名 / 线路 ---------------- */

  /** nonce：32 位小写 hex（服务端正则要求 16–128 位，无需强随机，只要每次不同） */
  _nonce() {
    const hex = "0123456789abcdef";
    let out = "";
    let seed = (new Date().getTime() % 2147483647) ^ (this._seq++ * 2654435761);
    seed = seed % 2147483647;
    if (seed < 0) seed = -seed;
    for (let i = 0; i < 32; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      out += hex.charAt(Math.floor((seed / 2147483648) * 16) % 16);
    }
    return out;
  }

  /** 签名头：原文 = (path+query 去前导 "/" + time + nonce + METHOD + suffix) 整体小写 */
  _signHeaders(method, pathWithQuery, token) {
    const m = this._s(method).toUpperCase() || "GET";
    const ts = String(Math.floor(new Date().getTime() / 1000));
    const nonce = this._nonce();
    let p = this._s(pathWithQuery);
    while (p.charAt(0) === "/") p = p.slice(1);
    const raw = (p + ts + nonce + m + PICA_SIG_SUFFIX).toLowerCase();

    let sig = "";
    try {
      sig = this._s(Convert.hmacString(Convert.encodeUtf8(PICA_SIG_KEY), Convert.encodeUtf8(raw), "sha256")).toLowerCase();
    } catch (e) {
      throw new Error("哔咔漫画：当前 Venera 缺少 Convert.hmacString，无法生成请求签名（需 1.16.0 及以上）");
    }
    if (!sig) throw new Error("哔咔漫画：签名生成失败");

    const headers = {
      "app-channel": PICA_APP_CHANNEL,
      "app-uuid": PICA_APP_UUID,
      "app-version": PICA_APP_VERSION,
      "app-platform": PICA_APP_PLATFORM,
      time: ts,
      nonce: nonce,
      "image-quality": "1",
      signature: sig,
      accept: PICA_ACCEPT,
      "content-type": "application/json; charset=UTF-8",
      "user-agent": PICA_UA
    };
    if (token) headers.authorization = token;
    return headers;
  }

  /** 该线路是否需要换掉（无状态 / 5xx / 网关错误） */
  _lineDead(status) { return !status || status >= 500; }

  /** 接口地址规范化：补协议、纠正主站域名、补 picaapi. 前缀、保留反代路径 */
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

    if (PICA_WEB_HOSTS.indexOf(host) >= 0) {
      // 粘的是网页版入口 → 换成官方接口域名
      host = "picaapi.picacomic.com";
      tail = "";
    } else {
      if (host.indexOf("www.") === 0) host = host.slice(4);
      if (host.indexOf("picaapi.") !== 0) {
        for (let i = 0; i < PICA_PROXY_DOMAINS.length; i++) {
          const d = PICA_PROXY_DOMAINS[i];
          if (host === d || host.slice(-(d.length + 1)) === "." + d) { host = "picaapi." + host; break; }
        }
      }
    }

    // 合法性：至少要有「.」或端口，或就是 localhost
    if (host.indexOf(".") < 0 && host.indexOf(":") < 0 && host !== "localhost") return "";
    if (!/^[a-z0-9._\-:\[\]]+$/.test(host)) return "";

    tail = this._s(tail).replace(/\/{2,}/g, "/");
    while (tail.length > 0 && tail.charAt(tail.length - 1) === "/") tail = tail.slice(0, -1);
    return scheme + "://" + host + tail;
  }

  _customBase() { return this._normBase(this._setting("apiBase", "")); }

  /** 用户选定的内置线路 id（auto → ""） */
  _prefLineId() {
    const v = this._s(this._setting("apiLine", "auto")).trim();
    if (!v || v === "auto") return "";
    for (let i = 0; i < PICA_LINES.length; i++) if (PICA_LINES[i].id === v) return v;
    return "";
  }

  /** 有效线路表：自定义地址排最前，再接内置候选，按 host 去重 */
  _allLines() {
    const base = this._customBase();
    const key = base + "|" + this._prefLineId();
    if (this._linesKey === key && this._linesCache) return this._linesCache;

    const list = [];
    if (base) list.push({ id: "custom", name: "自定义接口", host: base });
    for (let i = 0; i < PICA_LINES.length; i++) list.push(PICA_LINES[i]);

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
    // 线路表变了：测速结果与记忆线路全部作废（用户改设置即视为新意图）
    this._lineBest = -1; this._lineMs = []; this._lineFails = []; this._probeUntil = 0;
    return uniq;
  }

  /** 首选线路下标：自定义地址固定第一；否则取线路偏好；都没有 → -1（纯测速） */
  _preferIdx() {
    if (this._customBase()) return 0;
    const pref = this._prefLineId();
    if (!pref) return -1;
    const list = this._allLines();
    for (let i = 0; i < list.length; i++) if (list[i].id === pref) return i;
    return -1;
  }

  /** 给 Promise 套超时；环境无 setTimeout 时返回原 Promise（宁可慢也不报错） */
  _raceTimeout(promise, ms, label) {
    let canTimer = false;
    try { canTimer = typeof setTimeout === "function"; } catch (e) { canTimer = false; }
    if (!canTimer) return promise;

    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      try {
        timer = setTimeout(() => {
          if (done) return;
          done = true;
          reject(new Error((label || "测速") + " 超时"));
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

  /** 状态 + code + 耗时 → 权重（越小越好，-1 = 不可用） */
  _probeWeight(status, code, ms) {
    const cost = ms >= 0 ? ms : 0;
    if (!status || status >= 500) return -1;
    if (status === 200) return code === 200 ? cost : cost + 400;
    if (status === 401 || status === 403) return cost + 1200;
    if (status >= 400 && status < 500) return cost + 1500;
    return cost + 800;
  }

  /** 探针 GET /status.json（无需签名与登录） */
  async _probeOne(line, idx) {
    const start = new Date().getTime();
    try {
      const res = await this._raceTimeout(
        Network.get(line.host + PICA_PROBE_PATH, {
          "user-agent": PICA_UA,
          accept: "application/json, text/plain, */*",
          "accept-language": "zh-CN,zh;q=0.9",
          referer: PICA_WEB + "/"
        }),
        PICA_PROBE_TIMEOUT,
        line.name
      );
      const ms = Math.max(0, new Date().getTime() - start);
      const status = res && typeof res.status === "number" ? res.status : 0;
      let code = 0;
      const text = this._s(res && res.body).trim();
      if (text) {
        try { code = this._num(this._field(this._obj(JSON.parse(text)), "code"), 0); } catch (e) { code = 0; }
      }
      return { idx: idx, weight: this._probeWeight(status, code, ms) };
    } catch (e) {
      return { idx: idx, weight: -1 };
    }
  }

  /** 并发测速：首条可用结果后再等 GRACE 收口，不等最慢那条 */
  async _doProbe() {
    const lines = this._allLines();
    const total = lines.length;
    const weights = [];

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
      // 测速期间线路表被改动 → 索引错位，丢弃这批结果
      if (this._linesCache !== lines) { if (open) open(); return; }

      this._lineMs = weights;
      this._probeUntil = new Date().getTime() + (best >= 0 ? PICA_PROBE_KEEP : PICA_PROBE_RETRY);
      if (best >= 0) {
        this._lineBest = best;
        this._lineFails[best] = 0;
        this._saveLine(lines[best].id);
      }
      // best < 0（全超时 / 全 5xx）：保留记忆线路，请求按原顺序回退
      if (open) open();
    };

    const take = (r) => {
      settled++;
      if (r) {
        weights[r.idx] = r.weight >= 0 ? r.weight : -1;
        if (r.weight >= 0) {
          if (best < 0 || r.weight < bestW) { best = r.idx; bestW = r.weight; }
          if (!graceTimer && !done) {
            try { graceTimer = setTimeout(publish, PICA_PROBE_GRACE); } catch (e) { graceTimer = null; }
          }
        }
      }
      if (settled >= total) publish();
    };

    // _probeOne 内部已 catch，这里再挂失败兜底，保证 settled 一定推进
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

  /**
   * 确保有首选线路：用户指定 → 尊重；缓存未过期 → 零开销；
   * 已有记忆线路 → 后台预热、本次用旧线路；冷启动才等这次测速。
   */
  async _ensureLine(force) {
    if (!this._lineRestored) {
      this._lineRestored = true;
      this._restoreLine();
    }
    const prefIdx = this._preferIdx();
    if (prefIdx >= 0) {
      if (force) { try { await this._startProbe(); } catch (e) { /* ignore */ } }
      else if (this._probeUntil === 0) this._startProbe(); // 静默预热
      return prefIdx;
    }
    if (!force && new Date().getTime() < this._probeUntil) return this._lineBest;
    if (this._probing) {
      if (force || this._lineBest < 0) { try { await this._probing; } catch (e) { /* ignore */ } }
      return this._lineBest;
    }
    if (!force && this._lineBest >= 0) {
      this._startProbe();
      return this._lineBest;
    }
    // 已经测过一轮仍无可用线：后台重测，本次按索引顺序逐条试，不再让每个请求都干等一轮测速
    if (!force && this._probedOnce) {
      this._startProbe();
      return this._lineBest;
    }
    await this._startProbe();
    return this._lineBest;
  }

  async refreshLines() { return await this._ensureLine(true); }

  /** 尝试顺序：用户选择 → 测速最优 → 其余按权重升序 → 未测出的按原顺序 */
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

  /** 首选线路连挂 2 次即作废测速缓存，下次请求重新测速 */
  _noteLineFail(idx) {
    if (idx < 0) return;
    const n = this._num(this._lineFails[idx], 0) + 1;
    this._lineFails[idx] = n;
    if (idx === this._lineBest && n >= 2) {
      this._lineFails[idx] = 0;
      this._probeUntil = 0;
    }
  }

  _saveLine(id) {
    const v = this._s(id).trim();
    if (!v) return;
    PICA_LINE_MEM = v;
    try {
      Network.setCookies(PICA_WEB + "/", [{ name: PICA_LINE_COOKIE, value: v, domain: "bikawebapp.com" }]);
    } catch (e) { /* 落盘失败不影响会话（内存里仍有） */ }
  }

  _restoreLine() {
    let id = "";
    const urls = [PICA_WEB + "/", PICA_WEB];
    for (let u = 0; u < urls.length && !id; u++) {
      try {
        const list = this._arr(Network.getCookies(urls[u]));
        for (let i = 0; i < list.length; i++) {
          if (this._s(this._field(list[i], "name")) === PICA_LINE_COOKIE) {
            id = this._s(this._field(list[i], "value")).trim();
            if (id) break;
          }
        }
      } catch (e) { /* 读 cookie 失败按无缓存处理 */ }
    }
    if (!id) id = this._s(PICA_LINE_MEM).trim();
    if (!id) return;
    const lines = this._allLines();
    for (let i = 0; i < lines.length; i++) if (lines[i].id === id) { this._lineBest = i; return; }
  }

  /* ---------------- 统一请求 ---------------- */

  /**
   * 统一请求：自带签名、线路回退、错误码归一。
   * soft401（如浏览榜）：401 只当「这条线路不可用」，换线继续；全被拒抛带 picaSoft401 标记的错误，
   * 由调用方降级，而不是误判 token 过期。
   * auth（登录）：401 说明凭据被拒，同样先换线，最后统一报「登录失败」而不是「请先登录」。
   * 每条线路都有等待上限，且剩余预算递减 —— 否则一条黑洞线就能把整页拖到宿主超时。
   */
  async _api(method, pathWithQuery, body, opts) {
    const m = this._s(method).toUpperCase() || "GET";
    const p = this._s(pathWithQuery);
    if (!p) throw new Error("哔咔漫画：接口路径为空");
    const soft401 = !!(opts && opts.soft401);
    const isAuth = !!(opts && opts.auth);
    const token = this._token();

    await this._ensureLine(false);
    const order = this._lineOrder();
    const total = order.length;
    const startedAt = new Date().getTime();

    let lastMsg = "";
    let denied = 0;
    let deniedMsg = "";
    /** 已登录却只拿到 200 + 无 data 的线路（签名/鉴权被降级），不记为可用线路 */
    const emptyLines = [];

    for (let n = 0; n < total; n++) {
      if (n > 0 && new Date().getTime() - startedAt > PICA_API_BUDGET) break;
      const idx = order[n];
      const line = this._allLines()[idx];
      const url = line.host + p;

      const left = PICA_API_BUDGET - (new Date().getTime() - startedAt);
      const wait = left <= 0 ? PICA_API_TIMEOUT : Math.min(PICA_API_TIMEOUT, Math.max(3000, left));

      let res = null;
      try {
        const hdrs = this._signHeaders(m, p, token);
        res = body === undefined || body === null
          ? await this._raceTimeout(Network.get(url, hdrs), wait, line.name)
          : await this._raceTimeout(Network.post(url, hdrs, JSON.stringify(body)), wait, line.name);
      } catch (e) {
        const msg = this._s(e && e.message);
        // 签名/配置类错误不该继续换线路，直接抛出
        if (msg.indexOf("Convert") >= 0 || msg.indexOf("签名") >= 0) throw e;
        // _raceTimeout 的文案已带线路名，去掉避免「官方直连 官方直连 超时」
        const brief = msg.indexOf(line.name) === 0 ? msg.slice(line.name.length).trim() : msg;
        lastMsg = line.name + " " + (brief || "网络异常");
        this._noteLineFail(idx);
        continue;
      }

      const status = res && typeof res.status === "number" ? res.status : 0;
      if (this._lineDead(status)) {
        lastMsg = line.name + " HTTP " + status;
        this._noteLineFail(idx);
        continue;
      }

      const text = this._s(res && res.body).trim();
      let json = null;
      if (text) {
        try { json = JSON.parse(text); } catch (e) { json = null; }
      }
      if (!json || typeof json !== "object") {
        lastMsg = line.name + " 响应不是 JSON（HTTP " + status + "）";
        this._noteLineFail(idx);
        continue;
      }

      const code = this._num(this._field(json, "code"), 0);
      // 只拦 401：403 在该站也表示「内容权限不足（付费/不可见）」，应交给 _data 原样报业务错误
      if (code === 401) {
        const cmsg = this._clean(this._field(json, "message"));
        if (!soft401) { // 先换线：不同线路对匿名/权限的松紧不同，一条 401 不等于全网需要登录
          denied++;
          if (!deniedMsg) deniedMsg = cmsg;
        }
        lastMsg = line.name + " HTTP " + status + " / code=" + code + (cmsg ? "（" + cmsg + "）" : "");
        continue;
      }

      // 已登录却只拿到 {"code":200,"message":"success"}：该线路把签名/鉴权降级了
      const d = this._field(json, "data");
      if (token && (d === undefined || d === null)) {
        emptyLines.push(line.name);
        lastMsg = line.name + " 返回空 data（HTTP " + status + "）";
        continue;
      }

      this._lastLine = line.name;
      this._lastStatus = status;
      this._failStreak = 0;
      this._lineFails[idx] = 0;
      // 实测能跑通的线路就是当前最优：晋升并落盘，避免每次都先撞一次墙
      if (idx !== this._lineBest) { this._lineBest = idx; this._saveLine(line.id); }
      return { status: status, json: json };
    }

    // 整轮全挂：连续两次即作废测速缓存
    this._failStreak = this._num(this._failStreak, 0) + 1;
    if (this._failStreak >= 2) {
      this._failStreak = 0;
      this._probeUntil = 0;
    }

    if (denied) {
      if (isAuth) {
        throw new Error(
          "哔咔漫画：登录失败（" + (deniedMsg || "HTTP 401 未授权") + "）。账号或密码不正确，或该线路要求网页端验证；" +
          "已尝试 " + total + " 条线路。"
        );
      }
      if (token) throw new Error("Login expired");
      throw new Error(
        "哔咔漫画：浏览、搜索与详情都需要登录。请在源详情页的「账号」里登录后重试（" + (lastMsg || "HTTP 401") + "）"
      );
    }

    if (soft401) {
      const e = new Error("哔咔漫画：该接口在当前线路上未授权（" + p + "，最后错误：" + (lastMsg || "未知") + "）");
      e.picaSoft401 = true;
      throw e;
    }

    if (emptyLines.length) {
      throw new Error(
        "哔咔漫画：已登录但接口仍返回空数据（" + p + "）。" + emptyLines.join("、") +
        " 均只返回 code=200 而无 data，通常是该线路把签名/鉴权降级、账号权限不足或内容不可见；" +
        "已自动换线路重试仍如此，请重新登录或稍后再试。"
      );
    }

    const base = this._customBase();
    throw new Error(
      "哔咔漫画：所有线路均不可用（" + p + "，最后错误：" + (lastMsg || "未知") + "）。" +
      (base ? "当前在用自定义接口 " + base + "，请检查该地址是否可访问、是否需要代理或额外路径前缀；" : "下次请求会自动重新测速选线；") +
      "并确认当前网络能访问 picaapi 分流域名。"
    );
  }

  async _apiGet(pathWithQuery, opts) { return (await this._api("GET", pathWithQuery, null, opts)).json; }
  async _apiPost(pathWithQuery, body, opts) { return (await this._api("POST", pathWithQuery, body, opts)).json; }

  /** 取 data 段并校验 code；未登录时服务端会 200 + 无 data，统一成可读错误 */
  _data(json, label) {
    const j = this._obj(json);
    if (!j) throw new Error("哔咔漫画：接口返回无法解析（" + label + "）");

    const code = this._num(this._field(j, "code"), 0);
    if (code !== 200) {
      throw new Error("哔咔漫画：接口返回异常（" + label + " → " + (this._clean(this._field(j, "message")) || "code=" + (code || "空")) + "）");
    }

    const d = this._field(j, "data");
    if (d === undefined || d === null) {
      const token = this._token();
      const line = this._lastLine || "未知";
      if (!token) {
        throw new Error(
          "哔咔漫画：接口没有返回数据（" + label + "，线路：" + line +
          "）。当前未登录：该站未登录时会把 data 清空，请先在源详情页的「账号」里登录后重试。"
        );
      }
      throw new Error(
        "哔咔漫画：接口没有返回数据（" + label + "）。已携带 token（长度 " + token.length + "），线路 " + line +
        " 返回 HTTP " + (this._lastStatus || 0) + " + code=200 但无 data，说明该线路降级了签名/鉴权、" +
        "或账号权限不足/内容不可见；请换线路或重新登录。"
      );
    }
    return d;
  }

  /* ---------------- 账号（token 存 cookie + 内存） ---------------- */

  /** 取 token：实例缓存 → 进程内存 → cookie（多种 URL 形态，兼容落盘差异） */
  _token() {
    if (this._tokenCache) return this._tokenCache;
    if (PICA_TOKEN_MEM) {
      this._tokenCache = PICA_TOKEN_MEM;
      return PICA_TOKEN_MEM;
    }
    const urls = [PICA_WEB + "/", PICA_WEB, PICA_WEB + "/login/"];
    for (let u = 0; u < urls.length; u++) {
      try {
        const list = this._arr(Network.getCookies(urls[u]));
        for (let i = 0; i < list.length; i++) {
          if (this._s(this._field(list[i], "name")) !== PICA_TOKEN_COOKIE) continue;
          const v = this._s(this._field(list[i], "value"));
          if (v) { this._tokenCache = v; PICA_TOKEN_MEM = v; return v; }
        }
      } catch (e) { /* 读 cookie 失败按未登录处理 */ }
    }
    return "";
  }

  _saveToken(token) {
    const t = this._s(token);
    if (!t) return;
    this._tokenCache = t;
    PICA_TOKEN_MEM = t;
    try {
      Network.setCookies(PICA_WEB + "/", [{ name: PICA_TOKEN_COOKIE, value: t, domain: "bikawebapp.com" }]);
    } catch (e) { /* cookie 落盘失败不影响会话 */ }
  }

  _clearToken() {
    this._tokenCache = "";
    PICA_TOKEN_MEM = "";
    try { Network.deleteCookies(PICA_WEB + "/"); } catch (e) { /* ignore */ }
  }

  account = {
    /** POST /auth/sign-in {email,password}；成功后 data.token 作为 authorization 头 */
    login: async (account, password) => {
      const acc = this._s(account).trim();
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("哔咔漫画：请输入账号与密码");

      const j = this._obj(await this._apiPost("/auth/sign-in", { email: acc, password: pwd }, { auth: true }));
      const code = this._num(this._field(j, "code"), 0);
      let token = this._s(this._field(this._obj(this._field(j, "data")), "token"));
      if (!token) token = this._s(this._field(j, "token"));

      if (code !== 200 || !token) {
        throw new Error("哔咔漫画：登录失败（" + (this._clean(this._field(j, "message")) || "code=" + (code || "空")) + "）");
      }
      this._saveToken(token);
      this._cats = null; // 登录后重新拉分类
      return token;
    },

    logout: () => {
      this._clearToken();
      this._cats = null;
    },

    // 注册是站内弹窗（无独立路由），不提供外链
    registerWebsite: null
  };

  /* ---------------- 图片地址 ---------------- */

  /** url = fileServer(+"/static") + "/" + path；path 已是绝对地址则直接规整返回 */
  _imgUrl(fileServer, path) {
    let server = this._s(fileServer).trim();
    let rel = this._s(path).trim();
    if (!rel) return "";

    // 1) path 本身是绝对地址 / 协议相对地址
    if (rel.indexOf("//") === 0) rel = "https:" + rel;
    if (/^https?:\/\//i.test(rel)) return this._cleanUrl(this._rewriteImgHost(rel));

    // 2) fileServer 归位
    if (!server) server = PICA_IMG_FALLBACK;
    if (server.indexOf("//") === 0) server = "https:" + server;
    else if (!/^https?:\/\//i.test(server)) server = "https://" + server;
    server = this._rewriteImgHost(server).replace(/\/+$/, "");
    if (!/\/static$/i.test(server)) server += "/static";

    // 3) 相对路径归一：折叠斜杠、去前导斜杠、去重复的 static/
    rel = rel.replace(/\/{2,}/g, "/").replace(/^\/+/, "");
    if (/^static\//i.test(rel)) rel = rel.slice(7);
    rel = rel.replace(/^\/+/, "");

    return this._cleanUrl(server + (rel ? "/" + rel : ""));
  }

  /** 图床域名归一：旧 bidobido 图床 → s3.picacomic.com */
  _rewriteImgHost(u) {
    const s = this._s(u).trim();
    if (!s) return "";
    return s.toLowerCase().indexOf("bidobido") >= 0 ? PICA_IMG_FALLBACK : s;
  }

  /** 协议小写、http 升 https、路径段多余斜杠折叠 */
  _cleanUrl(u) {
    let s = this._s(u).trim();
    if (!s) return "";
    if (s.indexOf("//") === 0) s = "https:" + s;
    const m = s.match(/^(https?):\/\//i);
    if (!m) return s;
    s = "https://" + s.slice(m[0].length);
    const cut = s.indexOf("/", 8);
    if (cut < 0) return s;
    return s.slice(0, cut) + s.slice(cut).replace(/\/{2,}/g, "/");
  }

  /** 图片 / 封面请求头共用：官方图床只带 UA（对齐前端 no-referrer），自建图床可开 Referer */
  _imgHeaders(url) {
    const u = this._s(url).toLowerCase();
    const official = u.indexOf("picacomic.com") >= 0 || u.indexOf("bidobido") >= 0;
    const headers = {
      "user-agent": PICA_UA,
      accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
    };
    if (!official || this._setting("imgReferer", false) === true) headers.referer = PICA_WEB + "/";
    return headers;
  }

  /** 从 {fileServer,path} 或字符串取图 */
  _imgOf(v) {
    const o = this._obj(v);
    if (o) return this._imgUrl(this._s(this._field(o, "fileServer")), this._s(this._field(o, "path")));
    const s = this._s(v).trim();
    return s ? this._imgUrl("", s) : "";
  }

  /* ---------------- ID / 序号 ---------------- */

  /** 漫画 ID：接受裸 ID 或 https://bikawebapp.com/comic/<id> */
  _comicId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const m = s.match(/\/comic\/([0-9a-zA-Z_-]{2,80})/);
    if (m && m[1]) return m[1];
    return /^[0-9a-zA-Z_-]{2,80}$/.test(s) ? s : "";
  }

  /** 章节序号：c_12 / 12 / …/order/12/pages → 12；识别失败返回 -1 */
  _epOrder(v) {
    const s = this._s(v).trim();
    if (!s) return -1;
    let m = s.match(/^c_(\d+)/);
    if (!m) m = s.match(/^(\d+)$/);
    if (!m) m = s.match(/\/order\/(\d+)/);
    if (!m) m = s.match(/(\d+)/);
    return m && m[1] !== undefined ? Number(m[1]) : -1;
  }

  /** 章节 key → 排序用序号 */
  _keyOrder(key) {
    const n = this._epOrder(key);
    return n < 0 ? 0 : n;
  }

  /* ---------------- 解析：Comic / 分页 ---------------- */

  _comicFrom(raw) {
    const o = this._obj(raw);
    if (!o) return null;
    let id = this._s(this._field(o, "_id")).trim();
    if (!id) id = this._s(this._field(o, "id")).trim();
    const title = this._str(o, "title");
    if (!id || !title) return null;

    const thumb = this._obj(this._field(o, "thumb"));
    const cover = thumb
      ? this._imgUrl(this._s(this._field(thumb, "fileServer")), this._s(this._field(thumb, "path")))
      : this._imgOf(this._field(o, "thumb"));

    const cats = [];
    const rawCats = this._arr(this._field(o, "categories"));
    for (let i = 0; i < rawCats.length; i++) {
      const c = this._clean(rawCats[i]);
      if (c && cats.indexOf(c) < 0) cats.push(c);
    }

    const author = this._str(o, "author");
    const epsCount = this._num(this._field(o, "epsCount"), 0);
    const finished = this._field(o, "finished");

    const sub = [];
    if (author) sub.push(author);
    if (epsCount > 0) sub.push(epsCount + " 话");
    if (finished === true) sub.push("完结");
    else if (finished === false) sub.push("连载");

    return new Comic({
      id: id,
      title: title,
      subTitle: sub.join(" · "),
      cover: cover,
      tags: cats,
      description: this._str(o, "description")
    });
  }

  _collectComics(docs) {
    const out = [];
    const seen = {};
    for (let i = 0; i < docs.length; i++) {
      const c = this._comicFrom(docs[i]);
      if (!c || seen[c.id]) continue;
      seen[c.id] = true;
      out.push(c);
    }
    return out;
  }

  /** data.comics{,.docs} / data.eps / data.pages 的分页信息 */
  _pageInfo(box) {
    const o = this._obj(box) || {};
    return {
      page: this._num(this._field(o, "page"), 1),
      pages: this._num(this._field(o, "pages"), 1),
      total: this._num(this._field(o, "total"), 0),
      limit: this._num(this._field(o, "limit"), 0)
    };
  }

  /** data.comics 可能是 {docs,…}（列表/搜索）或数组（榜单/随机），统一取 docs 与分页 */
  _comicDocs(data) {
    const raw = this._field(data, "comics");
    const box = this._obj(raw);
    if (box) return { docs: this._arr(this._field(box, "docs")), info: this._pageInfo(box) };
    const arr = this._arr(raw);
    if (arr.length) return { docs: arr, info: this._pageInfo(data) };
    return { docs: [], info: this._pageInfo(box || data) };
  }

  /** 通用列表加载：base 已带排序/分类参数，但不含 page */
  async _loadList(base, page) {
    const p = Math.max(1, this._num(page, 1));
    const json = await this._apiGet(base + (base.indexOf("?") >= 0 ? "&" : "?") + "page=" + p);
    const picked = this._comicDocs(this._data(json, base));
    return {
      comics: this._collectComics(picked.docs),
      maxPage: picked.info.pages > 0 ? picked.info.pages : p
    };
  }

  /* ---------------- 发现页（严格 3 栏） ---------------- */

  explore = [
    {
      // 最近更新：GET /comics?page=N&s=dd
      title: "哔咔漫画·最近更新",
      type: "multiPageComicList",
      load: async (page) => await this._loadList("/comics?s=dd", page)
    },
    {
      /**
       * 浏览榜：/comics/leaderboard?tt=<H24|D7|D30>&ct=VC（前端不传 page）。
       * 该接口在部分分流域名对有效 token 也回 401，故走 soft401：
       * 逐线重试 → 全被拒则降级「最多观看」，不把栏目整块打挂、也不误报 Login expired。
       */
      title: "哔咔漫画·浏览榜",
      type: "multiPartPage",
      load: async () => {
        // 三个时段并发拉：串行会把延迟叠成 3 倍，且每段都要各自走一遍线路回退
        const jobs = [];
        for (let i = 0; i < PICA_RANK_TABS.length; i++) {
          const tab = PICA_RANK_TABS[i];
          jobs.push(
            this._apiGet("/comics/leaderboard?tt=" + tab[0] + "&ct=VC", { soft401: true })
              .then((json) => this._collectComics(this._comicDocs(this._data(json, "/comics/leaderboard")).docs))
              .then(
                (comics) => ({ tab: tab, comics: comics }),
                (e) => ({ tab: tab, err: e })
              )
          );
        }
        const results = await Promise.all(jobs);

        const parts = [];
        let denied = 0;
        for (let i = 0; i < results.length; i++) {
          const r = results[i];
          if (r.err) {
            if (r.err.picaSoft401) { denied++; continue; }
            throw r.err;
          }
          if (r.comics.length) parts.push({ title: r.tab[1] + "榜", comics: r.comics, viewMore: null });
        }
        if (parts.length) return parts;

        // 三个时间段全被拒：用「最多观看」降级，保证栏目仍可浏览
        let fb = null;
        try {
          fb = await this._loadList("/comics?s=vd", 1);
        } catch (e) {
          return []; // 连降级接口都不可用，宁可空栏目也不要弹错
        }
        if (fb && fb.comics.length) {
          return [{ title: denied ? "最多观看（榜单接口受限）" : "最多观看", comics: fb.comics, viewMore: null }];
        }
        return [];
      }
    },
    {
      // 最多喜欢：GET /comics?page=N&s=ld
      title: "哔咔漫画·最多喜欢",
      type: "multiPageComicList",
      load: async (page) => await this._loadList("/comics?s=ld", page)
    }
  ];

  /* ---------------- 分类页（排序由 parts 提供，题材走 c=） ---------------- */

  category = {
    title: "哔咔漫画",
    enableRankingPage: true,
    parts: [
      {
        name: "排序", type: "fixed", itemType: "category",
        categories: [PICA_SORT_TEXT.dd, PICA_SORT_TEXT.ld, PICA_SORT_TEXT.vd, PICA_SORT_TEXT.da],
        categoryParams: ["dd", "ld", "vd", "da"]
      }
    ]
  };

  categoryComics = {
    optionList: [
      { label: "题材", options: ["-全部"].concat(PICA_CATEGORY_GUESS.map((x) => x + "-" + x)) }
    ],

    // param 是排序值 dd/ld/vd/da，options[0] 是题材
    load: async (category, param, options, page) => {
      const p = Math.max(1, this._num(page, 1));
      const cat = this._clean(this._optValue(this._arr(options)[0]));
      const sort = this._pickSort(param) || "dd";
      if (cat) await this._assertCategory(cat);

      let base = "/comics?s=" + sort;
      if (cat) base += "&c=" + encodeURIComponent(cat);
      return await this._loadList(base, p);
    },

    ranking: {
      options: ["H24-24小时", "D7-7天", "D30-30天"],
      // 浏览榜：/comics/leaderboard?tt=…&ct=VC，maxPage 固定 1
      load: async (option, page) => {
        const opt = this._optValue(option);
        let tt = "H24";
        for (let i = 0; i < PICA_RANK_TABS.length; i++) {
          if (PICA_RANK_TABS[i][0] === opt) { tt = opt; break; }
        }
        const p = Math.max(1, this._num(page, 1));
        const data = this._data(await this._apiGet("/comics/leaderboard?tt=" + tt + "&ct=VC&page=" + p), "/comics/leaderboard");
        return { comics: this._collectComics(this._comicDocs(data).docs), maxPage: 1 };
      }
    }
  };

  /** "ld-最多喜欢" → "ld"；"-全部" → ""；无 "-" 时原样返回 */
  _optValue(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const i = s.indexOf("-");
    if (i === 0) return "";
    return i > 0 ? s.slice(0, i).trim() : s;
  }

  /** 只接受白名单里的排序值 */
  _pickSort(v) {
    const s = this._s(v).trim();
    for (let i = 0; i < PICA_SORTS.length; i++) if (PICA_SORTS[i] === s) return s;
    return "";
  }

  /** 拉一次站点分类（登录后可用），失败则返回空表 */
  async _knownCategories() {
    if (this._cats !== null) return this._cats;
    try {
      const data = this._data(await this._apiGet("/categories"), "/categories");
      const arr = this._arr(this._field(data, "categories"));
      const out = [];
      for (let i = 0; i < arr.length; i++) {
        const o = this._obj(arr[i]);
        if (!o) continue;
        const title = this._str(o, "title");
        if (title) out.push({ id: this._s(this._field(o, "_id")).trim(), title: title });
      }
      this._cats = out;
    } catch (e) {
      this._cats = [];
    }
    return this._cats;
  }

  /** 分类名纠错：站点没有该分类时把真实分类名报出来，避免用户对着空列表猜 */
  async _assertCategory(name) {
    const cats = await this._knownCategories();
    if (!cats.length) return; // 拿不到分类表就不拦截
    const names = [];
    for (let i = 0; i < cats.length; i++) {
      if (cats[i].title === name || (cats[i].id && cats[i].id === name)) return;
      names.push(cats[i].title);
    }
    throw new Error("哔咔漫画：站点没有「" + name + "」这个分类。当前可用分类：" + names.join("、"));
  }

  /* ---------------- 搜索：POST /comics/advanced-search?page&s=<sort> ---------------- */

  search = {
    optionList: [
      { label: "排序", options: ["dd-最近更新", "ld-最多喜欢", "vd-最多观看"] }
    ],

    load: async (keyword, options, page) => {
      const kw = this._clean(keyword);
      if (!kw) return { comics: [], maxPage: 1 };
      const sort = this._pickSort(this._optValue(this._arr(options)[0])) || "dd";
      const p = Math.max(1, this._num(page, 1));

      const json = await this._apiPost("/comics/advanced-search?page=" + p + "&s=" + sort, { keyword: kw, sort: sort });
      const picked = this._comicDocs(this._data(json, "/comics/advanced-search"));
      return { comics: this._collectComics(picked.docs), maxPage: picked.info.pages > 0 ? picked.info.pages : p };
    }
  };

  /* ---------------- 详情 / 章节 ---------------- */

  comic = {
    idMatch: "bikawebapp\\.com/comic/([0-9A-Za-z_-]+)",

    link: {
      domains: ["bikawebapp.com", PICA_BACKUP_WEB.replace(/^https:\/\//, "")],
      linkToId: (url) => this._comicId(url) || null
    },

    loadInfo: async (id) => {
      const cid = this._comicId(id);
      if (!cid) throw new Error("哔咔漫画：缺少作品 ID（" + this._s(id) + "）");

      const data = this._data(await this._apiGet("/comics/" + encodeURIComponent(cid)), "/comics/{id}");
      const raw = this._obj(this._field(data, "comic")) || this._obj(data);
      if (!raw) throw new Error("哔咔漫画：详情接口未返回 comic");

      const title = this._str(raw, "title");
      if (!title) throw new Error("哔咔漫画：详情缺少标题");

      const thumb = this._obj(this._field(raw, "thumb"));
      const cover = thumb
        ? this._imgUrl(this._s(this._field(thumb, "fileServer")), this._s(this._field(thumb, "path")))
        : this._imgOf(this._field(raw, "thumb"));

      const cats = [];
      const rawCats = this._arr(this._field(raw, "categories"));
      for (let i = 0; i < rawCats.length; i++) {
        const c = this._clean(rawCats[i]);
        if (c && cats.indexOf(c) < 0) cats.push(c);
      }

      const finished = this._field(raw, "finished");
      const tags = {};
      if (cats.length) tags["分类"] = cats;
      if (finished === true) tags["状态"] = ["完结"];
      else if (finished === false) tags["状态"] = ["连载"];

      const epsCount = this._num(this._field(raw, "epsCount"), 0);
      const pagesCount = this._num(this._field(raw, "pagesCount"), 0);
      const likesCount = this._num(this._field(raw, "likesCount"), this._num(this._field(raw, "totalLikes"), 0));

      // updated_at 形如 2024-05-01T12:34:56.000Z
      let updateTime = "";
      const um = this._s(this._field(raw, "updated_at")).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (um) updateTime = um[1] + "-" + um[2] + "-" + um[3];

      const author = this._str(raw, "author");
      const sub = [];
      if (author) sub.push(author);
      if (epsCount > 0) sub.push(epsCount + " 话");
      if (finished === true) sub.push("完结");
      else if (finished === false) sub.push("连载");

      return new ComicDetails({
        title: title,
        subTitle: sub.join(" · "),
        cover: cover,
        description: this._str(raw, "description"),
        tags: tags,
        chapters: await this._loadChapters(cid),
        isFavorite: null,
        subId: null,
        updateTime: updateTime,
        url: PICA_WEB + "/comic/" + cid,
        likesCount: likesCount,
        maxPage: pagesCount > 0 ? pagesCount : undefined
      });
    },

    /** 看图：/comics/{id}/order/{order}/pages?page=N，翻页直到 pages 用尽或空 docs */
    loadEp: async (comicId, epId) => {
      const rawComic = this._s(comicId).trim();
      const rawEp = this._s(epId).trim();
      const cid = this._comicId(rawComic);
      const order = this._epOrder(rawEp);

      // 无分章作品：宿主会传空 epId，按规范返回空图集
      if (order < 0 && !rawEp) return { images: [] };
      if (order < 0) {
        throw new Error("哔咔漫画：未识别到章节序号（epId=" + (rawEp || "空") + "，应为 c_<order> 或纯数字）");
      }
      if (!cid) {
        throw new Error("哔咔漫画：缺少作品 ID（comicId=" + (rawComic || "空") + "），无法请求章节图片");
      }

      const path = "/comics/" + encodeURIComponent(cid) + "/order/" + order + "/pages";
      const images = [];
      const seen = {};
      let page = 1;
      let guard = 0;

      while (guard < 40) {
        guard++;
        const data = this._data(await this._apiGet(path + "?page=" + page), path);
        const box = this._obj(this._field(data, "pages")) || this._obj(data) || {};
        const docs = this._arr(this._field(box, "docs"));
        if (!docs.length) break;

        for (let i = 0; i < docs.length; i++) {
          const d = this._obj(docs[i]);
          if (!d) continue;
          const media = this._obj(this._field(d, "media"));
          const url = media
            ? this._imgUrl(this._s(this._field(media, "fileServer")), this._s(this._field(media, "path")))
            : this._imgOf(this._field(d, "media"));
          if (!url || seen[url]) continue;
          seen[url] = true;
          images.push(url);
        }

        const info = this._pageInfo(box);
        if (info.pages > 0 && page >= info.pages) break;
        page++;
      }

      if (!images.length) throw new Error("哔咔漫画：该话暂无可读图片（可能是付费 / 权限章节，或该章尚未开放）");
      return { images: images };
    },

    /** 看图 / 封面共用一套头，两者必然一致 */
    onImageLoad: (url) => ({
      url: this._s(url) ? this._cleanUrl(this._rewriteImgHost(this._s(url))) : this._s(url),
      headers: this._imgHeaders(url)
    }),

    onThumbnailLoad: (url) => ({
      url: this._s(url) ? this._cleanUrl(this._rewriteImgHost(this._s(url))) : this._s(url),
      headers: this._imgHeaders(url)
    })
  };

  /** 章节表：{ "章节": { "c_<order>": "标题" } }；无章节返回 null（宿主据此传空 epId） */
  async _loadChapters(cid) {
    const map = {};
    const used = {};
    let page = 1;
    let guard = 0;

    while (guard < 60) {
      guard++;
      const data = this._data(await this._apiGet("/comics/" + encodeURIComponent(cid) + "/eps?page=" + page), "/comics/{id}/eps");
      const box = this._obj(this._field(data, "eps")) || this._obj(data) || {};
      const docs = this._arr(this._field(box, "docs"));
      if (!docs.length) break;

      for (let i = 0; i < docs.length; i++) {
        const d = this._obj(docs[i]);
        if (!d) continue;
        const order = this._num(this._field(d, "order"), 0);
        const name = this._str(d, "title") || "第" + (order > 0 ? order : i + 1) + "话";

        // 重复 order 时追加 _2/_3…，避免后一间覆盖前一间
        const base = "c_" + (order > 0 ? order : i + 1);
        let key = base;
        let n = 2;
        while (used[key]) { key = base + "_" + n; n++; }
        used[key] = true;
        map[key] = name;
      }

      const info = this._pageInfo(box);
      if (info.pages > 0 && page >= info.pages) break;
      page++;
    }

    const keys = Object.keys(map);
    if (!keys.length) return null;

    // key 加 c_ 前缀锁序，再按 order 升序保证「旧 → 新」
    keys.sort((a, b) => this._keyOrder(a) - this._keyOrder(b));
    const sorted = {};
    for (let i = 0; i < keys.length; i++) sorted[keys[i]] = map[keys[i]];
    return { "章节": sorted };
  }
}
