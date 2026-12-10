/**
 * 图库漫画 · Venera 漫画源 v1.1.0
 * 站点：https://www.tuku.cc/ （ASP.NET + Cloudflare，全站服务端渲染，无需执行 JS）
 *
 * 要点：
 *  1. 章节图为 <img class="no-drag lazy" data-original="..."> 懒加载直链，
 *     URL 带 cid / key / type 签名参数，原样透传（不做整体 encode）。
 *  2. image*.tuku.cc 图床**强校验 Referer**（非 tuku.cc 域名 403），
 *     故 onImageLoad / onThumbnailLoad 统一补 Referer；HTML 页面本身不校验。
 *  3. 分页是路径式而非 query：/comics[-region][-tag][-status][-order][-pN]/，
 *     片段顺序固定 region → tag → status → order。
 *  4. 页码条只显示 10 个滑动窗口，不能当总页数：本页不满 perPage 即末页，
 *     否则以 .next 箭头判断是否还有下一页。
 *  5. 搜索 /search?title=<编码>&page=N 每页 21 条；无匹配时站点回退返回全站内容，
 *     源端无法识别空态。
 *  6. 详情页章节实测「旧 → 新」，仍做顺序探测，倒序时自动反转。
 *  7. 无付费章节、无章节锁；登录是页面内浮层，接口 POST /login.ashx 返回 JSON。
 */

const TK_BASE = "https://www.tuku.cc";
const TK_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/* 题材 → 站内 tag 编号（/comics-tag{N}/，共 35 项） */
const TK_TAGS = [
  ["热血", 1], ["恋爱", 2], ["校园", 3], ["百合", 4], ["彩虹", 5], ["冒险", 6], ["伪娘", 7],
  ["职场", 8], ["后宫", 9], ["治愈", 10], ["格斗", 11], ["科幻", 12], ["励志", 13], ["生活", 14],
  ["战争", 15], ["悬疑", 16], ["推理", 17], ["搞笑", 18], ["奇幻", 19], ["魔法", 20], ["恐怖", 21],
  ["神鬼", 22], ["萌系", 23], ["历史", 24], ["魔幻", 25], ["玄幻", 26], ["美食", 27], ["同人", 28],
  ["运动", 29], ["绅士", 30], ["古风", 31], ["动作", 32], ["都市", 33], ["异世界", 34], ["限制级", 35]
];
/* 地区编号（/comics-region{N}/） */
const TK_REGIONS = [["港台", 1], ["日本", 2], ["韩国", 3], ["大陆", 4], ["欧美", 5]];
/* 进度编号（/comics-status{N}/） */
const TK_STATUS = [["连载中", 1], ["已完结", 2]];

/* 列表每页条数（分类页 24，搜索页 21） */
const TK_PER_PAGE = 24;
const TK_PER_PAGE_SEARCH = 21;

class TukuSource extends ComicSource {
  name = "图库漫画";
  key = "tuku";
  version = "1.1.0";
  minAppVersion = "1.16.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/tuku.js";

  baseUrl = TK_BASE;

  headers = {
    "User-Agent": TK_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: TK_BASE + "/"
  };

  /* ---------------- 安全取值（桥接值可能是 Map / List / null，禁止直接调方法） ---------------- */

  _s(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    try { return String(v); } catch (e) { return ""; }
  }
  /** 安全读取节点文本 */
  _text(el) {
    if (!el) return "";
    let raw;
    try { raw = el.text; } catch (e) { return ""; }
    return this._s(raw).replace(/\s+/g, " ").trim();
  }
  /** 安全读取节点属性（Venera 用 el.attributes 而非 getAttribute） */
  _attr(el, name) {
    if (!el) return "";
    let attrs;
    try { attrs = el.attributes; } catch (e) { return ""; }
    if (!attrs || typeof attrs !== "object") return "";
    const v = attrs[name];
    return v === undefined || v === null ? "" : this._s(v);
  }
  /** 相对路径 → 绝对 URL；"../assets/..." 这类静态资源返回 "" */
  _abs(href) {
    const h = this._s(href).trim();
    if (!h) return "";
    if (h.indexOf("assets/images") >= 0) return "";
    if (/^https?:\/\//i.test(h)) return h;
    if (h.indexOf("//") === 0) return "https:" + h;
    return this.baseUrl + (h.charAt(0) === "/" ? h : "/" + h.replace(/^(\.\.\/)+/, ""));
  }
  /** 路径里的中文做百分号编码，查询串（cid/key/type）保持原样 */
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
  _mangaId(href) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(/\/manga-(\d+)/);
    return m && m[1] ? m[1] : "";
  }
  _chapterId(href) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(/\/chapter(\d+)/);
    return m && m[1] ? m[1] : "";
  }
  /**
   * 收集节点内所有 <a> 的 href / 文本 / title。
   * 站点对同一语义的链接用了不同 class（card-item-title / text-black title / new-text…），
   * 故按 href 正则匹配比按 class 匹配更稳。
   */
  _links(el) {
    const out = [];
    if (!el) return out;
    let nodes = null;
    try { nodes = el.querySelectorAll("a"); } catch (e) { return out; }
    if (!nodes || typeof nodes.length !== "number") return out;
    for (let i = 0; i < nodes.length; i++) {
      out.push({ href: this._attr(nodes[i], "href"), title: this._attr(nodes[i], "title"), text: this._text(nodes[i]) });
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
  /** 节点集合 → 去重文本数组 */
  _texts(nodes) {
    const out = [];
    if (!nodes || typeof nodes.length !== "number") return out;
    for (let i = 0; i < nodes.length; i++) {
      const t = this._text(nodes[i]);
      if (t && out.indexOf(t) < 0) out.push(t);
    }
    return out;
  }
  /** 把 "海贼王 第1201话" 里的作品名前缀去掉 */
  _stripComicName(text, comicTitle) {
    let t = this._s(text).replace(/\s+/g, " ").trim();
    const name = this._s(comicTitle).replace(/\s+/g, " ").trim();
    if (!t) return "";
    if (name && t.indexOf(name) === 0) t = t.slice(name.length).trim();
    return t;
  }

  /* ---------------- 网络与 DOM ---------------- */

  async _get(path) {
    const p = this._s(path);
    const url = /^https?:\/\//i.test(p) ? p : this.baseUrl + (p.charAt(0) === "/" ? p : "/" + p);
    const res = await Network.get(url, this.headers);
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status === 404) throw new Error("页面不存在（HTTP 404）：" + url);
    if (status < 200 || status >= 300) throw new Error("请求失败（HTTP " + status + "）：" + url);
    const body = this._s(res && res.body);
    if (!body) throw new Error("响应内容为空：" + url);
    return body;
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

  /** GET + 解析（_dom 的请求侧包装） */
  async _page(path, fn) { return this._dom(await this._get(path), fn); }

  /** 逐节点解析并吞掉单条异常，避免一个坏卡片拖垮整页 */
  _collect(nodes, parseOne) {
    const out = [];
    if (!nodes || typeof nodes.length !== "number") return out;
    for (let i = 0; i < nodes.length; i++) {
      let comic = null;
      try { comic = parseOne(nodes[i]); } catch (e) { comic = null; }
      if (comic) out.push(comic);
    }
    return out;
  }
  /** 按 id 去重（同一卡片通常有两个指向同一作品的锚点） */
  _dedupe(list) {
    const out = [];
    const seen = {};
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (!c || !c.id || seen[c.id]) continue;
      seen[c.id] = true;
      out.push(c);
    }
    return out;
  }
  /** 卡片选择器 → 去重后的 Comic 数组 */
  _cards(doc, selector) {
    return this._dedupe(this._collect(doc.querySelectorAll(selector), (n) => this._parseCard(n)));
  }

  /** 本页不满 perPage 即末页；否则看 .next 箭头 */
  _pageMax(doc, items, page, perPage) {
    const p = Math.max(1, Number(page) || 1);
    const n = items && typeof items.length === "number" ? items.length : 0;
    if (n < perPage) return p;
    let next = null;
    try { next = doc ? doc.querySelectorAll(".next a") : null; } catch (e) { next = null; }
    if (next && typeof next.length === "number" && next.length > 0) return p + 1;
    return p;
  }

  /* ---------------- 参数工具（分类 / 搜索共用） ---------------- */

  /** "tag=1&region=2" → {tag:"1", region:"2"}，非法编码保持原值 */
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

  /** 对象 → 查询串（跳过空值，统一编码） */
  _query(params) {
    const parts = [];
    for (const k in params) {
      if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
      const v = params[k];
      if (v === undefined || v === null) continue;
      const sv = this._s(v);
      if (!sv) continue;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(sv));
    }
    return parts.length ? "?" + parts.join("&") : "";
  }

  /** 合并筛选项：options 可能是 null / 字符串 / 数组，单项 "值-显示名" 只取 "值" 段 */
  _applyOptions(params, options) {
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
      if (!frag) continue;
      const parsed = this._parseParams(frag);
      for (const k in parsed) {
        if (Object.prototype.hasOwnProperty.call(parsed, k)) params[k] = parsed[k];
      }
    }
  }

  /** 纯数字片段（拼路径前必须收口，避免把任意字符串塞进 URL） */
  _numOf(v) {
    const s = this._s(v).trim();
    return /^\d+$/.test(s) ? s : "";
  }

  /** /comics[-region][-tag][-status][-order][-pN]/ */
  _listPath(params, page) {
    const p = Math.max(1, Number(page) || 1);
    const seg = [];
    const region = this._numOf(params && params.region);
    const tag = this._numOf(params && params.tag);
    const status = this._numOf(params && params.status);
    const order = this._numOf(params && params.order);
    if (region) seg.push("region" + region);
    if (tag) seg.push("tag" + tag);
    if (status) seg.push("status" + status);
    if (order && order !== "0") seg.push("order" + order);
    let path = seg.length ? "/comics-" + seg.join("-") : "/comics";
    if (p > 1) path += "-p" + p;
    return path + "/";
  }

  /** 封面候选：data-original → data-src → src */
  _coverOf(el) {
    const img = el ? el.querySelector("img") : null;
    return this._attr(img, "data-original") || this._attr(img, "data-src") || this._attr(img, "src");
  }

  /* ---------------- 列表解析器 ---------------- */

  /**
   * 通用网格卡片（更新页 / 分类页 / 搜索页共用）：
   *   a.swiper-card-item-img[href=/manga-N/] > img · a.card-item-title（搜索页 a.text-black.title）
   *   p.card-item-chapter 更新时间 · a.new-text | a.card-item-chapter 最新章节 · .tag 题材
   */
  _parseCard(el) {
    if (!el) return null;
    const links = this._links(el);

    let id = "";
    let titleFromLink = "";
    let chapterName = "";
    let chapterTitle = "";
    for (let i = 0; i < links.length; i++) {
      const l = links[i];
      if (!id && this._mangaId(l.href)) {
        id = this._mangaId(l.href);
        titleFromLink = l.title || l.text;
        continue;
      }
      if (!chapterName && this._chapterId(l.href)) {
        chapterName = this._s(l.text);
        chapterTitle = this._s(l.title);
      }
    }
    if (!id) return null;

    const titleEl = el.querySelector("a.card-item-title") || el.querySelector("a.title");
    const title = this._text(titleEl) || this._attr(titleEl, "title") || titleFromLink;
    if (!title) return null;

    const updateText = this._text(el.querySelector("p.card-item-chapter"));
    const chapText = chapterName || this._stripComicName(chapterTitle, title);

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([chapText, updateText], " · "),
      cover: this._abs(this._coverOf(el)),
      tags: this._texts(el.querySelectorAll(".tag")),
      description: ""
    });
  }

  /** 排行榜卡片（/rank/）：p.rank · a.card-item-title · img · p 作者 · p.multi-ellipsis · .top-card-tag .tag */
  _parseRankCard(el) {
    if (!el) return null;
    const links = this._links(el);

    let id = "";
    let title = "";
    for (let i = 0; i < links.length; i++) {
      const mid = this._mangaId(links[i].href);
      if (mid) {
        id = mid;
        title = this._s(links[i].text) || this._s(links[i].title);
        if (title) break;
      }
    }
    if (!id) return null;

    const titleEl = el.querySelector("a.card-item-title");
    if (titleEl) title = this._text(titleEl) || this._attr(titleEl, "title") || title;
    if (!title) return null;

    const rank = this._text(el.querySelector(".rank"));
    const author = this._text(el.querySelector("p a"));

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([rank ? "第 " + rank + " 名" : "", author ? "作者：" + author : ""], " · "),
      cover: this._abs(this._coverOf(el)),
      tags: this._texts(el.querySelectorAll(".top-card-tag .tag")),
      description: this._text(el.querySelector("p.multi-ellipsis"))
    });
  }

  /* ---------------- 探索页（固定 3 栏） ---------------- */

  explore = [
    {
      // 最近更新：/update/（实测单页渲染 8 天、约 827 部，无分页）
      title: "图库漫画·最近更新",
      type: "multiPageComicList",
      load: async () => await this._page("/update/", (doc) => ({
        comics: this._cards(doc, ".swiper-card-item"),
        maxPage: 1
      }))
    },
    {
      // 人气榜：/rank/（实测 99 部，无分页；另有 /rank/?t=1..6 专题榜，不取以免栏目超限）
      title: "图库漫画·人气榜",
      type: "multiPageComicList",
      load: async () => await this._page("/rank/", (doc) => ({
        comics: this._dedupe(this._collect(doc.querySelectorAll(".top-card"), (n) => this._parseRankCard(n))),
        maxPage: 1
      }))
    },
    {
      // 新作榜：/comics-order18/（「新品上架」，作品 ID 递增）；分页 /comics-order18-pN/，每页 24
      title: "图库漫画·新作榜",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        return await this._page(this._listPath({ order: "18" }, p), (doc) => {
          const comics = this._cards(doc, ".swiper-card-item");
          return { comics: comics, maxPage: this._pageMax(doc, comics, p, TK_PER_PAGE) };
        });
      }
    }
  ];

  /* ---------------- 分类页（筛选是路径段，不是 query） ---------------- */

  category = {
    title: "图库漫画",
    enableRankingPage: false,
    parts: [
      {
        name: "题材", type: "fixed", itemType: "category",
        categories: ["全部"].concat(TK_TAGS.map((x) => x[0])),
        categoryParams: [""].concat(TK_TAGS.map((x) => "tag=" + x[1]))
      },
      {
        name: "地区", type: "fixed", itemType: "category",
        categories: ["全部"].concat(TK_REGIONS.map((x) => x[0])),
        categoryParams: [""].concat(TK_REGIONS.map((x) => "region=" + x[1]))
      },
      {
        name: "进度", type: "fixed", itemType: "category",
        categories: ["全部"].concat(TK_STATUS.map((x) => x[0])),
        categoryParams: [""].concat(TK_STATUS.map((x) => "status=" + x[1]))
      }
    ]
  };

  categoryComics = {
    optionList: [
      { label: "排序", options: ["order=0-人气热门", "order=2-更新时间", "order=18-新品上架"] }
    ],

    // param 形如 "tag=1"，options 形如 ["order=2-更新时间"]
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);
      const p = Math.max(1, Number(page) || 1);
      return await this._page(this._listPath(params, p), (doc) => {
        const comics = this._cards(doc, ".swiper-card-item");
        return { comics: comics, maxPage: this._pageMax(doc, comics, p, TK_PER_PAGE) };
      });
    }
  };

  /* ---------------- 搜索：/search?title=<编码>&page=N，每页 21 条 ----------------
   * 无匹配时站点回退展示全站内容，源端无法区分空态，只能原样返回。
   * /search?...&f=2 是按作者检索；language 参数对结果无影响，不暴露。
   */

  search = {
    load: async (keyword, options, page) => {
      const p = Math.max(1, Number(page) || 1);
      const params = { title: this._s(keyword).trim() };
      if (p > 1) params.page = String(p);
      return await this._page("/search" + this._query(params), (doc) => {
        const comics = this._cards(doc, ".swiper-card-item");
        return { comics: comics, maxPage: this._pageMax(doc, comics, p, TK_PER_PAGE_SEARCH) };
      });
    }
  };

  /* ---------------- 详情 / 章节 / 图片 ---------------- */

  comic = {
    idMatch: "manga-(\\d+)",

    link: {
      domains: ["www.tuku.cc", "tuku.cc"],
      linkToId: (url) => this._mangaId(url) || null
    },

    loadInfo: async (id) => {
      const cid = this._s(id).trim();
      if (!cid) throw new Error("图库漫画：缺少作品 ID");

      return await this._page("/manga-" + encodeURIComponent(cid) + "/", (doc) => {
        const title = this._text(doc.querySelector("h1"));
        if (!title) throw new Error("图库漫画：详情页未解析到标题（页面结构可能已变更）");

        // 封面：a.manga-cover 内的 img 是 src 直链（非 data-original）
        const coverEl = doc.querySelector("a.manga-cover img") || doc.querySelector("img.manga-cover");
        const cover = this._attr(coverEl, "src") || this._attr(coverEl, "data-original");

        const wrap = doc.querySelector(".manga-info-wrap");
        let author = "";
        let statusText = "";
        let description = "";
        const tags = {};

        if (wrap) {
          author = this._text(wrap.querySelector("p a"));
          const genres = this._texts(wrap.querySelectorAll("h2 a"));
          if (genres.length) tags["题材"] = genres;

          const ps = wrap.querySelectorAll("p");
          if (ps && typeof ps.length === "number") {
            for (let i = 0; i < ps.length; i++) {
              const t = this._text(ps[i]);
              if (!t || t.indexOf("状态") !== 0) continue;
              const idx = t.indexOf("：") >= 0 ? t.indexOf("：") : t.indexOf(":");
              statusText = idx >= 0 ? t.slice(idx + 1).trim() : "";
            }
          }
          description = this._text(wrap.querySelector("p.multi-ellipsis"));
        }

        if (statusText) tags["状态"] = [statusText];
        if (author) tags["作者"] = [author];

        // 更新时间：站点只给 "12月04号"，年份按当前时间推断
        const updateTime = this._findCnDate(doc);

        // 章节：实测旧 → 新；若站点改为倒序则自动反转
        const anchors = doc.querySelectorAll("a.manga-chapter-item");
        const raw = [];
        if (anchors && typeof anchors.length === "number") {
          for (let i = 0; i < anchors.length; i++) {
            const epId = this._chapterId(this._attr(anchors[i], "href"));
            if (!epId) continue;
            const name = this._text(anchors[i].querySelector("span.i-b")) || this._text(anchors[i]);
            if (!name) continue;
            raw.push({ id: epId, name: name });
          }
        }
        if (raw.length > 1) {
          const first = this._chapterNumber(raw[0].name);
          const last = this._chapterNumber(raw[raw.length - 1].name);
          if (first >= 0 && last >= 0 && first > last) raw.reverse();
        }
        const latestChapter = raw.length ? raw[raw.length - 1].name : "";

        // 纯数字 key 会被强制按数值升序枚举，加 "c_" 前缀锁序，loadEp 时剥掉
        const chapters = {};
        for (let i = 0; i < raw.length; i++) chapters["c_" + raw[i].id] = raw[i].name;

        return new ComicDetails({
          title: title,
          subTitle: this._join([author, statusText], " · "),
          cover: cover,
          tags: tags,
          chapters: raw.length ? chapters : null,
          description: description || latestChapter,
          updateTime: updateTime,
          url: this.baseUrl + "/manga-" + cid + "/"
        });
      });
    },

    /** 章节图片：/chapter<id>/，正文容器唯一 .content，data-original 已带签名参数 */
    loadEp: async (comicId, epId) => {
      let sid = this._s(epId).trim();
      if (sid.indexOf("c_") === 0) sid = sid.slice(2);
      if (!/^\d+$/.test(sid)) return { images: [] };

      return await this._page("/chapter" + encodeURIComponent(sid) + "/", (doc) => {
        let nodes = null;
        try { nodes = doc.querySelectorAll(".content img"); } catch (e) { nodes = null; }
        const images = [];
        const seen = {};
        if (nodes && typeof nodes.length === "number") {
          for (let i = 0; i < nodes.length; i++) {
            const img = nodes[i];
            const src = this._attr(img, "data-original") || this._attr(img, "data-src") ||
              this._attr(img, "data-lazy-src") || this._attr(img, "src");
            if (!src || src.indexOf("data:") === 0) continue;
            if (src.indexOf("manga-img-default") >= 0 || src.indexOf("assets/images") >= 0) continue;
            const abs = this._imgUrl(this._abs(src));
            if (!abs || seen[abs]) continue;
            seen[abs] = true;
            images.push(abs);
          }
        }
        return { images: images };
      });
    },

    /** 正文图：image*.tuku.cc 强校验 Referer，非 tuku.cc 域名直接 403 */
    onImageLoad: (url) => ({ url: url, headers: { "User-Agent": TK_UA, Referer: TK_BASE + "/" } }),

    /** 封面缩略图：cover*.tuku.cc 不校验 Referer，仍保持一致配置 */
    onThumbnailLoad: (url) => ({ url: url, headers: { "User-Agent": TK_UA, Referer: TK_BASE + "/" } }),

    /** 题材 / 状态跳分类页，其余（作者等）跳搜索 */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      if (!t) return null;
      const ns = this._s(namespace);
      if (ns === "题材" || ns === "分类") {
        const id = this._idFrom(TK_TAGS, t);
        if (id) return { page: "category", attributes: { category: t, param: "tag=" + id } };
      }
      if (ns === "状态") {
        const sid = this._idFrom(TK_STATUS, t);
        if (sid) return { page: "category", attributes: { category: t, param: "status=" + sid } };
      }
      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /* ---------------- 账号（阅读无需登录，仅书架 / 收藏同步） ----------------
   * 登录是页面内浮层（/login/ 为 404 壳页），POST /login.ashx 返回 JSON：
   *   {"msg":"success"} | {"msg":"error","error":"...","valcode":"0"}
   * valcode=1 表示需要验证码，表单登录无法继续。
   */

  account = {
    login: async (account, password) => {
      const acc = this._s(account).trim();
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("请输入账号与密码");

      const body = "name=" + encodeURIComponent(acc) + "&password=" + encodeURIComponent(pwd) + "&code=&remember=";
      const headers = {
        "User-Agent": TK_UA,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "X-Requested-With": "XMLHttpRequest",
        Referer: this.baseUrl + "/"
      };

      const res = await Network.post(this.baseUrl + "/login.ashx", headers, body);
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status !== 200) throw new Error("登录请求失败：HTTP " + status);

      const raw = this._s(res && res.body).trim();
      if (!raw) throw new Error("登录失败：接口无返回");
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { throw new Error("登录失败：返回内容不是 JSON，站点可能已改版"); }
      if (!data || typeof data !== "object") throw new Error("登录失败：返回结构异常");

      if (this._s(data.msg) === "success") return "登录成功";
      // valcode=1 需要图形/短信验证码，优先提示
      if (this._s(data.valcode) === "1") throw new Error("站点要求验证码，请在网页端登录（待实测确认）");
      const err = this._s(data.error);
      if (err) throw new Error(err);
      throw new Error("登录失败：未知原因");
    },

    logout: async () => {
      try { await Network.get(this.baseUrl + "/logout/", this.headers); } catch (e) { /* 仍清理本地 Cookie */ }
      try { Network.deleteCookies(this.baseUrl); } catch (e) { /* 宿主不支持时忽略 */ }
    },

    registerWebsite: "https://www.tuku.cc/register/"
  };

  /* ---------------- 内部工具 ---------------- */

  /** 名称 → 编号字符串（TK_TAGS / TK_STATUS 通用反查） */
  _idFrom(table, name) {
    const n = this._s(name).trim();
    if (!n) return "";
    for (let i = 0; i < table.length; i++) if (table[i][0] === n) return String(table[i][1]);
    return "";
  }

  /** "第1201话 试看版" / "第1卷" → 1201 / 1，取不到返回 -1 */
  _chapterNumber(name) {
    const m = this._s(name).match(/第\s*([\d.]+)/);
    if (!m || !m[1]) return -1;
    const n = parseFloat(m[1]);
    return isNaN(n) ? -1 : n;
  }

  /**
   * 详情页只输出 "12月04号" 这类无年份日期；月份大于当前月份 → 视为去年。
   * 先收敛到「章节表头 / 信息区 / 章节区」，再做整段匹配兜底，最后才宽松匹配。
   */
  _findCnDate(doc) {
    if (!doc) return "";
    const scopes = [".text-13", ".manga-info-wrap", ".manga-chapter-wrap"];
    for (let i = 0; i < scopes.length; i++) {
      let boxes = null;
      try { boxes = doc.querySelectorAll(scopes[i]); } catch (e) { boxes = null; }
      if (!boxes || typeof boxes.length !== "number") continue;
      for (let b = 0; b < boxes.length; b++) {
        const hit = this._scanCnDate(boxes[b], true);
        if (hit) return hit;
      }
    }
    return this._scanCnDate(doc, true) || this._scanCnDate(doc, false);
  }

  /** 在 container 的 <span> 里找中文日期；strict=true 要求节点文本整段就是日期 */
  _scanCnDate(container, strict) {
    if (!container) return "";
    let nodes = null;
    try { nodes = container.querySelectorAll("span"); } catch (e) { return ""; }
    if (!nodes || typeof nodes.length !== "number") return "";

    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth() + 1;

    for (let i = 0; i < nodes.length; i++) {
      const t = this._text(nodes[i]);
      if (!t) continue;

      const full = t.match(strict ? /^(\d{4})-(\d{1,2})-(\d{1,2})$/ : /(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (full) {
        const mm = full[2].length === 1 ? "0" + full[2] : full[2];
        const dd = full[3].length === 1 ? "0" + full[3] : full[3];
        return full[1] + "-" + mm + "-" + dd;
      }

      const cn = t.match(strict ? /^(\d{1,2})月(\d{1,2})[号日]?$/ : /^(\d{1,2})月(\d{1,2})[号日]?/);
      if (cn) {
        const m = parseInt(cn[1], 10);
        const d = parseInt(cn[2], 10);
        if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
          const y = m > curM ? curY - 1 : curY;
          return y + "-" + (m < 10 ? "0" + m : String(m)) + "-" + (d < 10 ? "0" + d : String(d));
        }
      }
    }
    return "";
  }
}
