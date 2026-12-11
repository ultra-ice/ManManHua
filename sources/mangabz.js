/**
 * 用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了
 * 用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了
 * 用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了用不了
 * Mangabz · Venera 漫画源 v1.1.2
 * 站点：https://www.mangabz.com/ （繁体日漫站，与 xmanhua / dm5 同源代码库）
 *
 * 要点：
 *  1. 作品页 /<id>bz/；章节页 /m<章节id>/（m 后面是**章节 id**，不是作品 id）。
 *  2. 正文图不在 HTML 里：先读章节页里的 CID / MID / VIEWSIGN(_DT) / IMAGE_COUNT，再请求
 *     /m<cid>/chapterimage.ashx?cid=<cid>&page=<n>（page 是**起始页号**，一次返回 2~15 页）。
 *     响应是 eval(function(p,a,c,k,e,d){...}) 打包脚本 → 本源内置纯 JS 解包（不依赖 eval），
 *     再按 pix + pvalue[i] + '?cid=..&key=..' 拼直链；
 *     另兼容 JSON 数组 / 竖线文件名表 / 纯 URL 三种形态。
 *     图床 image.mangabz.com 校验 Referer，必须回传章节页地址。
 *  3. 章节链接以 #chapterlistload 为主（容器直接子 <a> / 容器内 <a> / <li>），
 *     href 可能是 "/"、"#"、"javascript:" 占位，真实 id 需从 data-cid / data-href /
 *     onclick / 内嵌 <a> 兜底；全部失败再全页扫 /m<id>/，仍为空才报错并附节点结构。
 *  4. 章节列表可能倒序，统一加 "c_" 前缀锁序，loadEp 里剥掉。
 *  4. 题材编号（/manga-list-<tag>-<status>-<sort>/）站点没有公开映射表，不硬编码；
 *     改从详情页题材链接实时解析出真实编号，点标签即可进对应分类。
 *  5. 站点是繁体页，搜索建议用繁体关键词；无付费章节、无章节锁。
 */

const MB_BASE = "https://mangabz.com";
const MB_ALT = "https://www.mangabz.com"; // 裸域异常时回退
const MB_IMG = "https://image.mangabz.com";
const MB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MB_IMG_MAX = 600; // 单话页数上限，防接口异常时跑飞
const MB_IMG_CONC = 4;  // chapterimage 并发批数

class MangabzSource extends ComicSource {
  name = "Mangabz";
  key = "mangabz";
  version = "1.1.2";
  minAppVersion = "1.10.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/mangabz.js";

  baseUrl = MB_BASE;

  siteHeaders = {
    "User-Agent": MB_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-TW,zh;q=0.9,zh-CN;q=0.8",
    Referer: MB_BASE + "/"
  };

  /** 最近一次 loadEp 的章节页地址：图床 Referer 必须与之一致 */
  _imgRef = "";
  /** 最近一次 loadInfo 的详情页地址：封面图同样校验 Referer */
  _infoRef = "";
  /** 章节 id → 页数（从章节名「第1話（12P）」解析，供图片接口算批数） */
  _epPages = {};
  /** 最近一次 _chunk 失败的具体归因（图片接口全空时拼进报错） */
  _chunkWhy = "";
  /** 题材名 → tag 编号（详情页解析所得，供 onClickTag 用） */
  _tagMap = {};

  /* ---------------- 安全取值（桥接值可能是 Map / List / null，禁止直接调方法） ---------------- */

  _s(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    try { return String(v); } catch (e) { return ""; }
  }
  _num(v, def) {
    if (typeof v === "number" && !isNaN(v)) return v;
    const n = parseInt(this._s(v), 10);
    return isNaN(n) ? (def === undefined ? 0 : def) : n;
  }
  _text(el) {
    if (!el) return "";
    let raw;
    try { raw = el.text; } catch (e) { return ""; }
    return this._s(raw).replace(/\s+/g, " ").trim();
  }
  /** Venera 用 el.attributes（Dart Map 桥接），不是 getAttribute */
  _attr(el, name) {
    if (!el) return "";
    let attrs;
    try { attrs = el.attributes; } catch (e) { return ""; }
    if (!attrs) return "";
    const v = attrs[name];
    return v === undefined || v === null ? "" : this._s(v);
  }
  _abs(href) {
    const h = this._s(href).trim();
    if (!h) return "";
    if (/^https?:\/\//i.test(h)) return h;
    if (h.indexOf("//") === 0) return "https:" + h;
    return MB_BASE + (h.charAt(0) === "/" ? h : "/" + h);
  }
  /** 去掉域名 / query / hash，只留站内路径 */
  _pathOf(href) {
    let h = this._s(href).trim();
    if (!h) return "";
    h = h.replace(/^https?:\/\/[^\/]+/i, "").replace(/^\/\/[^\/]+/, "");
    const q = h.indexOf("?");
    if (q >= 0) h = h.slice(0, q);
    const f = h.indexOf("#");
    if (f >= 0) h = h.slice(0, f);
    return h;
  }
  /** 占位/无效链接：空、"/"、"#"、javascript:、mailto: 等 */
  _badHref(href) {
    const h = this._s(href).trim();
    if (!h) return true;
    if (h === "/" || h === "./" || h === "#" || h === "?") return true;
    if (h.charAt(0) === "#") return true;
    return /^(javascript|vbscript|mailto|tel|data):/i.test(h);
  }
  /** 从 href / data-* 值里抽章节 id：/m123/、/m123-p2/、?&m123、完整 URL 均可 */
  _epIdOf(value) {
    const raw = this._s(value).trim();
    if (this._badHref(raw)) return "";
    const path = this._pathOf(raw);
    if (!path || path === "/") return "";
    const m = path.match(/^\/?m(\d{1,12})(?:[-_][A-Za-z0-9_-]*)?\/?$/i) || path.match(/^\/?m(\d{1,12})\//i);
    return m && m[1] ? m[1] : "";
  }
  _tagOf(el) {
    if (!el) return "";
    let t = "";
    try { t = el.localName; } catch (e) { t = ""; }
    if (!t) { try { t = el.tagName; } catch (e) { t = ""; } }
    return this._s(t).toLowerCase();
  }
  /**
   * 章节 id：href → data-href/data-url/data-link → data-cid（纯数字）→
   * onclick 里的 /m<id> 或长数字 → 再向下一层找内嵌 <a>。
   * 站点偶发把 href 写成 "/" 占位、真实地址藏在 data-* / onclick 里。
   */
  _epId(el) {
    if (!el) return "";
    const names = ["href", "data-href", "data-url", "data-link", "data-original", "data-src"];
    for (let i = 0; i < names.length; i++) {
      const id = this._epIdOf(this._attr(el, names[i]));
      if (id) return id;
    }
    const cid = this._s(this._attr(el, "data-cid")).trim();
    if (/^\d{1,12}$/.test(cid)) return cid;
    const oc = this._s(this._attr(el, "onclick"));
    if (oc) {
      const m = oc.match(/\/m(\d{1,12})\b/i) || oc.match(/\b(\d{5,12})\b/);
      if (m && m[1]) return m[1];
    }
    let inner = null;
    try { inner = el.querySelector("a"); } catch (e) { inner = null; }
    if (inner && inner !== el) {
      const ins = ["href", "data-href", "data-url", "data-link"];
      for (let i = 0; i < ins.length; i++) {
        const id = this._epIdOf(this._attr(inner, ins[i]));
        if (id) return id;
      }
      const icid = this._s(this._attr(inner, "data-cid")).trim();
      if (/^\d{1,12}$/.test(icid)) return icid;
    }
    return "";
  }
  /** 章节名：节点自己是 <a> 取自身文本；否则取内嵌 <a> 文本，最后退整段文本 */
  _epName(el) {
    if (!el) return "";
    if (this._tagOf(el) === "a") {
      const t = this._text(el);
      if (t) return t;
    }
    let inner = null;
    try { inner = el.querySelector("a"); } catch (e) { inner = null; }
    const it = this._text(inner);
    return it || this._text(el);
  }
  /** 章节候选组：容器直接子 <a> → 容器内 <a> → 容器内 <li> → 全页 <a> */
  _epGroups(doc) {
    const groups = [];
    const q = (sel) => {
      let n = null;
      try { n = doc.querySelectorAll(sel); } catch (e) { n = null; }
      return n && typeof n.length === "number" && n.length ? n : null;
    };
    const add = (sel) => {
      const n = q(sel);
      if (n) groups.push({ sel: sel, nodes: n });
    };
    const boxes = ["#chapterlistload", "#chapterlist", ".detail-list", ".detail-chapter", ".chapter-list"];
    for (let i = 0; i < boxes.length; i++) add(boxes[i] + " > a");
    for (let i = 0; i < boxes.length; i++) add(boxes[i] + " a");
    for (let i = 0; i < boxes.length; i++) add(boxes[i] + " li");
    add("a"); // 最后兜底：全页扫 /m<id>/ 链接
    return groups;
  }
  /** 报错用的节点摘要：标签 + href/class/id/data-cid + 文本 + innerHTML 截断 */
  _nodeBrief(el) {
    if (!el) return "（无节点）";
    const bits = [];
    const push = (k, v) => { if (v) bits.push(k + "=" + v); };
    push("href", this._attr(el, "href"));
    push("class", this._attr(el, "class"));
    push("id", this._attr(el, "id"));
    push("data-cid", this._attr(el, "data-cid"));
    const txt = this._text(el);
    if (txt) bits.push("text=" + txt.slice(0, 40));
    let html = "";
    try { html = this._s(el.outerHTML); } catch (e) { html = ""; }
    if (!html) { try { html = this._s(el.innerHTML); } catch (e) { html = ""; } }
    if (html) bits.push("html=" + html.replace(/\s+/g, " ").slice(0, 160));
    return "<" + (this._tagOf(el) || "?") + (bits.length ? " " + bits.join(" ") : "") + ">";
  }
  /** 逐节点解析并吞掉单条异常，坏卡片不拖垮整页 */
  _collect(nodes, parseOne) {
    const out = [];
    if (!nodes || typeof nodes.length !== "number") return out;
    for (let i = 0; i < nodes.length; i++) {
      let item = null;
      try { item = parseOne(nodes[i]); } catch (e) { item = null; }
      if (item) out.push(item);
    }
    return out;
  }
  _dedupe(list, keyOf) {
    const out = [];
    const seen = {};
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const k = keyOf ? keyOf(it) : it;
      if (!k || seen[k]) continue;
      seen[k] = 1;
      out.push(it);
    }
    return out;
  }
  _join(parts, sep) {
    const list = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._s(parts[i]).trim();
      if (v) list.push(v);
    }
    return list.join(sep || " · ");
  }
  /** 清掉卡片尾部的「最新 第N話」与页面标题尾巴 */
  _cleanTitle(raw) {
    let s = this._s(raw).replace(/\s+/g, " ").trim();
    if (!s) return "";
    s = s.replace(/\s*(最新|更新至|更新到)\s*第?\s*[0-9.]+\s*[話话]?[\s\S]*$/, "");
    s = s.replace(/[_|]\s*(mangabz|漫畫吧|漫畫|漫画).*$/i, "");
    s = s.replace(/\s*[-–—]\s*(mangabz|在線漫畫|在线漫画|漫畫|漫画).*$/i, "");
    s = s.replace(/^(漫畫|漫画)\s*[:：]\s*/, "");
    return s.trim();
  }
  _descOf(raw) {
    let s = this._s(raw);
    s = s.replace(/\[\+\s*(展開|展开)\s*\]/gi, "").replace(/\[-\s*(折疊|折叠)\s*\]/gi, "");
    s = s.replace(/\s+/g, " ").trim();
    return s.length > 600 ? s.slice(0, 600) + "…" : s;
  }

  /* ---------------- 网络与 DOM ---------------- */

  async _get(path, referer) {
    const p = this._s(path);
    const headers = {};
    for (const k in this.siteHeaders) {
      if (Object.prototype.hasOwnProperty.call(this.siteHeaders, k)) headers[k] = this.siteHeaders[k];
    }
    if (referer) headers.Referer = referer;

    // 站内路径：裸域优先，网络层失败 / 5xx 时换 www 再试一次（两域内容一致）
    const bases = /^https?:\/\//i.test(p) ? [""] : [MB_BASE, MB_ALT];
    const errs = [];
    for (let i = 0; i < bases.length; i++) {
      const url = bases[i] ? bases[i] + (p.charAt(0) === "/" ? p : "/" + p) : p;
      let res = null;
      try {
        res = await Network.get(url, headers);
      } catch (e) {
        errs.push(url + "：" + (this._s(e && e.message) || "网络异常"));
        continue;
      }
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status === 404) throw new Error("页面不存在（HTTP 404）：" + url);
      if (status === 403 || status === 429) throw new Error("被站点拦截（HTTP " + status + "）：" + url + "，可稍后重试或更换网络");
      if (status < 200 || status >= 300) {
        errs.push(url + "：HTTP " + status);
        continue;
      }
      const body = this._s(res.body);
      if (!body) {
        errs.push(url + "：响应内容为空");
        continue;
      }
      return body;
    }
    throw new Error("请求失败（" + errs.join("；") + "）");
  }

  /** 打开 HTML 并解析：必然 try / finally { doc.dispose(); } */
  _dom(html, fn) {
    const doc = new HtmlDocument(this._s(html));
    try {
      return fn(doc);
    } finally {
      try { doc.dispose(); } catch (e) { /* 释放失败不掩盖真实错误 */ }
    }
  }

  /** GET + 解析，回调可拿到 (doc, html) */
  async _page(path, fn, referer) {
    const html = await this._get(path, referer);
    return this._dom(html, (doc) => fn(doc, html));
  }

  _meta(doc, key) {
    let list = null;
    try { list = doc.querySelectorAll("meta"); } catch (e) { return ""; }
    if (!list || typeof list.length !== "number") return "";
    for (let i = 0; i < list.length; i++) {
      const name = this._attr(list[i], "property") || this._attr(list[i], "name");
      if (name === key) return this._attr(list[i], "content");
    }
    return "";
  }

  /* ---------------- 参数工具（分类 / 搜索共用） ---------------- */

  _parseParams(str) {
    const out = {};
    const s = this._s(str);
    if (!s) return out;
    const pairs = s.split("&");
    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i];
      if (!pair) continue;
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      let k = pair.slice(0, eq);
      let v = pair.slice(eq + 1);
      try { k = decodeURIComponent(k); } catch (e) { /* 保留原值 */ }
      try { v = decodeURIComponent(v); } catch (e) { /* 保留原值 */ }
      if (k) out[k] = v;
    }
    return out;
  }

  /** options 可能是 null / 字符串 / 数组（含 Dart List 桥接对象），单项格式 "值-显示名" */
  _eachOption(options, fn) {
    if (!options) return;
    let list = [];
    if (typeof options === "string") list = [options];
    else if (options && typeof options.length === "number") {
      for (let i = 0; i < options.length; i++) list.push(options[i]);
    } else return;

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (typeof item !== "string" || !item) continue; // 非字符串一律跳过
      const dash = item.indexOf("-");
      const frag = dash > 0 ? item.slice(0, dash) : item;
      if (frag) fn(frag);
    }
  }

  /** 合并成 {tag, status, sort} 三元参数；非法值回落 0 */
  _listArgs(param, options) {
    const args = { tag: 0, status: 0, sort: 0 };
    const put = (k, v) => {
      if (k !== "tag" && k !== "status" && k !== "sort") return;
      const n = this._num(v, -1);
      if (n >= 0) args[k] = n;
    };
    const direct = this._parseParams(param);
    for (const k in direct) {
      if (Object.prototype.hasOwnProperty.call(direct, k)) put(k, direct[k]);
    }
    this._eachOption(options, (frag) => {
      const parsed = this._parseParams(frag);
      for (const k in parsed) {
        if (Object.prototype.hasOwnProperty.call(parsed, k)) put(k, parsed[k]);
      }
    });
    return args;
  }

  /**
   * 分类列表路径：
   *  - top:true   → /manga-list-p<N>/            （全站热门，站点默认序）
   *  - 其余        → /manga-list-<tag>-<status>-<sort>-p<N>/
   * sort=2 为「最近更新」，与站点「人氣」默认序不同。
   */
  _listUrl(args, page) {
    const p = Math.max(1, this._num(page, 1));
    const a = args || {};
    if (a.top) return "/manga-list" + (p > 1 ? "-p" + p : "-p1") + "/";
    const core = "/manga-list-" + this._num(a.tag, 0) + "-" + this._num(a.status, 0) + "-" + this._num(a.sort, 0);
    return p > 1 ? core + "-p" + p + "/" : core + "/";
  }

  async _listPage(args, page) {
    const p = Math.max(1, this._num(page, 1));
    let body = "";
    try {
      body = await this._get(this._listUrl(args, p));
    } catch (e) {
      // 路径式分页不成立时退回 query 式（两种写法站点都曾用过）
      if (p <= 1) throw e;
      body = await this._get(this._listUrl(args, 1) + "?page=" + p);
    }
    return this._dom(body, (doc) => this._parseList(doc, p));
  }

  /* ---------------- 列表解析 ---------------- */

  /** 作品卡片：任意含 /<id>bz/ 的 <a>，标题优先 title / img.alt */
  _cardOf(a) {
    if (!a) return null;
    const href = this._attr(a, "href");
    const m = href.match(/(\d+)bz(?=[\/?#]|$)/);
    if (!m || !m[1]) return null;
    const id = m[1];

    let img = null;
    try { img = a.querySelector("img"); } catch (e) { img = null; }

    const raw = this._attr(a, "title") || this._attr(img, "alt") || this._text(a);
    const title = this._cleanTitle(raw);
    if (!title) return null;

    let cover = this._attr(img, "data-src") || this._attr(img, "data-original") ||
      this._attr(img, "data-echo") || this._attr(img, "src");
    if (cover && cover.indexOf("data:") === 0) cover = "";

    const latest = (this._text(a).match(/第\s*[0-9.]+\s*[話话]/) || [])[0] || "";

    return new Comic({
      id: id,
      title: title,
      subTitle: latest ? "更新至 " + latest : "",
      cover: this._abs(cover),
      tags: [],
      description: ""
    });
  }

  /** 列表页：先按容器定位，容器不可用时退化为全页 <a> 过滤 */
  _parseList(doc, page) {
    const scopes = [".mh-list", ".manga-list", ".comic-list", ".cate-list", ".list-con", ".list-main", ".box-body", "#manga-list"];
    let nodes = null;
    for (let i = 0; i < scopes.length && !nodes; i++) {
      let got = null;
      try { got = doc.querySelectorAll(scopes[i] + " a"); } catch (e) { got = null; }
      if (!got || typeof got.length !== "number" || !got.length) continue;
      for (let k = 0; k < got.length; k++) {
        if (/\d+bz\//.test(this._attr(got[k], "href"))) { nodes = got; break; }
      }
    }
    if (!nodes) {
      try { nodes = doc.querySelectorAll("a"); } catch (e) { nodes = null; }
    }
    const comics = this._dedupe(this._collect(nodes, (n) => this._cardOf(n)), (c) => c.id);
    return { comics: comics, maxPage: this._maxPageOf(doc, page) };
  }

  /** 末页判定：分页条数字最大值 + 现有的 -pN / ?page=N 兜底；有「下一页」则至少 +1 */
  _maxPageOf(doc, page) {
    const cur = Math.max(1, this._num(page, 1));
    let max = cur;

    let pager = null;
    try { pager = doc.querySelectorAll(".page-pagination a"); } catch (e) { pager = null; }
    let hasNext = false;
    if (pager && typeof pager.length === "number") {
      for (let i = 0; i < pager.length; i++) {
        const t = this._text(pager[i]);
        if (/^\d+$/.test(t)) {
          const n = this._num(t, 0);
          if (n > max) max = n;
        } else if (t === ">" || t.indexOf("下一") >= 0 || t.indexOf("下頁") >= 0) {
          hasNext = true;
        }
      }
    }

    let nodes = null;
    try { nodes = doc.querySelectorAll("a"); } catch (e) { return max; }
    if (!nodes || typeof nodes.length !== "number") return max;
    for (let i = 0; i < nodes.length; i++) {
      const href = this._attr(nodes[i], "href");
      const byPath = this._pathOf(href).match(/-p(\d+)\/?$/);
      const byQuery = href.match(/[?&]page=(\d+)/);
      const n = byPath ? this._num(byPath[1], 0) : (byQuery ? this._num(byQuery[1], 0) : 0);
      if (n > max) max = n;
    }
    if (hasNext) max = Math.max(max, cur + 1);
    return max;
  }

  /* ---------------- 探索页（固定 3 栏） ---------------- */

  explore = [
    {
      // sort=2 为「最近更新」序（站点 latest 通道），分页 -p<N>
      title: "Mangabz·最近更新",
      type: "multiPageComicList",
      load: async (page) => await this._listPage({ tag: 0, status: 0, sort: 2 }, page)
    },
    {
      // /manga-list-p<N>/ 是站点「热门」默认序（不带分类段）
      title: "Mangabz·人氣漫畫",
      type: "multiPageComicList",
      load: async (page) => await this._listPage({ top: true }, page)
    },
    {
      // 首页各推荐位（人氣推薦 / 熱度排行 / 編輯推薦 / 上升最快）汇总，无分页
      title: "Mangabz·首頁推薦",
      type: "multiPageComicList",
      load: async () => await this._page("/", (doc) => {
        let nodes = null;
        try { nodes = doc.querySelectorAll("a"); } catch (e) { nodes = null; }
        const comics = this._dedupe(this._collect(nodes, (n) => this._cardOf(n)), (c) => c.id);
        return { comics: comics.slice(0, 40), maxPage: 1 };
      })
    }
  ];

  /* ---------------- 分类页 ----------------
   * 题材编号（tag）站点未公开，硬编码会指错分类，故面板只放可控的「排序」；
   * 题材由详情页标签链接实时解析（见 loadInfo / onClickTag），点标签即进对应分类。
   */

  category = {
    title: "Mangabz",
    parts: [
      {
        name: "排序",
        type: "fixed",
        categories: [
          { label: "最近更新", target: { page: "category", attributes: { category: "全部", param: "sort=2" } } },
          { label: "默認", target: { page: "category", attributes: { category: "全部", param: "sort=0" } } }
        ]
      }
    ]
  };

  categoryComics = {
    optionList: [
      { label: "進度", options: ["-全部", "status=1-連載中", "status=2-已完結"] }
    ],

    load: async (category, param, options, page) => {
      return await this._listPage(this._listArgs(param, options), page);
    },

    ranking: {
      options: ["sort=2-最近更新", "sort=0-默認", "sort=1-人氣"],
      load: async (option, page) => {
        return await this._listPage(this._listArgs(option, null), page);
      }
    }
  };

  /* ---------------- 搜索 ----------------
   * 站点搜索入口：/search?title=<kw>&page=<n>（当前口径），旧版用过 keyword / q，
   * 逐个试到第一个能解析出页面为止；200 但无卡片视为「无结果」，不再往下试。
   */

  search = {
    load: async (keyword, options, page) => {
      const kw = this._s(keyword).trim();
      if (!kw) return { comics: [], maxPage: 1 };
      const p = Math.max(1, this._num(page, 1));
      const enc = encodeURIComponent(kw);
      const tail = p > 1 ? "&page=" + p : "";
      const cands = [
        "/search?title=" + enc + tail,
        "/search?keyword=" + enc + tail,
        "/search?q=" + enc + tail,
        "/search-" + enc + (p > 1 ? "-p" + p : "") + "/"
      ];

      const errs = [];
      for (let i = 0; i < cands.length; i++) {
        let body = "";
        try {
          body = await this._get(cands[i]);
        } catch (e) {
          errs.push(this._s(e && e.message));
          continue;
        }
        return this._dom(body, (doc) => this._parseList(doc, p));
      }
      throw new Error("Mangabz：搜索入口均不可用（已试 " + cands.length + " 个）。" + errs.join("；"));
    }
  };

  /* ---------------- 详情 / 章节 / 图片 ---------------- */

  comic = {
    idMatch: "mangabz\\.com/\\d+bz",

    link: {
      domains: ["www.mangabz.com", "mangabz.com"],
      linkToId: (url) => {
        const m = this._s(url).match(/(\d+)bz/);
        return m && m[1] ? m[1] : null;
      }
    },

    loadInfo: async (id) => {
      const mid = this._s(id).trim();
      if (!/^\d+$/.test(mid)) throw new Error("Mangabz：作品 ID 无效（" + this._s(id) + "）");

      return await this._page("/" + mid + "bz/", (doc, html) => {
        /** 整页文本，用于抓「作者: / 狀態: / 題材:」这类行内字段 */
        let body = "";
        try { body = this._text(doc.querySelector("body")); } catch (e) { body = ""; }
        if (!body) body = this._s(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

        /* 标题：页面标题区 → og:title → <title> */
        let title = "";
        const titleSel = [".detail-info-title", ".book-title", "h1"];
        for (let i = 0; i < titleSel.length && !title; i++) {
          let el = null;
          try { el = doc.querySelector(titleSel[i]); } catch (e) { el = null; }
          title = this._cleanTitle(this._text(el));
        }
        if (!title) title = this._cleanTitle(this._meta(doc, "og:title"));
        if (!title) {
          const m = this._s(html).match(/<title>([\s\S]*?)<\/title>/i);
          title = m && m[1] ? this._cleanTitle(m[1]) : "";
        }
        if (!title) throw new Error("Mangabz：详情页未解析到标题（页面结构可能已变更）");

        /* 封面：站点把 class 直接挂在 <img> 上（.detail-info-cover 自身就是图片元素），
           所以先按「自身即 img」匹配，再退后代 img，最后退 og:image */
        let cover = "";
        const coverSel = [
          "img.detail-info-cover", ".detail-info-cover img", ".detail-info-cover",
          ".detail-info-pic img", ".book-cover img", ".cover img"
        ];
        for (let i = 0; i < coverSel.length && !cover; i++) {
          let el = null;
          try { el = doc.querySelector(coverSel[i]); } catch (e) { el = null; }
          if (!el) continue;
          cover = this._attr(el, "data-src") || this._attr(el, "data-original") || this._attr(el, "src");
          if (!cover) {
            let inner = null;
            try { inner = el.querySelector("img"); } catch (e) { inner = null; }
            cover = this._attr(inner, "data-src") || this._attr(inner, "data-original") || this._attr(inner, "src");
          }
        }
        if (!cover) cover = this._meta(doc, "og:image");
        if (cover && cover.indexOf("data:") !== 0) cover = this._abs(cover); else cover = "";
        if (cover) this._infoRef = MB_BASE + "/" + mid + "bz/"; // 封面图校验 Referer

        /* 简介 */
        let desc = "";
        const descSel = [".detail-info-content", ".detail-info-about", "#intro-all", ".book-intro", ".detail-desc"];
        for (let i = 0; i < descSel.length && !desc; i++) {
          let el = null;
          try { el = doc.querySelector(descSel[i]); } catch (e) { el = null; }
          desc = this._descOf(this._text(el));
        }
        if (!desc) desc = this._descOf(this._meta(doc, "description"));

        /* 作者 / 状态 / 题材：优先结构化 .detail-info-tip（作者、状态、题材三行），
           取不到再退回整页正则（老版页面把三者排成一行纯文本）。 */
        const tags = {};
        const tips = [];
        const pushTips = (sel) => {
          let n = null;
          try { n = doc.querySelectorAll(sel); } catch (e) { n = null; }
          if (!n || typeof n.length !== "number") return;
          for (let i = 0; i < n.length; i++) tips.push(n[i]);
        };
        pushTips(".detail-info-tip span");
        pushTips(".detail-info-tip p");
        pushTips(".detail-info-tip li");

        let author = "";
        let status = "";
        let tipGenres = "";
        for (let i = 0; i < tips.length; i++) {
          const line = this._text(tips[i]);
          if (!line) continue;
          let cut = line.indexOf("：");
          if (cut < 0) cut = line.indexOf(":");
          if (cut <= 0) continue;
          const key = line.slice(0, cut);
          const val = line.slice(cut + 1).replace(/\s+/g, " ").trim();
          if (!val) continue;
          if (/作/.test(key)) author = val;
          else if (/[狀状]/.test(key)) status = val;
          else if (/[題题]/.test(key)) tipGenres = val;
        }

        if (!author) {
          const am = body.match(/(?:作\s*者|作者)\s*[:：]\s*([\s\S]{1,80}?)(?=\s*(?:狀\s*態|狀態|状\s*态|題\s*材|题材|評\s*分|评分|地\s*区|地区|$))/);
          author = am && am[1] ? this._s(am[1]).replace(/\s+/g, " ").trim() : "";
        }
        if (author) tags["作者"] = [author];

        if (!status) {
          const sm = body.match(/(?:狀\s*態|狀態|状\s*态)\s*[:：]\s*([^\s，,。]{1,8})/);
          status = sm && sm[1] ? sm[1] : "";
        }
        if (status) tags["狀態"] = [status];

        /* 全页 <a> 只取一次：题材链接反查编号 + 章节链接兜底，两步共用 */
        let anchors = null;
        try { anchors = doc.querySelectorAll("a"); } catch (e) { anchors = null; }
        const aCount = anchors && typeof anchors.length === "number" ? anchors.length : 0;

        /* 章节容器：站点把章节放进 #chapterlistload（官方扩展取它的直接子元素）；
           容器缺失时只走全页兜底（老版本 / 镜像差异）。 */
        let boxNodes = null;
        try { boxNodes = doc.querySelectorAll("#chapterlistload"); } catch (e) { boxNodes = null; }
        const hasBox = !!(boxNodes && typeof boxNodes.length === "number" && boxNodes.length);

        /* 题材：靠 /manga-list-<tag>- 链接反查，编号实时记录，供 onClickTag 用 */
        const genres = [];
        for (let i = 0; i < aCount; i++) {
          const href = this._attr(anchors[i], "href");
          const tm = href.match(/manga-list-(\d+)-/);
          if (!tm) continue;
          const label = this._text(anchors[i]);
          if (!label || label.length > 12) continue;
          this._tagMap[label] = tm[1];
          if (genres.indexOf(label) < 0) genres.push(label);
        }
        // 结构化「題材：A,B,C」拆开并入，链接反查不到的题材也不丢
        if (tipGenres) {
          const parts = tipGenres.replace(/[、,，|]/g, " ").split(/\s+/);
          for (let i = 0; i < parts.length; i++) {
            const g = parts[i].trim();
            if (g && g.length <= 12 && genres.indexOf(g) < 0) genres.push(g);
          }
        }
        if (genres.length) tags["題材"] = genres;

        const scoreM = body.match(/(\d+(?:\.\d+)?)\s*分/);
        if (scoreM) tags["評分"] = [scoreM[1]];

        /* 日期：优先「YYYY-MM-DD」，兜底年份 */
        let updateTime = "";
        const dm = body.match(/(\d{4}-\d{2}-\d{2})/);
        if (dm) updateTime = dm[1];

        /* 章节：容器（#chapterlistload 等）直接子 <a> → 容器内 <a> → <li> → 全页兜底，
           逐组尝试，任一组解析出章节即采用；href 为占位符时再试 data-* / onclick / 内嵌链接 */
        const eps = [];
        const seenEp = {};
        const groups = hasBox ? this._epGroups(doc) : [{ sel: "a（全页）", nodes: anchors }];
        let epSource = "";
        let firstNode = null;
        let firstCount = 0;

        for (let g = 0; g < groups.length && !eps.length; g++) {
          const nodes = groups[g].nodes;
          const cnt = nodes && typeof nodes.length === "number" ? nodes.length : 0;
          if (cnt && !firstNode) {
            firstNode = nodes[0];
            firstCount = cnt;
            epSource = groups[g].sel;
          }
          for (let i = 0; i < cnt; i++) {
            const id = this._epId(nodes[i]);
            if (!id || seenEp[id]) continue;
            const name = this._epName(nodes[i]);
            if (!name) continue;
            seenEp[id] = 1;
            eps.push({ id: id, name: name });
            // 章节名自带页数「第1話（12P）」，记下来给图片接口算批数（页面无 IMAGE_COUNT 时兜底）
            const pm = name.match(/[（(]\s*(\d+)\s*P\s*[）)]/i);
            if (pm && pm[1]) this._epPages[id] = this._num(pm[1], 0);
          }
          if (eps.length) epSource = groups[g].sel;
        }

        if (!eps.length) {
          // 所有候选都解析不出章节 → 把首条节点的真实结构打进报错，便于一步定位
          throw new Error(
            "Mangabz：章节页解析为空（" + (epSource || "无可用容器") + " 有 " + firstCount +
            " 个候选节点）。首条 " + this._nodeBrief(firstNode) +
            "；已尝试 href、data-href/data-url/data-cid、onclick 与全页兜底，章节链接格式可能已变更"
          );
        }

        const uniq = eps;
        if (uniq.length > 1 && this._num(uniq[0].id, 0) > this._num(uniq[uniq.length - 1].id, 0)) {
          uniq.reverse(); // 站点倒序 → 反转成正序
        }

        // 纯数字 key 会被 JS 按数值重排，加 "c_" 前缀锁序，loadEp 里剥掉
        const chapters = {};
        for (let i = 0; i < uniq.length; i++) chapters["c_" + uniq[i].id] = uniq[i].name;

        return new ComicDetails({
          title: title,
          subTitle: this._join([author, status], " · "),
          cover: cover,
          tags: tags,
          chapters: uniq.length ? chapters : null,
          description: desc,
          updateTime: updateTime,
          url: MB_BASE + "/" + mid + "bz/"
        });
      });
    },

    loadEp: async (comicId, epId) => {
      let cid = this._s(epId).trim();
      if (cid.indexOf("c_") === 0) cid = cid.slice(2);
      if (!/^\d+$/.test(cid)) throw new Error("Mangabz：章节 ID 无效（" + this._s(epId) + "），请从详情页重新打开");

      const pageUrl = MB_BASE + "/m" + cid + "/";
      const html = await this._get(pageUrl);
      const ctx = this._readCtx(html, cid);

      // 页面若已内联图片，作为接口失败时的兜底
      const inline = this._dom(html, (doc) => this._inlineImages(doc));
      const images = await this._images(ctx, pageUrl, inline);

      this._imgRef = pageUrl; // 图床校验 Referer，必须回传章节页
      return { images: images };
    },

    /** 图床 image.mangabz.com 只认章节页 Referer */
    onImageLoad: (url) => ({
      url: url,
      headers: { "User-Agent": MB_UA, Accept: "image/*,*/*;q=0.8", Referer: this._imgRef || MB_BASE + "/" }
    }),

    onThumbnailLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": MB_UA,
        Accept: "image/*,*/*;q=0.8",
        // 图床校验同站 Referer：详情页优先，其次站点首页
        Referer: this._infoRef || MB_BASE + "/"
      }
    }),

    /** 题材标签：优先跳站内分类（编号由详情页解析所得），否则退化为搜索 */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      if (!t) return null;
      const tagId = this._tagMap[t];
      if (tagId) return { page: "category", attributes: { category: t, param: "tag=" + tagId } };
      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /* ---------------- 章节页参数 & 图片接口 ---------------- */

  /**
   * 从章节页读 CID / MID / VIEWSIGN(_DT) / IMAGE_COUNT。
   * 现行站点不再需要签名参数，这些值只在「旧口径」兜底时用；
   * 页数优先取页面变量，缺失则用详情页章节名里的「（12P）」。
   */
  _readCtx(html, cid) {
    const h = this._s(html);
    const id = this._s(cid);
    const pick = (re) => {
      const m = h.match(re);
      return m && m[1] !== undefined ? m[1] : "";
    };
    const pageCid = pick(/(?:var|let|const)\s+\w*CID\s*=\s*["']?(\d+)/i);
    const count = this._num(pick(/(?:var|let|const)\s+\w*(?:IMAGE_COUNT|TOTAL_PAGE|PAGE_COUNT)\s*=\s*["']?(\d+)/i), 0);
    return {
      cid: pageCid || id,
      mid: pick(/(?:var|let|const)\s+\w*MID\s*=\s*["']?(\d+)/i),
      dt: pick(/(?:var|let|const)\s+\w*VIEWSIGN_DT\s*=\s*["']([^"']*)["']/i),
      sign: pick(/(?:var|let|const)\s+\w*VIEWSIGN\s*=\s*["']([^"']*)["']/i),
      count: count || this._num(this._epPages[id], 0)
    };
  }

  /** 页面里若已内联正文图（旧版或渲染后快照），取来兜底 */
  _inlineImages(doc) {
    let nodes = null;
    try { nodes = doc.querySelectorAll("img"); } catch (e) { return []; }
    if (!nodes || typeof nodes.length !== "number") return [];
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const src = this._attr(nodes[i], "data-src") || this._attr(nodes[i], "data-original") ||
        this._attr(nodes[i], "src");
      if (!src || src.indexOf("data:") === 0) continue;
      const abs = this._abs(src);
      if (abs.indexOf("mangabz") < 0) continue;   // 排掉广告与站点图标
      if (!/\.(jpg|jpeg|png|webp)/i.test(abs)) continue;
      if (out.indexOf(abs) < 0) out.push(abs);
    }
    return out;
  }

  /**
   * 分批取图。接口的 page 是**起始页号**，一次返回 2 页（缓存就绪时 15 页），
   * 所以按「返回数量」推进游标，每页只保留一次，最后按页号升序输出。
   * 页数未知时以空批为终点，上限 MB_IMG_MAX。
   */
  async _images(ctx, referer, inline) {
    const first = await this._chunk(ctx, 1, referer);
    if (!first.length) {
      if (inline.length) return inline;
      throw new Error(
        "Mangabz：图片接口第 1 批未返回地址（章节 " + ctx.cid + "，页数标记 " +
        (ctx.count || "未知") + "，Referer " + referer + "）。" +
        "通常表示该话需登录、已下架，或接口路径变更。" +
        (this._chunkWhy ? "诊断：" + this._chunkWhy : "")
      );
    }

    let limit = ctx.count > 0 ? Math.min(this._num(ctx.count, 0), MB_IMG_MAX) : MB_IMG_MAX;
    const pageMap = {};
    for (let i = 0; i < first.length; i++) pageMap[i + 1] = first[i];

    // 每批至少返回 first.length 页，按该步长占位，避免并发重复请求相邻页
    const step = Math.max(1, first.length);
    let cursor = first.length + 1;

    const pull = async () => {
      while (true) {
        while (cursor <= limit && pageMap[cursor]) cursor++;
        if (cursor > limit) return;
        const start = cursor;
        cursor = start + step; // 先占一段，避免并发撞同一批
        let arr = [];
        try {
          arr = await this._chunk(ctx, start, referer);
        } catch (e) {
          arr = [];
        }
        if (!arr.length) {
          if (start <= limit) limit = start - 1; // 到末页，收口
          continue;
        }
        for (let i = 0; i < arr.length; i++) {
          const pg = start + i;
          if (pg > MB_IMG_MAX) break;
          if (!pageMap[pg]) pageMap[pg] = arr[i];
        }
        if (start + arr.length > cursor) cursor = start + arr.length;
      }
    };

    const workers = [];
    const n = Math.min(MB_IMG_CONC, Math.max(0, limit - first.length));
    for (let i = 0; i < n; i++) workers.push(pull());
    if (workers.length) await Promise.all(workers);

    const out = [];
    const seen = {};
    for (let p = 1; p <= MB_IMG_MAX; p++) {
      const u = this._s(pageMap[p]);
      if (!u || seen[u]) continue;
      seen[u] = 1;
      out.push(u);
    }
    return out.length ? out : inline;
  }

  /** 单批请求：站点现口径挂在章节路径下（只带 cid+page），失败再退旧口径（根路径+签名）  */
  async _chunk(ctx, page, referer) {
    const cid = this._s(ctx.cid);
    const n = Math.max(1, this._num(page, 1));
    const headers = { "User-Agent": MB_UA, Accept: "*/*", Referer: referer };

    // 现行接口：/m<章节id>/chapterimage.ashx?cid=<章节id>&page=<页码>
    const primary = MB_BASE + "/m" + cid + "/chapterimage.ashx?cid=" + cid + "&page=" + n;
    // 旧口径：根路径 + 签名参数（个别镜像/缓存层仍在用，作兜底）
    const legacy = MB_BASE + "/chapterimage.ashx?cid=" + cid + "&page=" + n +
      "&key=&_cid=" + cid + "&_mid=" + this._s(ctx.mid) +
      "&_dt=" + encodeURIComponent(this._s(ctx.dt)) +
      "&_sign=" + encodeURIComponent(this._s(ctx.sign));

    const urls = [primary, legacy];
    const tried = [];
    for (let i = 0; i < urls.length; i++) {
      let res = null;
      try {
        res = await Network.get(urls[i], headers);
      } catch (e) {
        tried.push("网络异常（" + (this._s(e && e.message) || "未知") + "）：" + urls[i]);
        continue;
      }
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status === 404) {
        // 主口径 404 时给旧口径一次机会；都 404 才认定为越界（该话结束）
        if (i === urls.length - 1) return [];
        tried.push("HTTP 404：" + urls[i]);
        continue;
      }
      if (status === 403 || status === 429) {
        throw new Error("Mangabz：图片接口被拦截（HTTP " + status + "，page=" + n + "）：" + urls[i]);
      }
      if (status < 200 || status >= 300) {
        tried.push("HTTP " + status + "：" + urls[i]);
        continue;
      }
      const body = this._s(res.body);
      const out = this._unpack(body, ctx);
      if (out.length) return out;
      if (n > 1) return []; // 后续页为空 = 该话结束
      tried.push("HTTP 200 但解包为空（响应 " + body.length + " 字，开头：" + body.slice(0, 120) + "）：" + urls[i]);
    }
    // 第一批解析不出地址时不直接抛：交给上层判断能否用页面内联图兜底，诊断信息留在 _chunkWhy
    this._chunkWhy = tried.join("；");
    return [];
  }

  /* ---------------- chapterimage 响应解包 ----------------
   * 站点会按需返回四种形态，这里统一归一成 URL 数组：
   *   ① JSON 数组 ["https://....jpg", ...]
   *   ② eval(function(p,a,c,k,e,d){...}(...)) 打包脚本（内含 pix + pvalue + 后缀）
   *   ③ 竖线文件名表 1_8a2b|2_9c3d|（需用 MID/CID 拼 image.mangabz.com/2/<mid>/<cid>/）
   *   ④ 其它纯 URL 文本
   */

  _unpack(text, ctx) {
    const raw = this._s(text).trim();
    if (!raw) return [];

    // ① 直接 JSON 数组
    const direct = this._fromJson(raw);
    if (direct.length) return direct;

    // ② 打包脚本 → 解包后静态求值
    let src = raw;
    if (raw.indexOf("eval(") >= 0 || /function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*d\s*\)/.test(raw)) {
      const code = this._unpackPacker(raw);
      if (code) src = code;
    }
    const fromCode = this._fromCode(src, ctx);
    if (fromCode.length) return fromCode;

    // ③ 竖线文件名表
    const piped = this._fromPipe(src, ctx);
    if (piped.length) return piped;

    // ④ 纯 URL
    return this._urlsOf(src);
  }

  _fromJson(raw) {
    let v = null;
    try { v = JSON.parse(raw); } catch (e) { v = null; }
    if (!v || typeof v.length !== "number") return [];

    const out = [];
    for (let i = 0; i < v.length; i++) {
      const item = v[i];
      if (typeof item !== "string") continue;
      const s = item.trim();
      if (!s) continue;
      if (/^https?:\/\//i.test(s)) {
        if (out.indexOf(s) < 0) out.push(s);
      }
    }
    return out;
  }

  /** 解包后的源码里找 pix / 数组 / 后缀，拼出直链 */
  _fromCode(src, ctx) {
    const s = this._s(src);
    if (!s) return [];

    const pixM = s.match(/(?:var\s+)?\w*pix\w*\s*=\s*["']([^"']+)["']/i);
    const pix = pixM && pixM[1] ? pixM[1].trim() : "";

    // 没有 pix 声明时，源码里可能直接给绝对地址（改版后的形态）
    const abs = this._urlsOf(s);
    if (abs.length && !pix) return abs;

    // 数组变量：优先具名（pvalue / imgArray / images），退化到最后一个数组字面量
    let arrRaw = "";
    const named = s.match(/(?:pvalue|pvalues|imgArray|imgs|images|arr|list)\s*=\s*\[([\s\S]*?)\]/i);
    if (named) arrRaw = named[1];
    if (!arrRaw) {
      let last = null;
      const re = /=\s*\[([\s\S]*?)\]/g;
      let m = re.exec(s);
      while (m) { last = m; m = re.exec(s); }
      if (last) arrRaw = last[1];
    }
    if (!arrRaw) return abs.length ? abs : [];

    // 后缀：pvalue[i] = pix + pvalue[i] + '?cid=..&key=..'
    let suffix = "";
    const loop = s.match(/\[\s*i\s*\]\s*=\s*([^;\r\n]+)/i);
    if (loop && loop[1]) {
      const lit = loop[1].match(/['"]([^'"]*)['"]/);
      if (lit && lit[1].charAt(0) === "?") suffix = lit[1];
    }

    const pre = pix.replace(/\/+$/, "");
    const items = this._stringItems(arrRaw);
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let u = "";
      if (/^https?:\/\//i.test(it)) u = it;
      else if (pre) u = pre + "/" + it.replace(/^\/+/, "") + suffix;
      else if (it.indexOf("/") === 0 && ctx && ctx.mid && ctx.cid) {
        u = MB_IMG + "/2/" + ctx.mid + "/" + ctx.cid + it + suffix;
      }
      if (!u) continue;
      if (out.indexOf(u) < 0) out.push(u);
    }
    return out.length ? out : abs;
  }

  /** 从数组字面量内部抠出字符串项 */
  _stringItems(raw) {
    const out = [];
    const re = /["']([^"']*)["']/g;
    let m = re.exec(raw);
    while (m) {
      if (m[1]) out.push(m[1]);
      m = re.exec(raw);
    }
    return out;
  }

  /** 竖线文件名表：1_8a2b|2_9c3d| → image.mangabz.com/2/<mid>/<cid>/<frag>.jpg */
  _fromPipe(src, ctx) {
    const s = this._s(src);
    if (s.indexOf("|") < 0 || !ctx || !ctx.mid || !ctx.cid) return [];
    const base = MB_IMG + "/2/" + ctx.mid + "/" + ctx.cid;
    const out = [];
    const parts = s.split("|");
    for (let i = 0; i < parts.length; i++) {
      const m = parts[i].trim().match(/^(\d+)_([0-9A-Za-z]+)$/);
      if (!m) continue;
      const u = base + "/" + m[1] + "_" + m[2] + ".jpg";
      if (out.indexOf(u) < 0) out.push(u);
    }
    return out;
  }

  _urlsOf(src) {
    const s = this._s(src);
    if (!s) return [];
    const out = [];
    const re = /https?:\/\/[^\s"'\\<>()\[\]]+\.(?:jpg|jpeg|png|webp|gif)/gi;
    let m = re.exec(s);
    while (m) {
      if (out.indexOf(m[0]) < 0) out.push(m[0]);
      m = re.exec(s);
    }
    return out;
  }

  /* ---------------- Dean Edwards packer 解包（纯 JS，不调 eval） ---------------- */

  _unpackPacker(text) {
    const src = this._s(text);
    const at = src.indexOf("}(");          // 参数列表起点
    const sp = src.lastIndexOf(".split("); // 字典字符串终点
    if (at < 0 || sp < 0) return "";

    // 字典串：.split( 前的那个引号是结束引号，反推出起始引号（字典里不会出现同类引号）
    let i = sp - 1;
    while (i >= 0 && /\s/.test(src.charAt(i))) i--;
    const q = src.charAt(i);
    if (q !== "'" && q !== '"') return "";
    const dictEnd = i;
    let dictStart = -1;
    for (let j = dictEnd - 1; j >= 0; j--) {
      if (src.charAt(j) === q && src.charAt(j - 1) !== "\\") { dictStart = j; break; }
    }
    if (dictStart < 0) return "";

    // 再往回的两个整数：...( 'body' , a , c , 'dict' )
    let k = dictStart - 1;
    const numBack = () => {
      while (k >= 0 && /\s/.test(src.charAt(k))) k--;
      if (src.charAt(k) === ",") k--;
      while (k >= 0 && /\s/.test(src.charAt(k))) k--;
      const end = k + 1;
      while (k >= 0 && /\d/.test(src.charAt(k))) k--;
      const s = src.slice(k + 1, end);
      return s ? parseInt(s, 10) : NaN;
    };
    const count = numBack();
    const base = numBack();
    if (isNaN(count) || isNaN(base) || !count) return "";

    // 压缩体：} 之后的字面量，闭合引号落在第一个整数之前的逗号前面。
    // 这里整段切片而不是逐字符读，压缩体内部出现未转义引号也不会截断。
    let ps = at + 2;
    while (ps < src.length && /\s/.test(src.charAt(ps))) ps++;
    const pq = src.charAt(ps);
    if (pq !== "'" && pq !== '"') return "";

    let pe = k;
    while (pe >= 0 && /\s/.test(src.charAt(pe))) pe--;
    if (src.charAt(pe) === ",") pe--;
    while (pe >= 0 && /\s/.test(src.charAt(pe))) pe--;
    if (src.charAt(pe) !== pq) return "";

    const dict = this._unescape(src.slice(dictStart + 1, dictEnd)).split("|");

    // e(n)：base 进制、>35 走 charCode+29，等价于 packer 的递归实现
    const enc = (n) => {
      let out = "";
      let x = n;
      while (true) {
        const r = x % base;
        out = (r > 35 ? String.fromCharCode(r + 29) : r.toString(36)) + out;
        if (x < base) break;
        x = Math.floor(x / base);
      }
      return out;
    };

    const table = {};
    for (let n = count - 1; n >= 0; n--) {
      const token = enc(n);
      const word = dict[n];
      table[token] = word === undefined || word === "" ? token : word;
    }

    const body = this._unescape(src.slice(ps + 1, pe));
    return body.replace(/\b\w+\b/g, (w) => (table[w] !== undefined ? table[w] : w));
  }

  /** 处理 JS 字符串里的反斜杠转义 */
  _unescape(s) {
    const src = this._s(s);
    let out = "";
    for (let i = 0; i < src.length; i++) {
      const c = src.charAt(i);
      if (c !== "\\") { out += c; continue; }
      const n = src.charAt(i + 1);
      if (n === "n") out += "\n";
      else if (n === "r") out += "\r";
      else if (n === "t") out += "\t";
      else if (n === "u" && /^[0-9a-f]{4}$/i.test(src.substr(i + 2, 4))) {
        out += String.fromCharCode(parseInt(src.substr(i + 2, 4), 16));
        i += 4;
      } else if (n === "\\") out += "\\";
      else out += n;
      i++;
    }
    return out;
  }
}
