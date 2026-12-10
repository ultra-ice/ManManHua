/**
 * 漫客栈 · Venera 漫画源 v1.1.0
 * 站点：https://www.mkzhan.com/ （openresty，无 CF、无 JS 挑战，裸请求即 200，CDN 缓存 1800s）
 *
 * 要点：
 *  1. 路由：详情 /<漫画ID>/、章节 /<漫画ID>/<章节ID>.html、分类 /category/?theme_id=&finish=
 *     &audience=&copyright=&is_free=&is_fee=&is_vip=&order=&page=、排行 /top/<子榜>/。
 *     不存在的漫画 ID 直接 404 + 空响应体。
 *  2. 列表页（分类 / 搜索）30 条一页，分页条 #Pagination，.end 的 href 带末页页码；
 *     页码越界不报错，返回 200 + 空列表，故 maxPage 以站点末页为准。
 *  3. 排行榜每页服务端渲染「周 / 月 / 总」3 个 tab（.top-list__box），条目 .top-list__box-item，无分页。
 *  4. 详情信息区 .de-info__box；简介取 .intro-total（.intro 是截断版且混入「展开」）。
 *  5. 章节整份渲染在 .chapter__list-box，li.j-chapter-item > a.j-chapter-link，
 *     带 data-chapterid / data-hreflink；站点倒序，本源反转为「旧 → 新」；
 *     纯数字 key 会被 JS 按数值重排，故加 "c_" 前缀锁序。
 *     章节名混入 iconfont 私有区字形（U+E000–U+F8FF），已在 _clean 剥离。
 *  6. 章节图：阅读页 HTML 无图片节点，走旧接口（免登录）
 *     https://comic.mkzcdn.com/chapter/content/?comic_id=&chapter_id=
 *     返回 {"code":"200","data":[{"image":"http://oss.mkzcdn.com/…"}]}，一次给完整一话；
 *     image 是 http，必须升级 https。v1 高清接口需登录（code 302），本源不用。
 *  7. 图床 oss.mkzcdn.com 不校验 Referer，仍统一补上以备收紧。
 *  8. 账号：POST https://member.mkzcdn.com/login/account/（account / password），
 *     失败也回 200 + code=102。站内无 /logout/（404），logout 只清本地 cookie。
 */

const MKZ_BASE = "https://www.mkzhan.com";
/** 章节图片接口独立域（无跨域限制） */
const MKZ_API = "https://comic.mkzcdn.com";
/** 账号接口独立域 */
const MKZ_MEMBER = "https://member.mkzcdn.com";

const MKZ_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/* 分类 / 搜索每页均 30 条 */
const MKZ_LIST_PER_PAGE = 30;
const MKZ_SEARCH_PER_PAGE = 30;

/** 多作者分隔符：站点常见 "A / B"、"A、B"、"A & B"，只在此处拆分，避免误切「·」「-」 */
const MKZ_AUTHOR_SPLIT = /[\/／|｜、,，;；&＆]/;

/* 题材 → theme_id（缺 11 / 22 / 25，站内筛选区未提供） */
const MKZ_THEMES = [
  ["霸总", 1], ["修真", 2], ["恋爱", 3], ["校园", 4], ["冒险", 5], ["搞笑", 6], ["生活", 7],
  ["热血", 8], ["架空", 9], ["后宫", 10], ["玄幻", 12], ["悬疑", 13], ["恐怖", 14], ["灵异", 15],
  ["动作", 16], ["科幻", 17], ["战争", 18], ["古风", 19], ["穿越", 20], ["竞技", 21], ["励志", 23],
  ["同人", 24], ["真人", 26]
];
/* 进度 → finish */
const MKZ_PROGRESS = [["连载", 1], ["完结", 2]];
/* 受众 → audience */
const MKZ_AUDIENCES = [["少年", 1], ["少女", 2], ["青年", 3], ["少儿", 4]];
/* 版权 → copyright */
const MKZ_COPYRIGHT = [["独家", 1], ["合作", 2]];
/* 资费是三个独立键（不是同一键的枚举），故直接写整段参数 */
const MKZ_FEES = ["is_free=1-免费", "is_fee=1-付费", "is_vip=1-VIP"];
/* 排序 → order */
const MKZ_ORDERS = [["热门人气", 1], ["更新时间", 2]];

class MkzhanSource extends ComicSource {
  name = "漫客栈";
  key = "mkzhan";
  version = "1.1.0";
  minAppVersion = "1.16.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/mkzhan.js";

  baseUrl = MKZ_BASE;

  headers = {
    "User-Agent": MKZ_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: MKZ_BASE + "/"
  };

  /** JSON 接口 / 表单请求头 */
  _apiHeaders = {
    "User-Agent": MKZ_UA,
    Accept: "application/json, text/javascript, */*; q=0.01",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: MKZ_BASE + "/"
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
  /** 清洗文本：去 iconfont 私有区字形、零宽字符与 BOM，压空白 */
  _clean(s) {
    const t = this._s(s);
    if (!t) return "";
    return t.replace(/[\uE000-\uF8FF]/g, "").replace(/[\u200B-\u200F\u2028\u2029\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  }
  /** 安全读取节点文本 */
  _text(el) {
    if (!el) return "";
    let raw;
    try { raw = el.text; } catch (e) { return ""; }
    return this._clean(raw);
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

  /* ---------------- ID / URL 工具 ---------------- */

  _abs(u) {
    const s = this._s(u).trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.indexOf("//") === 0) return "https:" + s;
    return this.baseUrl + (s.charAt(0) === "/" ? s : "/" + s.replace(/^(\.\.\/)+/, ""));
  }
  /** 图片 URL：还原转义斜杠、http → https、路径百分号编码、查询串原样 */
  _imgUrl(u) {
    let s = this._s(u).trim();
    if (!s) return "";
    s = s.replace(/\\\//g, "/");
    if (s.indexOf("//") === 0) s = "https:" + s;
    else if (s.indexOf("http://") === 0) s = "https://" + s.slice(7);
    if (s.indexOf("https://") !== 0) s = this._abs(s);
    if (!s) return "";

    const q = s.indexOf("?");
    const path = q < 0 ? s : s.slice(0, q);
    const query = q < 0 ? "" : s.slice(q);
    let out = path;
    try { out = encodeURI(path); } catch (e) { out = path; }
    return out + query;
  }
  /** 漫画 ID：路径里第一段纯数字（兼容 /207622/1071413.html → 207622） */
  _comicId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const segs = s.replace(/^https?:\/\/[^/]+/i, "").replace(/[?#].*$/, "").split("/");
    for (let i = 0; i < segs.length; i++) {
      const seg = this._s(segs[i]).trim();
      if (/^\d+$/.test(seg)) return seg;
    }
    return "";
  }
  /** 章节 ID：唯一规则（loadInfo / loadEp 共用），兼容 c_1071413、1071413、/207622/1071413.html */
  _chapterId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const key = s.match(/^c_(\d+)$/i);
    if (key && key[1]) return key[1];
    if (/^\d+$/.test(s)) return s;
    const tail = s.replace(/[?#].*$/, "").match(/\/(\d+)\.html?$/i);
    return tail && tail[1] ? tail[1] : "";
  }
  /** 章节 ID（支持桥接对象） */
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
    return this._chapterId(v);
  }
  /**
   * 从 loadEp(comicId, epId) 实参定位 (漫画 ID, 章节 ID)。
   * 首参是漫画 ID 且会被直接当作接口的 comic_id（必填）。
   * 兼容旧签名 loadEp(epId)：首参呈章节形态即当章节；
   * 若首参是完整章节 URL，还能顺带反推漫画 ID。
   */
  _resolveEpArg(comicId, epId) {
    const rawComic = this._s(comicId).trim();
    const rawEp = this._s(epId).trim();
    let cid = this._comicId(rawComic);
    let eid = this._epId(rawEp);
    if (!eid) eid = this._chapterId(rawComic); // 旧签名：首个参数即章节
    if (!cid) {
      const urlLike = rawComic.indexOf(".html") >= 0 ? rawComic : rawEp;
      if (urlLike) cid = this._comicId(urlLike.replace(/\/\d+\.html?.*$/i, ""));
    }
    return { cid: cid, eid: eid };
  }

  _join(parts, sep) {
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._clean(parts[i]);
      if (v) out.push(v);
    }
    return out.join(sep);
  }
  /** 逐节点解析，单条异常不拖垮整页 */
  _collect(nodes, parseOne) {
    const out = [];
    if (!nodes || typeof nodes.length !== "number") return out;
    for (let i = 0; i < nodes.length; i++) {
      let one = null;
      try { one = parseOne(nodes[i]); } catch (e) { one = null; }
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

  /* ---------------- 筛选参数 ---------------- */

  /** "theme_id=12" → {theme_id:"12"} */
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
  /** 合并多选筛选项：形如 "finish=1-连载" 取 "-" 前键值对；"-全部" 视为清空 */
  _applyOptions(params, options) {
    if (!options) return params;
    let list = [];
    if (typeof options === "string") list = [options];
    else if (typeof options.length === "number") list = options;
    else return params;

    for (let i = 0; i < list.length; i++) {
      const opt = this._s(list[i]).trim();
      if (!opt || opt.charAt(0) === "-") continue;
      const cut = opt.indexOf("-");
      const parsed = this._parseParams(cut < 0 ? opt : opt.slice(0, cut));
      for (const k in parsed) {
        if (Object.prototype.hasOwnProperty.call(parsed, k)) params[k] = parsed[k];
      }
    }
    return params;
  }
  /** 只保留纯数字字符串，避免任意输入拼进 URL */
  _numOf(v) {
    const s = this._s(v).trim();
    return /^\d+$/.test(s) ? s : "";
  }
  /** 参数对象 → 查询串（键名放行字母/下划线，值只放行纯数字；page>1 才追加） */
  _query(params, page) {
    const out = [];
    for (const k in params) {
      if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
      const key = this._s(k).trim();
      if (!key || !/^[a-z_]+$/i.test(key)) continue;
      const v = this._numOf(params[k]);
      if (!v) continue;
      out.push(encodeURIComponent(key) + "=" + encodeURIComponent(v));
    }
    if (page && page > 1) out.push("page=" + page);
    return out.length ? "?" + out.join("&") : "";
  }

  /* ---------------- 网络 ---------------- */

  /** GET 页面；站点对不存在漫画返回 404 + 空体 */
  async _get(path) {
    const p = this._s(path);
    const url = p.indexOf("http") === 0 ? p : this.baseUrl + p;
    let res;
    try {
      res = await Network.get(url, this.headers);
    } catch (e) {
      throw new Error("漫客栈：请求失败（" + this._s(e && e.message) + "）");
    }
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status === 200) return this._s(res && res.body);
    if (status === 404) throw new Error("漫客栈：页面不存在（HTTP 404）");
    if (status === 403) throw new Error("漫客栈：访问被拒绝（HTTP 403，可能触发了风控）");
    throw new Error("漫客栈：请求异常（HTTP " + status + "）");
  }

  /** GET JSON；解析失败返回 null */
  async _getJson(url) {
    let res;
    try {
      res = await Network.get(url, this._apiHeaders);
    } catch (e) {
      throw new Error("漫客栈：接口请求失败（" + this._s(e && e.message) + "）");
    }
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status !== 200) throw new Error("漫客栈：接口异常（HTTP " + status + "）");
    const body = this._s(res && res.body).trim();
    if (!body) return null;
    try { return JSON.parse(body); } catch (e) { return null; }
  }

  /** GET + 解析（结合 html 文本与 document，供分页条等需要原文的场景） */
  async _page(path, fn) {
    const html = await this._get(path);
    const doc = new HtmlDocument(html);
    try {
      return fn(doc, html);
    } finally {
      try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
    }
  }

  /* ---------------- 列表项解析 ---------------- */

  /**
   * 通用卡片（分类 / 搜索 / 更新页 = .common-comic-item，排行 = .top-list__box-item）。
   * 榜单额外提供 span.tag 名次、p.comic-author a 作者、p.comic-feature、p.comic-update a。
   */
  _comicOf(el, rank) {
    if (!el) return null;
    const coverA = el.querySelector("a.cover");
    const titleA = el.querySelector("p.comic__title a") || coverA;
    const id = this._comicId(this._attr(titleA, "href") || this._attr(coverA, "href"));
    const title = this._clean(this._text(titleA)) || this._clean(this._attr(coverA, "alt"));
    if (!id || !title) return null;

    const coverEl = el.querySelector("a.cover img") || el.querySelector("img");
    const cover = this._imgUrl(this._attr(coverEl, "data-src")) || this._imgUrl(this._attr(coverEl, "src"));
    const count = this._clean(this._text(el.querySelector("p.comic-count")));

    const sub = [];
    let feature = "";
    if (rank) {
      const sign = this._clean(this._text(el.querySelector("span.tag")));
      const author = this._clean(this._text(el.querySelector("p.comic-author a")));
      const latest = this._clean(this._text(el.querySelector("p.comic-update a")));
      feature = this._clean(this._text(el.querySelector("p.comic-feature")));
      if (sign) sub.push("第 " + sign + " 名");
      if (author) sub.push(author);
      if (latest) sub.push("更至 " + latest);
    } else {
      const latest = this._clean(this._text(el.querySelector("p.comic-update a.hl")));
      feature = this._clean(this._text(el.querySelector("a.cover .comic-feature")));
      if (latest) sub.push("更至 " + latest);
    }
    if (count) sub.push(count);

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join(sub, " · "),
      cover: cover,
      tags: [],
      description: feature
    });
  }
  _parseListItem(el) { return this._comicOf(el, false); }
  _parseRankItem(el) { return this._comicOf(el, true); }
  /** 通用漫画列表区 → 去重数组 */
  _parseListNodes(nodes) { return this._dedupe(this._collect(nodes, (n) => this._parseListItem(n))); }

  /**
   * 分页条 → 末页页码。#Pagination 里 <a class="end" href="…&page=69">69</a>；
   * 单页 / 无结果时没有 .end，退回「共 N 条」文案推算。
   */
  _maxPageOf(doc, html, perPage, currentPage) {
    let maxPage = currentPage;
    const endNode = doc.querySelector("#Pagination .end");
    if (endNode) {
      // href 里可能是 &amp;page=69，先还原实体
      const m = this._attr(endNode, "href").replace(/&amp;/g, "&").match(/[?&]page=(\d+)/);
      if (m && m[1] && Number(m[1]) > 0) maxPage = Number(m[1]);
    } else {
      const total = this._totalOf(html);
      if (total > 0) maxPage = Math.ceil(total / perPage);
    }
    return maxPage >= currentPage ? maxPage : currentPage;
  }

  /** 「共 <span class="hl">2041</span> 条筛选结果」→ 2041 */
  _totalOf(html) {
    const s = this._s(html);
    let m = s.match(/共\s*<span[^>]*>\s*(\d+)\s*<\/span>\s*条/);
    if (m && m[1]) return Number(m[1]) || 0;
    m = s.match(/共\s*(\d+)\s*条/);
    return m && m[1] ? Number(m[1]) || 0 : 0;
  }

  /* ---------------- 发现页（严格 3 栏） ---------------- */

  explore = [
    {
      // 最近更新：/category/?order=2&page=N（比 /update/ 无分页更适合做栏目）
      title: "漫客栈·最近更新",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        return await this._page("/category/" + this._query({ order: 2 }, p), (doc, html) => ({
          comics: this._parseListNodes(doc.querySelectorAll(".cate-comic-list .common-comic-item")),
          maxPage: this._maxPageOf(doc, html, MKZ_LIST_PER_PAGE, p)
        }));
      }
    },
    {
      // 人气榜：/top/popularity/，服务端渲染「周 / 月 / 总」3 组各 99 条，无分页
      title: "漫客栈·人气榜",
      type: "multiPartPage",
      load: async () => this._parseRankPage(await this._get("/top/popularity/"))
    },
    {
      // 新作榜：/top/latest/，同为 3 组各 16 条（新上架）
      title: "漫客栈·新作榜",
      type: "multiPartPage",
      load: async () => this._parseRankPage(await this._get("/top/latest/"))
    }
  ];

  /** 排行榜页 → multiPartPage：[{title:"周榜", comics, viewMore:null}] */
  _parseRankPage(html) {
    const doc = new HtmlDocument(this._s(html));
    try {
      const boxes = doc.querySelectorAll(".top-list__box");
      if (!boxes || typeof boxes.length !== "number" || boxes.length === 0) return [];

      const tabs = [];
      const tabNodes = doc.querySelectorAll(".top-list__type-nav li");
      if (tabNodes && typeof tabNodes.length === "number") {
        for (let i = 0; i < tabNodes.length; i++) tabs.push(this._clean(this._text(tabNodes[i])));
      }

      const parts = [];
      for (let b = 0; b < boxes.length; b++) {
        const comics = this._dedupe(this._collect(boxes[b].querySelectorAll(".top-list__box-item"), (n) => this._parseRankItem(n)));
        if (!comics.length) continue;
        parts.push({ title: (tabs[b] || "第" + (b + 1)) + "榜", comics: comics, viewMore: null });
      }
      return parts;
    } finally {
      try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
    }
  }

  /* ---------------- 分类页（全部走 /category/ 查询参数） ---------------- */

  category = {
    title: "漫客栈",
    enableRankingPage: false,
    parts: [
      {
        name: "题材", type: "fixed", itemType: "category",
        categories: ["全部"].concat(MKZ_THEMES.map((x) => x[0])),
        categoryParams: [""].concat(MKZ_THEMES.map((x) => "theme_id=" + x[1]))
      }
    ]
  };

  categoryComics = {
    optionList: [
      { label: "进度", options: ["-全部"].concat(MKZ_PROGRESS.map((x) => "finish=" + x[1] + "-" + x[0])) },
      { label: "受众", options: ["-全部"].concat(MKZ_AUDIENCES.map((x) => "audience=" + x[1] + "-" + x[0])) },
      { label: "版权", options: ["-全部"].concat(MKZ_COPYRIGHT.map((x) => "copyright=" + x[1] + "-" + x[0])) },
      { label: "资费", options: ["-全部"].concat(MKZ_FEES) },
      { label: "排序", options: MKZ_ORDERS.map((x) => "order=" + x[1] + "-" + x[0]) }
    ],

    // param 形如 "theme_id=12"
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);
      // 未指定排序时按站点默认「热门人气」
      if (!this._numOf(params.order)) params.order = "1";

      const p = Math.max(1, Number(page) || 1);
      return await this._page("/category/" + this._query(params, p), (doc, html) => ({
        comics: this._parseListNodes(doc.querySelectorAll(".cate-comic-list .common-comic-item")),
        maxPage: this._maxPageOf(doc, html, MKZ_LIST_PER_PAGE, p)
      }));
    }
  };

  /* ---------------- 搜索：/search/?keyword=<编码>&page=N，30 条/页 ----------------
   * 总数取「"关键词"搜索结果（66）」；无结果时站点回退成「为您推荐」，必须显式识别。
   */

  search = {
    load: async (keyword, options, page) => {
      const kw = this._clean(keyword);
      if (!kw) return { comics: [], maxPage: 1 };
      const p = Math.max(1, Number(page) || 1);

      let html = "";
      try {
        html = await this._get("/search/?keyword=" + encodeURIComponent(kw) + (p > 1 ? "&page=" + p : ""));
      } catch (e) {
        return { comics: [], maxPage: p }; // 偶发 5xx / 空响应，按空结果处理
      }

      const doc = new HtmlDocument(html);
      try {
        const headText = this._clean(this._text(doc.querySelector(".search_head")));
        // 无结果：站点会推荐一批不相关作品，这里必须返回空
        if (headText.indexOf("没有找到") >= 0 || headText.indexOf("暂无") >= 0) return { comics: [], maxPage: p };

        const comics = this._parseListNodes(doc.querySelectorAll(".search-comic-list .common-comic-item"));
        let total = 0;
        const m = headText.match(/搜索结果\s*[（(]\s*(\d+)\s*[）)]/) || this._s(html).match(/搜索结果\s*[（(]\s*(\d+)\s*[）)]/);
        if (m && m[1]) total = Number(m[1]) || 0;

        let maxPage = p;
        if (total > 0) {
          maxPage = Math.ceil(total / MKZ_SEARCH_PER_PAGE);
          if (maxPage < p) maxPage = p;
        } else if (comics.length >= MKZ_SEARCH_PER_PAGE) {
          maxPage = p + 1;
        }
        return { comics: comics, maxPage: maxPage };
      } finally {
        try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
      }
    }
  };

  /* ---------------- 详情 / 章节 / 图片 ---------------- */

  comic = {
    idMatch: "mkzhan\\.com/(\\d+)",

    link: {
      domains: ["www.mkzhan.com", "mkzhan.com"],
      linkToId: (url) => this._comicId(url) || null
    },

    loadInfo: async (id) => {
      const cid = this._comicId(id);
      if (!cid) throw new Error("漫客栈：缺少作品 ID");

      return await this._page("/" + cid + "/", (doc, html) => {
        const box = doc.querySelector(".de-info__box");
        if (!box) throw new Error("漫客栈：详情页未找到 .de-info__box（页面结构可能已变更）");

        let title = this._clean(this._text(box.querySelector(".comic-title")));
        if (!title) {
          // 兜底：<title> 形如「妖神记_妖神记漫画_…」
          const t = this._s(html).match(/<title>([^<]*)<\/title>/);
          if (t && t[1]) title = this._clean(this._s(t[1]).split("_")[0]);
        }
        if (!title) throw new Error("漫客栈：详情页未解析到标题");

        // 封面（懒加载 data-src 优先）
        const coverEl = box.querySelector(".de-info__cover img");
        const cover = this._imgUrl(this._attr(coverEl, "data-src")) || this._imgUrl(this._attr(coverEl, "src"));

        // 作者：多个 <a>，或单节点里 "A / B" 这类拼接串，逐段拆开去重
        const authorNames = [];
        const aNodes = box.querySelectorAll(".comic-author .name a");
        if (aNodes && typeof aNodes.length === "number") {
          for (let i = 0; i < aNodes.length; i++) {
            const pieces = this._clean(this._text(aNodes[i])).split(MKZ_AUTHOR_SPLIT);
            for (let j = 0; j < pieces.length; j++) {
              const name = this._clean(pieces[j]);
              if (name && authorNames.indexOf(name) < 0) authorNames.push(name);
            }
          }
        }
        // 展示用仍保留拼接形态，避免详情页副标题排版跳变
        const author = authorNames.join(" / ");

        // 「题材: 冒险 热血 玄幻」「收藏: …」「人气: …」
        const genres = [];
        let collectText = "";
        let popularText = "";
        const statusNodes = box.querySelectorAll(".comic-status .text");
        if (statusNodes && typeof statusNodes.length === "number") {
          for (let i = 0; i < statusNodes.length; i++) {
            const t = this._clean(this._text(statusNodes[i]));
            if (!t) continue;
            const idx = t.indexOf(":") >= 0 ? t.indexOf(":") : t.indexOf("：");
            const label = idx >= 0 ? t.slice(0, idx).trim() : "";
            const value = idx >= 0 ? t.slice(idx + 1).trim() : t;

            if (label.indexOf("题材") >= 0 || label.indexOf("类别") >= 0) {
              const arr = value.split(/[\s\/、,，]+/);
              for (let j = 0; j < arr.length; j++) {
                const g = this._clean(arr[j]);
                if (g && genres.indexOf(g) < 0) genres.push(g);
              }
            } else if (label.indexOf("收藏") >= 0) {
              collectText = value;
            } else if (label.indexOf("人气") >= 0) {
              popularText = value;
            }
          }
        }

        // 状态：.de-chapter__title 第一个 span 为「连载 / 完结」
        const statusText = this._clean(this._text(doc.querySelector(".de-chapter__title span")));

        // 简介：.intro-total 为完整版，.intro 截断且混入「展开」
        let description = this._clean(this._text(doc.querySelector(".comic-intro .intro-total")));
        if (!description) {
          description = this._clean(this._text(doc.querySelector(".comic-intro .intro"))).replace(/\s*展开\s*$/, "").trim();
        }

        // 更新时间：「2026.12.09 更新至 第541话1 心」
        let updateTime = "";
        const um = this._clean(this._text(doc.querySelector(".update-time"))).match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
        if (um) {
          const mm = Number(um[2]) < 10 ? "0" + Number(um[2]) : "" + Number(um[2]);
          const dd = Number(um[3]) < 10 ? "0" + Number(um[3]) : "" + Number(um[3]);
          updateTime = um[1] + "-" + mm + "-" + dd;
        }

        const tags = {};
        if (genres.length) tags["题材"] = genres;
        if (statusText) tags["状态"] = [statusText];
        if (author) tags["作者"] = authorNames;

        const sub = [];
        if (author) sub.push(author);
        if (statusText) sub.push(statusText);
        if (popularText) sub.push("人气 " + popularText);
        if (collectText) sub.push("收藏 " + collectText);

        return new ComicDetails({
          title: title,
          subTitle: this._join(sub, " · "),
          cover: cover,
          tags: tags,
          description: description,
          chapters: this._buildChapters(doc),
          updateTime: updateTime,
          url: this.baseUrl + "/" + cid + "/"
        });
      });
    },

    /**
     * 章节图片：旧接口免登录，一次返回完整一话
     * {"code":"200","data":[{"page_id":"…","image":"http://oss.mkzcdn.com/…"}]}
     * 无效章节 / 收紧后返回 code 200 + data: []。
     */
    loadEp: async (comicId, epId) => {
      const arg = this._resolveEpArg(comicId, epId);
      if (!arg.eid) {
        // 无分章作品（chapters: null）宿主会传空 epId，按规范返回空图集
        if (!this._s(epId).trim() && !this._s(comicId).trim()) return { images: [] };
        throw new Error("漫客栈：未识别到章节 ID（epId=" + (this._s(epId) || "空") + "，comicId=" + (this._s(comicId) || "空") + "）");
      }
      // 接口强制要求 comic_id（缺失会返回 code 101）
      if (!arg.cid) throw new Error("漫客栈：缺少作品 ID，无法请求章节图片（epId=" + arg.eid + "）");

      const url = MKZ_API + "/chapter/content/?comic_id=" + encodeURIComponent(arg.cid) +
        "&chapter_id=" + encodeURIComponent(arg.eid) + "&d=" + new Date().getTime();

      const json = await this._getJson(url);
      if (!json || typeof json !== "object") throw new Error("漫客栈：章节接口返回无法解析（可能是风控拦截页）");

      const code = this._s(json.code).trim();
      if (code !== "200") throw new Error("漫客栈：章节接口返回异常（" + (this._clean(json.message) || "code=" + (code || "空")) + "）");

      const list = json.data;
      if (!list || typeof list.length !== "number") throw new Error("漫客栈：章节接口未返回图片列表");

      const images = [];
      const seen = {};
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item !== "object") continue;
        const u = this._imgUrl(this._s(this._objField(item, "image")).trim());
        if (!u || seen[u]) continue;
        seen[u] = true;
        images.push(u);
      }
      if (!images.length) throw new Error("漫客栈：该话暂无可读图片（可能为 VIP / 付费章节，或章节已下架）");
      return { images: images };
    },

    /** 正文图 / 封面缩略图：oss.mkzcdn.com 不校验 Referer，仍统一补上 */
    onImageLoad: (url) => ({ url: url, headers: { "User-Agent": MKZ_UA, Referer: MKZ_BASE + "/" } }),

    onThumbnailLoad: (url) => ({ url: url, headers: { "User-Agent": MKZ_UA, Referer: MKZ_BASE + "/" } }),

    /** 题材 → theme_id，状态 → finish，其余（作者等）→ 搜索 */
    onClickTag: (namespace, tag) => {
      const t = this._clean(tag);
      if (!t) return null;
      const ns = this._s(namespace);
      if (ns === "题材" || ns === "分类") {
        const id = this._idFrom(MKZ_THEMES, t);
        if (id) return { page: "category", attributes: { category: t, param: "theme_id=" + id } };
      }
      if (ns === "状态") {
        const id = this._idFrom(MKZ_PROGRESS, t);
        if (id) return { page: "category", attributes: { category: t, param: "finish=" + id } };
      }
      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /** 名称 → 编号字符串（MKZ_THEMES / MKZ_PROGRESS 通用反查） */
  _idFrom(table, name) {
    const n = this._clean(name);
    if (!n) return "";
    for (let i = 0; i < table.length; i++) if (table[i][0] === n) return String(table[i][1]);
    return "";
  }

  /**
   * 构建章节列表：站点整份渲染在 .chapter__list-box 且为倒序，反转为「旧 → 新」；
   * 纯数字 key 会被 JS 按数值升序重排，故加 "c_" 前缀锁序。
   */
  _buildChapters(doc) {
    const nodes = doc.querySelectorAll(".chapter__list-box li.j-chapter-item a.j-chapter-link");
    if (!nodes || typeof nodes.length !== "number" || nodes.length === 0) return null;

    const items = [];
    const seen = {};
    for (let i = 0; i < nodes.length; i++) {
      const id = this._chapterId(this._attr(nodes[i], "data-chapterid")) || this._chapterId(this._attr(nodes[i], "data-hreflink"));
      if (!id || seen[id]) continue;
      seen[id] = true;
      items.push({ id: id, name: this._clean(this._text(nodes[i])) || "第" + id + "话" });
    }
    if (!items.length) return null;

    const chapters = {};
    for (let i = items.length - 1; i >= 0; i--) chapters["c_" + items[i].id] = items[i].name;
    return chapters;
  }

  /* ---------------- 账号（阅读无需登录，仅收藏 / 阅读记录） ---------------- */

  account = {
    login: async (account, password) => {
      const acc = this._clean(account);
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("请输入账号与密码");

      const body = "account=" + encodeURIComponent(acc) + "&password=" + encodeURIComponent(pwd);
      const headers = {
        "User-Agent": MKZ_UA,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "X-Requested-With": "XMLHttpRequest",
        Referer: MKZ_BASE + "/login/"
      };

      let res;
      try {
        res = await Network.post(MKZ_MEMBER + "/login/account/", headers, body);
      } catch (e) {
        throw new Error("登录失败：请求异常（" + this._s(e && e.message) + "）");
      }
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status !== 200) throw new Error("登录失败：HTTP " + status);

      const raw = this._s(res && res.body).trim();
      if (!raw) throw new Error("登录失败：接口无返回");
      let json = null;
      try { json = JSON.parse(raw); } catch (e) { json = null; }
      // 站点异常时返回 HTML 拦截页
      if (!json || typeof json !== "object") throw new Error("登录失败：接口返回无法解析（可能需要验证码，请改用网页登录）");

      const code = this._s(json.code).trim();
      if (code !== "200") throw new Error("登录失败：" + (this._clean(json.message) || "code=" + (code || "空")));
      return "登录成功";
    },

    logout: async () => {
      // 站内无独立登出接口（/logout/ 实测 404），只清本地 cookie
      try { Network.deleteCookies(MKZ_BASE); } catch (e) { /* ignore */ }
      try { Network.deleteCookies(MKZ_MEMBER); } catch (e) { /* ignore */ }
      return true;
    },

    /** 网页登录：/login/ 与注册同页（tab 切换） */
    loginWithWebview: {
      url: MKZ_BASE + "/login/",
      checkStatus: (url, title) => {
        const u = this._s(url);
        const t = this._s(title);
        if (!u || u.indexOf("mkzhan.com") < 0) return false;
        if (u.indexOf("/login") >= 0) return false;
        return t.indexOf("登录") < 0;
      }
    },

    registerWebsite: MKZ_BASE + "/login/"
  };
}
