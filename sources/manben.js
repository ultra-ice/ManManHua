/**
 * 漫本 · Venera 漫画源 v1.1.0
 * 站点：https://www.manben.com/ （ASP.NET/IIS 服务端渲染，无 CF、无 JS 挑战，裸请求即 200）
 *
 * 要点：
 *  1. 详情是 slug 路由 /mh-<slug>/；章节是数字路由 /m<章节ID>/。
 *     两者与 /mh-updated/、/mh-list/、/mh-ranklist/ 同层级，靠前缀区分，
 *     故章节 ID 只认 /m<数字>/（_chapterId），slug 里的数字不会被误判。
 *  2. 列表接口 POST /pagerdata.ashx（JSON 数组，每页 10 条）：
 *     t=8 最近更新（pageindex / sc=1）、t=2 分类检索（加 tsort/tagid/tst/tarea/tgroup）。
 *     字段 Id/Title/Url/BigPic/Author[]/TagList[]/LastPartShowName/LastPartTime 齐全。
 *  3. 榜单 /mh-ranklist/、/mh-ranklist-score/ 各固定 9 条无分页；收藏榜与人气榜重复，故不用。
 *  4. 搜索 GET /search?title=&language=1&page=N，每页 12 条，总数取自「共找到 N 条」；
 *     页码越界/乱码词会直接 500，故先用总数算 maxPage 再翻页。
 *  5. 章节：#chapterlistload 下 3 个 .list 块（话 / 空占位 / 番外），站点为倒序，
 *     统一反转为「旧 → 新」；章节数字大小与时间无单调关系，绝不能排序，
 *     只能保留 DOM 顺序，故 key 加 "c_" 前缀锁序。
 *  6. 章节图：HTML 里只有空占位 <img id="mangaImg_N">，真实地址由
 *     /imageshow.ashx 返回 JS 变量 chapterimage（ImagePix + Images[i]）；
 *     一次给当前 2 页 + 下 2 页 Preload，步进 2 可减半请求数，IsEnd 表示末页。
 *  7. 防盗链：正文图 manhua*.cdndm5.com 强校验 Referer，非 manben.com 一律
 *     404 + 13KB 占位图（不是 403，易被误判成没图），故 onImageLoad 必带 Referer。
 *  8. 账号：POST /login/（txt_name / txt_password / check），失败也回 200，
 *     文案「账号或密码错误」。阅读不需要登录，此段仅供收藏 / 记录。
 */

const MB_BASE = "https://www.manben.com";
const MB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/* 列表每页 10 条（pagerdata.ashx）；搜索每页 12 条（/search） */
const MB_LIST_PER_PAGE = 10;
const MB_SEARCH_PER_PAGE = 12;
/* 单话最多请求次数（每 2 次约 4 页，防死循环） */
const MB_EP_MAX_REQ = 120;
/* 单页图片接口尝试次数（首次 + 1 次原地重试） */
const MB_EP_PAGE_TRY = 2;
/* 连续失败页数达到该值才收手 */
const MB_EP_FAIL_MAX = 3;
/* 重试等待基准（毫秒，按第几次重试递增） */
const MB_EP_RETRY_DELAY = 220;

/* 题材 → tagid（/mh-list/ 侧边 onclick="tagClick(2, <id>, this)"） */
const MB_TAGS = [
  ["搞笑", 37], ["奇幻", 14], ["热血", 31], ["悬疑", 17], ["格斗", 28], ["科幻", 25],
  ["励志", 10], ["校园", 1], ["爱情", 26], ["日常", 7], ["战争", 12], ["其他", 3]
];
/* 地区 → tarea（欧美 52 实测 0 条，未启用） */
const MB_AREAS = [["港台", 35], ["日韩", 36], ["大陆", 37]];
/* 受众 → tgroup */
const MB_GROUPS = [["少年向", 1], ["少女向", 2], ["青年向", 3]];
/* 进度 → tst */
const MB_STATUS = [["连载中", 1], ["已完结", 2]];
/* 排序 → tsort */
const MB_ORDERS = [["更新时间", 2], ["热门人气", 4]];

class ManbenSource extends ComicSource {
  name = "漫本";
  key = "manben";
  version = "1.1.0";
  minAppVersion = "1.16.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/manben.js";

  baseUrl = MB_BASE;

  headers = {
    "User-Agent": MB_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: MB_BASE + "/"
  };

  /** 表单 / AJAX 请求头（POST 用） */
  _formHeaders = {
    "User-Agent": MB_UA,
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "X-Requested-With": "XMLHttpRequest",
    Referer: MB_BASE + "/mh-list/"
  };

  /* ---------------- 安全取值（桥接值可能是 null / 数字 / Map，禁止直接调方法） ---------------- */

  _s(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") {
      try { return String(v); } catch (e) { return ""; }
    }
    return "";
  }
  /** 安全读取节点文本 */
  _text(el) {
    if (!el) return "";
    let raw;
    try { raw = el.text; } catch (e) { return ""; }
    return this._s(raw).replace(/\s+/g, " ").trim();
  }
  /** 安全读取节点属性（Venera 用 el.attributes，而非 getAttribute） */
  _attr(el, name) {
    if (!el) return "";
    let attrs;
    try { attrs = el.attributes; } catch (e) { return ""; }
    if (!attrs || typeof attrs !== "object") return "";
    const v = attrs[name];
    return v === undefined || v === null ? "" : this._s(v);
  }
  _abs(u) {
    const s = this._s(u).trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.indexOf("//") === 0) return "https:" + s;
    return this.baseUrl + (s.charAt(0) === "/" ? s : "/" + s.replace(/^(\.\.\/)+/, ""));
  }
  /** 路径段百分号编码，查询串原样保留（?cid=&key= 若整体 encode 会 404） */
  _imgUrl(u) {
    const s = this._s(u).trim();
    if (!s) return "";
    const q = s.indexOf("?");
    const path = q < 0 ? s : s.slice(0, q);
    const query = q < 0 ? "" : s.slice(q);
    let out = path;
    try { out = encodeURI(path); } catch (e) { out = path; }
    return out + query;
  }
  /** /mh-yaoshenji/ → "mh-yaoshenji" */
  _slugId(href) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(/\/mh-([A-Za-z0-9_\-]+)\/?/);
    return m && m[1] ? "mh-" + m[1] : "";
  }
  /** 安全读取桥接对象 / Map 字段 */
  _objField(obj, name) {
    if (!obj || typeof obj !== "object") return "";
    let v;
    try { v = obj[name]; } catch (e) { v = undefined; }
    if (v === undefined || v === null) {
      try { if (typeof obj.get === "function") v = obj.get(name); } catch (e) { v = undefined; }
    }
    return this._s(v);
  }
  /** 章节链接 → 章节 ID：只认站内 /m<数字>/ 路由，返回纯数字 */
  _chapterId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const m = s.match(/(?:^|\/)m(\d+)\/?(?:[?#].*)?$/);
    return m && m[1] ? m[1] : "";
  }
  /**
   * 任意值 → 章节数字 ID。
   * 支持 c_426476 / 426476 / /m426476/ / 完整 URL / 桥接对象（id、epId、key、url、link）。
   */
  _epId(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "object") {
      const fields = ["id", "epId", "key", "url", "link"];
      for (let i = 0; i < fields.length; i++) {
        const id = this._epId(this._objField(v, fields[i]));
        if (id) return id;
      }
      return "";
    }
    const s = this._s(v).trim();
    if (!s) return "";

    let m = s.match(/^c_(\d+)$/); // chapters 的 key
    if (m && m[1]) return m[1];
    if (/^\d+$/.test(s)) return s;
    const route = this._chapterId(s); // 站内 /m<数字>/
    if (route) return route;
    // 兜底：带参数的数字串（如 imageshow.ashx?cid=123）
    m = s.match(/(?:^|[=?&_\-])(\d{2,})(?:[^\d]|$)/);
    return m && m[1] ? m[1] : "";
  }
  /**
   * 从 loadEp 实参定位章节 ID：宿主签名是 loadEp(comicId, epId)，第二个才是章节；
   * 首参是 slug（mh-yaoshenji），仅在呈「章节 ID 形态」时才兼容旧签名 loadEp(epId)。
   */
  _resolveEpArg(comicId, epId) {
    const fromEp = this._epId(epId);
    if (fromEp) return fromEp;
    const raw = this._s(comicId).trim();
    if (!raw) return "";
    const m = raw.match(/^(?:c_)?(\d+)$/);
    return m && m[1] ? m[1] : this._chapterId(raw);
  }

  _join(parts, sep) {
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._s(parts[i]).trim();
      if (v) out.push(v);
    }
    return out.join(sep);
  }
  /** 逐项解析（DOM 节点集合或 JSON 数组通用），单项异常不拖垮整页 */
  _each(list, parseOne) {
    const out = [];
    if (!list || typeof list.length !== "number") return out;
    for (let i = 0; i < list.length; i++) {
      let one = null;
      try { one = parseOne(list[i]); } catch (e) { one = null; }
      if (one) out.push(one);
    }
    return out;
  }
  /** 按 id 去重（保留原顺序） */
  _dedupe(list) {
    const out = [];
    const seen = {};
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (!c || !c.id) continue;
      const k = this._s(c.id);
      if (!k || seen[k]) continue;
      seen[k] = true;
      out.push(c);
    }
    return out;
  }
  /** "tagid=31" → {tagid:"31"} */
  _parseParams(str) {
    const params = {};
    const s = this._s(str).trim();
    if (!s) return params;
    const segs = s.split("&");
    for (let i = 0; i < segs.length; i++) {
      const seg = this._s(segs[i]).trim();
      if (!seg) continue;
      const idx = seg.indexOf("=");
      if (idx <= 0) continue;
      const k = seg.slice(0, idx).trim();
      if (k) params[k] = seg.slice(idx + 1).trim();
    }
    return params;
  }
  /** 合并多选筛选项：形如 "tst=1-连载中" 取 "-" 前的键值对；"-全部" 视为清空 */
  _applyOptions(params, options) {
    if (!options) return;
    let list = [];
    if (typeof options === "string") list = [options];
    else if (typeof options.length === "number") list = options;
    else return;

    for (let i = 0; i < list.length; i++) {
      const opt = this._s(list[i]).trim();
      if (!opt || opt.charAt(0) === "-") continue;
      const cut = opt.indexOf("-");
      const parsed = this._parseParams(cut < 0 ? opt : opt.slice(0, cut));
      for (const k in parsed) {
        if (Object.prototype.hasOwnProperty.call(parsed, k)) params[k] = parsed[k];
      }
    }
  }
  /** 只保留纯数字字符串，避免任意输入拼进 URL */
  _numOf(v) {
    const s = this._s(v).trim();
    return /^\d+$/.test(s) ? s : "";
  }

  /* ---------------- 网络 ---------------- */

  /** GET 页面；404 / 500 分别给出可读错误 */
  async _get(path) {
    const p = this._s(path);
    const url = p.indexOf("http") === 0 ? p : this.baseUrl + p;
    let res;
    try {
      res = await Network.get(url, this.headers);
    } catch (e) {
      throw new Error("漫本：请求失败（" + this._s(e && e.message) + "）");
    }
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status === 200) return this._s(res && res.body);
    // 站点对「不存在的作品 / 越界页码」返回 500 + 57 字节错误页
    if (status === 500) throw new Error("漫本：页面不存在（站点返回 HTTP 500）");
    if (status === 404) throw new Error("漫本：页面不存在（HTTP 404）");
    throw new Error("漫本：请求异常（HTTP " + status + "）");
  }

  /** 重试退避；宿主无 setTimeout 时立即返回（宁可少一次退避，也不让重试报错） */
  _pause(ms) {
    return new Promise((resolve) => {
      try {
        if (typeof setTimeout !== "function") { resolve(); return; }
        setTimeout(resolve, Math.max(0, Number(ms) || 0));
      } catch (e) { resolve(); }
    });
  }

  /** POST /pagerdata.ashx —— 更新列表与分类检索共用，返回 JSON 数组（异常时空数组） */
  async _ajax(data) {
    const pairs = [];
    for (const k in data) {
      if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
      pairs.push(k + "=" + encodeURIComponent(this._s(data[k])));
    }
    const url = this.baseUrl + "/pagerdata.ashx?d=" + new Date().getTime();
    let res;
    try {
      res = await Network.post(url, this._formHeaders, pairs.join("&"));
    } catch (e) {
      throw new Error("漫本：列表接口请求失败（" + this._s(e && e.message) + "）");
    }
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status !== 200) throw new Error("漫本：列表接口异常（HTTP " + status + "）");

    const raw = this._s(res && res.body).trim();
    if (!raw) return [];
    let json = null;
    try { json = JSON.parse(raw); } catch (e) { return []; }
    return json && typeof json.length === "number" ? json : [];
  }

  /* ---------------- 列表项解析 ---------------- */

  /** pagerdata.ashx 单条 → Comic（Url/Title/BigPic/Author[]/TagList[]/Content/LastPart*） */
  _comicFromJson(o) {
    if (!o || typeof o !== "object") return null;
    const id = this._slugId(o.Url);
    const title = this._s(o.Title).trim();
    if (!id || !title) return null;

    const authors = [];
    if (o.Author && typeof o.Author.length === "number") {
      for (let i = 0; i < o.Author.length; i++) {
        const a = this._s(o.Author[i]).trim();
        if (a && authors.indexOf(a) < 0) authors.push(a);
      }
    } else if (this._s(o.Author).trim()) {
      authors.push(this._s(o.Author).trim());
    }

    const tags = [];
    if (o.TagList && typeof o.TagList.length === "number") {
      for (let i = 0; i < o.TagList.length; i++) {
        const t = this._s(o.TagList[i]).trim();
        if (t && tags.indexOf(t) < 0) tags.push(t);
      }
    }

    const sub = authors.slice();
    const chap = this._s(o.LastPartShowName).trim() || this._s(o.LastUpdateInfo).trim();
    if (chap) sub.push(chap);
    const at = this._s(o.LastPartTime).trim();
    if (at) sub.push(at);

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join(sub, " · "),
      cover: this._imgUrl(this._abs(this._s(o.BigPic).trim() || this._s(o.Pic).trim())),
      tags: tags,
      description: this._s(o.Content).trim()
    });
  }

  /** 榜单条目 .searchResult .list .item：.img img · .img .sign · a.tip · .info .title a · a.avatar */
  _parseRankItem(el) {
    if (!el) return null;
    const a = el.querySelector(".info .title a") || el.querySelector(".title a");
    const id = this._slugId(this._attr(a, "href"));
    const title = this._text(a) || this._attr(a, "title");
    if (!id || !title) return null;

    const sign = this._text(el.querySelector(".img .sign"));
    const latest = this._text(el.querySelector(".img a.tip"));
    const author = this._text(el.querySelector(".info a.avatar"));

    const sub = [];
    if (sign) sub.push("第 " + sign + " 名");
    if (author) sub.push(author);
    if (latest) sub.push(latest);

    // 简介：最后一段 .info p.line（实测为作品简介）
    let desc = "";
    const lines = el.querySelectorAll(".info p.line");
    if (lines && typeof lines.length === "number") {
      const last = this._text(lines[lines.length - 1]);
      if (last && last.length > 12) desc = last;
    }

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join(sub, " · "),
      cover: this._imgUrl(this._abs(this._attr(el.querySelector(".img img"), "src"))),
      tags: [],
      description: desc
    });
  }

  /** 搜索结果条目 .mainSearch .bookList_2 .item */
  _parseSearchItem(el) {
    if (!el) return null;
    const a = el.querySelector("p.title a") || el.querySelector("a");
    const id = this._slugId(this._attr(a, "href"));
    const title = this._text(a) || this._attr(a, "alt");
    if (!id || !title) return null;

    const coverEl = el.querySelector(".book img") || el.querySelector("img");
    return new Comic({
      id: id,
      title: title,
      subTitle: "",
      cover: this._imgUrl(this._abs(this._attr(coverEl, "src"))),
      tags: [],
      description: this._text(el.querySelector("p.tip a")) || this._text(el.querySelector("p.tip"))
    });
  }

  /* ---------------- 发现页（严格 3 栏） ---------------- */

  explore = [
    {
      // 最近更新：POST /pagerdata.ashx {t:8, pageindex:N, sc:1}，每页 10 条、无总数 → 满页多给一页
      title: "漫本·最近更新",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const comics = this._dedupe(this._each(await this._ajax({ t: 8, pageindex: p, sc: 1 }), (o) => this._comicFromJson(o)));
        return { comics: comics, maxPage: comics.length >= MB_LIST_PER_PAGE ? p + 1 : p };
      }
    },
    {
      // 人气榜：GET /mh-ranklist/（固定 9 条，无分页）
      title: "漫本·人气榜",
      type: "multiPageComicList",
      load: async () => await this._rank("/mh-ranklist/")
    },
    {
      // 评分榜：GET /mh-ranklist-score/（9 条，与收藏榜不同，故取它作第三栏）
      title: "漫本·评分榜",
      type: "multiPageComicList",
      load: async () => await this._rank("/mh-ranklist-score/")
    }
  ];

  /** 榜单页 → Comic 列表（.searchResult .list .item，固定 9 条） */
  async _rank(path) {
    const doc = new HtmlDocument(await this._get(path));
    try {
      return {
        comics: this._dedupe(this._each(doc.querySelectorAll(".searchResult .list .item"), (n) => this._parseRankItem(n))),
        maxPage: 1
      };
    } finally {
      try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
    }
  }

  /* ---------------- 分类页（筛选全走 POST 字段，不拼路径） ---------------- */

  category = {
    title: "漫本",
    enableRankingPage: false,
    parts: [
      {
        name: "题材", type: "fixed", itemType: "category",
        categories: ["全部"].concat(MB_TAGS.map((x) => x[0])),
        categoryParams: [""].concat(MB_TAGS.map((x) => "tagid=" + x[1]))
      }
    ]
  };

  categoryComics = {
    optionList: [
      { label: "地区", options: ["-全部"].concat(MB_AREAS.map((x) => "tarea=" + x[1] + "-" + x[0])) },
      { label: "受众", options: ["-全部"].concat(MB_GROUPS.map((x) => "tgroup=" + x[1] + "-" + x[0])) },
      { label: "进度", options: ["-全部"].concat(MB_STATUS.map((x) => "tst=" + x[1] + "-" + x[0])) },
      { label: "排序", options: MB_ORDERS.map((x) => "tsort=" + x[1] + "-" + x[0]) }
    ],

    // param 形如 "tagid=31"，options 为各分组选中值
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);
      const p = Math.max(1, Number(page) || 1);
      const data = { t: 2, pageindex: p, sc: 1, tsort: 2 };
      for (const k in params) {
        if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
        const v = this._numOf(params[k]);
        if (v) data[k] = v;
      }
      const comics = this._dedupe(this._each(await this._ajax(data), (o) => this._comicFromJson(o)));
      return { comics: comics, maxPage: comics.length >= MB_LIST_PER_PAGE ? p + 1 : p };
    }
  };

  /* ---------------- 搜索：GET /search?title=<编码>&language=1&page=N，12 条/页 ---------------- */

  search = {
    load: async (keyword, options, page) => {
      const kw = this._s(keyword).trim();
      if (!kw) return { comics: [], maxPage: 1 };
      const p = Math.max(1, Number(page) || 1);

      // page=1 时站点默认第 1 页，不带 page 参数更贴近浏览器行为
      let path = "/search?title=" + encodeURIComponent(kw) + "&language=1";
      if (p > 1) path += "&page=" + p;

      let html = "";
      try {
        html = await this._get(path);
      } catch (e) {
        return { comics: [], maxPage: p }; // 越界页 / 无结果关键词都可能直接 500
      }

      const doc = new HtmlDocument(html);
      try {
        const comics = this._dedupe(this._each(doc.querySelectorAll(".mainSearch .bookList_2 .item"), (n) => this._parseSearchItem(n)));
        let maxPage = p;
        const m = this._s(html).match(/共找到\s*(\d+)\s*条/);
        const total = m && m[1] ? Number(m[1]) || 0 : 0;
        if (total > 0) {
          maxPage = Math.ceil(total / MB_SEARCH_PER_PAGE);
          if (maxPage < 1) maxPage = 1;
        }
        return { comics: comics, maxPage: maxPage };
      } finally {
        try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
      }
    }
  };

  /* ---------------- 详情 / 章节 / 图片 ---------------- */

  comic = {
    idMatch: "mh-([A-Za-z0-9_\\-]+)",

    link: {
      domains: ["www.manben.com", "manben.com"],
      linkToId: (url) => this._slugId(url) || null
    },

    loadInfo: async (id) => {
      const cid = this._s(id).trim();
      if (!cid) throw new Error("漫本：缺少作品 ID");

      const html = await this._get("/" + encodeURIComponent(cid) + "/");
      const doc = new HtmlDocument(html);
      try {
        const info = doc.querySelector(".comicInfo");
        if (!info) throw new Error("漫本：详情页未找到 .comicInfo（页面结构可能已变更）");

        // 标题：文本前面混入「9.3分 187人评价」，需要剥离
        let title = this._text(info.querySelector(".info p.title")).replace(/^[\d.]+\s*分\s*\d*\s*人评价\s*/, "").trim();
        if (!title) {
          // 兜底：<title> 形如「妖神记_妖神记漫画_… - 漫本」
          const t = this._s(html).match(/<title>([^<]*)<\/title>/);
          if (t && t[1]) title = this._s(t[1]).split("_")[0].trim();
        }
        if (!title) throw new Error("漫本：详情页未解析到标题");

        // 评分（9.3）
        let stars = 0;
        const f1 = this._text(info.querySelector(".info .grading .font_1"));
        const f2 = this._text(info.querySelector(".info .grading .font_2"));
        if (f1 || f2) {
          const v = Number((f1 + f2).replace(/[^\d.]/g, ""));
          if (!isNaN(v) && v > 0) stars = v;
        }

        const coverEl = info.querySelector(".cover .img img") || info.querySelector(".cover img");
        const cover = this._imgUrl(this._abs(this._attr(coverEl, "src")));

        const authors = [];
        const authorNodes = info.querySelectorAll(".info a.avatar");
        if (authorNodes && typeof authorNodes.length === "number") {
          for (let i = 0; i < authorNodes.length; i++) {
            const a = this._text(authorNodes[i]);
            if (a && authors.indexOf(a) < 0) authors.push(a);
          }
        }
        const author = authors.join(" / ");

        // 题材 / 状态：.info 下 span 的「类  别：」「状  态：」
        const genres = [];
        const tags = {};
        let statusText = "";
        let typeText = "";
        const spans = info.querySelectorAll(".info span");
        if (spans && typeof spans.length === "number") {
          for (let i = 0; i < spans.length; i++) {
            const t = this._text(spans[i]);
            if (!t) continue;
            const compact = t.replace(/\s+/g, "");
            const idx = t.indexOf("：") >= 0 ? t.indexOf("：") : t.indexOf(":");
            const val = idx >= 0 ? t.slice(idx + 1) : "";
            if (compact.indexOf("类别") === 0) {
              const arr = val.split("/");
              for (let j = 0; j < arr.length; j++) {
                const g = arr[j].trim();
                if (g && genres.indexOf(g) < 0) genres.push(g);
              }
            } else if (compact.indexOf("类型") === 0) {
              // 「类  型：少年热血」是 display:none 的冗余字段，与「类别」重复，
              // 单独收进 tags 而不并入题材，避免脏数据
              const v2 = val.trim();
              if (v2) typeText = v2;
            } else if (compact.indexOf("状态") === 0) {
              statusText = val.trim();
            }
          }
        }

        if (genres.length) tags["题材"] = genres;
        if (typeText) tags["类型"] = [typeText];
        if (statusText) tags["状态"] = [statusText];
        if (author) tags["作者"] = [author];

        // 更新时间：章节区顶部「更新时间：2026-12-09」
        let updateTime = "";
        const um = this._s(html).match(/更新时间\s*[：:]\s*(\d{4}-\d{2}-\d{2})/);
        if (um && um[1]) updateTime = um[1];

        return new ComicDetails({
          title: title,
          subTitle: this._join([author, statusText, stars ? "评分 " + stars : ""], " · "),
          cover: cover,
          tags: tags,
          description: this._text(info.querySelector(".info p.content")),
          chapters: this._buildChapters(doc),
          updateTime: updateTime,
          stars: stars > 0 ? stars : null,
          url: this.baseUrl + "/" + cid + "/"
        });
      } finally {
        try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
      }
    },

    /**
     * 单话图片：GET /imageshow.ashx?cid=<章节ID>&page=N&showtype=1&ispre=1
     * 返回 var chapterimage={"Images":[...],"ImagePix":"...","IsEnd":false,"PreloadImages":[...]}
     * 图片 URL = ImagePix + Images[i]；有 Preload 时步进 2，否则步进 1。
     * 容错：单页失败先原地重试，仍失败跳过该页继续翻，连续 MB_EP_FAIL_MAX 页失败才收手。
     */
    loadEp: async (comicId, epId) => {
      const cid = this._resolveEpArg(comicId, epId);
      if (!cid) {
        const rawEp = this._s(epId).trim();
        const rawComic = this._s(comicId).trim();
        // 无分章作品（chapters: null）宿主会传空 epId，按规范返回空图集
        if (!rawEp && !rawComic) return { images: [] };
        throw new Error("漫本：未识别到章节 ID（epId=" + (rawEp || "空") + "，comicId=" + (rawComic || "空") + "）");
      }

      const images = [];
      const seen = {};
      let prefix = "";
      let page = 1;
      let tryNo = 0;
      let failStreak = 0;
      let lastErr = "";

      const push = (arr, pix) => {
        if (!arr || typeof arr.length !== "number") return;
        for (let i = 0; i < arr.length; i++) {
          const rel = this._s(arr[i]).trim();
          if (!rel) continue;
          const url = this._imgUrl(pix + rel);
          if (!url || seen[url]) continue;
          seen[url] = true;
          images.push(url);
        }
      };

      while (page <= MB_EP_MAX_REQ) {
        let txt = "";
        let ok = false;
        try {
          txt = await this._get("/imageshow.ashx?cid=" + cid + "&page=" + page + "&showtype=1&ispre=1&d=" + new Date().getTime());
          ok = true;
        } catch (e) {
          lastErr = this._s(e && e.message) || "网络异常";
        }

        if (!ok) {
          // ① 偶发失败：同一页原地重试
          if (tryNo + 1 < MB_EP_PAGE_TRY) {
            tryNo++;
            await this._pause(MB_EP_RETRY_DELAY * tryNo);
            continue;
          }
          // ② 重试仍失败：跳过该页继续翻（不 break），连续多页失败才收手
          tryNo = 0;
          failStreak++;
          if (failStreak >= MB_EP_FAIL_MAX) break;
          page += 1;
          continue;
        }

        const data = this._parseChapterImage(txt);
        if (!data) {
          // 解析不出数据多为已到末页；但一张图都没拿到时按一次抖动处理
          if (!images.length && tryNo + 1 < MB_EP_PAGE_TRY) {
            tryNo++;
            await this._pause(MB_EP_RETRY_DELAY * tryNo);
            continue;
          }
          break;
        }

        tryNo = 0;
        failStreak = 0;
        if (this._s(data.ImagePix).trim()) prefix = this._s(data.ImagePix).trim();
        const prePix = this._s(data.PreloadPix).trim() || prefix;
        push(data.Images, prefix);
        push(data.PreloadImages, prePix);

        if (data.IsEnd === true || this._s(data.IsEnd) === "true") break;
        // 有预加载说明后面还有 2 页，直接跳到下下页
        page += data.PreloadImages && typeof data.PreloadImages.length === "number" && data.PreloadImages.length > 0 ? 2 : 1;
      }

      if (!images.length) {
        throw new Error("漫本：该话未取到图片（章节 ID 可能已失效" + (lastErr ? "；最后错误：" + lastErr : "") + "）");
      }
      return { images: images };
    },

    /** 正文图必须带 manben.com 的 Referer，否则图床回 404 + 13KB 占位图 */
    onImageLoad: (url) => ({ url: url, headers: { "User-Agent": MB_UA, Referer: MB_BASE + "/" } }),

    /** 封面缩略图：mhfm*.cdndm5.com 不校验，配置保持一致 */
    onThumbnailLoad: (url) => ({ url: url, headers: { "User-Agent": MB_UA, Referer: MB_BASE + "/" } }),

    /** 题材 → tagid，状态 → tst，其余（作者等）→ 搜索 */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      if (!t) return null;
      const ns = this._s(namespace);
      if (ns === "题材" || ns === "分类") {
        const id = this._idFrom(MB_TAGS, t);
        if (id) return { page: "category", attributes: { category: t, param: "tagid=" + id } };
      }
      if (ns === "状态") {
        const id = this._idFrom(MB_STATUS, t);
        if (id) return { page: "category", attributes: { category: t, param: "tst=" + id } };
      }
      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /** 名称 → 编号字符串（MB_TAGS / MB_STATUS 通用反查） */
  _idFrom(table, name) {
    const n = this._s(name).trim();
    if (!n) return "";
    for (let i = 0; i < table.length; i++) if (table[i][0] === n) return String(table[i][1]);
    return "";
  }

  /**
   * 构建章节分组：{ "话": { "c_426476": "第1回 …" }, "番外": {...} }
   * 站点每块都是倒序（新 → 旧），统一反转为「旧 → 新」；
   * 纯数字 key 会被 JS 按数值升序重排，故加 "c_" 前缀锁定顺序。
   */
  _buildChapters(doc) {
    const blocks = doc.querySelectorAll("#chapterlistload .list");
    if (!blocks || typeof blocks.length !== "number" || blocks.length === 0) return null;

    // 分组名取自 tab 文案「话( 244 )」→「话」
    const labels = [];
    const tabNodes = doc.querySelectorAll(".chapterList .topBar .tool a");
    if (tabNodes && typeof tabNodes.length === "number") {
      for (let i = 0; i < tabNodes.length; i++) {
        labels.push(this._text(tabNodes[i]).replace(/\(\s*\d+\s*\)/g, "").trim() || "第" + (i + 1) + "组");
      }
    }

    const grouped = {};
    let gi = 0;
    let totalChapters = 0;

    for (let b = 0; b < blocks.length; b++) {
      const anchors = blocks[b].querySelectorAll("a");
      if (!anchors || typeof anchors.length !== "number") continue;

      // 先按 DOM 顺序（新 → 旧）收集去重；与 loadEp 同一套 /m<数字>/ 规则
      const items = [];
      const seen = {};
      for (let i = 0; i < anchors.length; i++) {
        const epId = this._chapterId(this._attr(anchors[i], "href"));
        if (!epId || seen[epId]) continue;
        seen[epId] = true;
        items.push({ id: epId, name: this._text(anchors[i]) || "第" + epId + "话" });
      }
      if (!items.length) continue;

      const inner = {};
      for (let i = items.length - 1; i >= 0; i--) inner["c_" + items[i].id] = items[i].name;

      grouped[labels[gi] || "第" + (gi + 1) + "组"] = inner;
      totalChapters += items.length;
      gi++;
    }
    return totalChapters > 0 ? grouped : null;
  }

  /** 解析 imageshow 返回的 JS 变量为对象 */
  _parseChapterImage(txt) {
    const s = this._s(txt);
    if (!s) return null;
    const l = s.indexOf("{");
    const r = s.lastIndexOf("}");
    if (l < 0 || r <= l) return null;
    try {
      const obj = JSON.parse(s.slice(l, r + 1));
      return obj && typeof obj === "object" ? obj : null;
    } catch (e) {
      return null;
    }
  }

  /* ---------------- 账号（阅读无需登录，仅收藏 / 阅读记录） ---------------- */

  account = {
    login: async (account, password) => {
      const acc = this._s(account).trim();
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("请输入账号与密码");

      const body = "txt_name=" + encodeURIComponent(acc) + "&txt_password=" + encodeURIComponent(pwd) + "&check=0";
      const headers = {
        "User-Agent": MB_UA,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: this.baseUrl + "/login/"
      };

      const res = await Network.post(this.baseUrl + "/login/", headers, body);
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status !== 200) throw new Error("登录请求失败：HTTP " + status);

      const html = this._s(res && res.body);
      if (!html) throw new Error("登录失败：接口无返回");

      // 1) 明确的错误文案
      const errNode = html.match(/<span[^>]*id="showerror"[^>]*>([^<]*)<\/span>/);
      const errText = errNode && errNode[1] ? this._s(errNode[1]).trim() : "";
      if (errText) throw new Error("登录失败：" + errText);
      if (html.indexOf("账号或密码错误") >= 0) throw new Error("登录失败：账号或密码错误");

      // 2) 仍渲染登录表单 → 视为未通过
      if (html.indexOf('id="txt_name"') >= 0) {
        throw new Error("登录失败：站点未通过校验（可能需要验证码，请改用网页登录）");
      }
      return "登录成功";
    },

    logout: async () => {
      try { await Network.get(this.baseUrl + "/logout/", this.headers); } catch (e) { /* 302 可能被宿主抛错 */ }
      try { Network.deleteCookies(this.baseUrl); } catch (e) { /* ignore */ }
      return true;
    },

    /** 登录成功预期跳到首页（无 /login），失败则留在登录页（标题含「登录」） */
    loginWithWebview: {
      url: MB_BASE + "/login/",
      checkStatus: (url, title) => {
        const u = this._s(url);
        const t = this._s(title);
        if (!u || u.indexOf("manben.com") < 0) return false;
        if (u.indexOf("/login") >= 0) return false;
        return t.indexOf("登录") < 0;
      }
    },

    registerWebsite: MB_BASE + "/register/"
  };
}
