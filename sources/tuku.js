/**
 * 图库漫画 · Venera 漫画源
 * ==================================================================
 * 站点：https://www.tuku.cc/
 * 解析方式：2026-12 线上 HTML 实测（curl 直取 + 节点级核对 + 图床探活）
 *
 * 【站点实测结论】
 *  1. 全站服务端渲染（ASP.NET + Cloudflare 前置），列表 / 详情 / 章节图片
 *     全部直写在 HTML 里，无需执行 JS 即可抓取；
 *  2. 站点对 HTML 页面不校验 UA / Referer（裸请求即 200），但章节图床
 *     image*.tuku.cc **强校验 Referer**：Referer 非 tuku.cc 域名一律 403。
 *     故 onImageLoad / onThumbnailLoad 统一补齐 Referer；
 *  3. 章节图片为 <img class="no-drag lazy" data-original="..."> 懒加载直链，
 *     URL 带签名参数 cid=<章节ID>&key=<token>&type=1；实测 key 校验宽松
 *     （换错误 key 仍 200），但仍按原样透传，避免将来收紧；
 *  4. 路径式分页（不是 query）：列表第 N 页 = /comics[-片段]-pN/
 *     例：/comics-tag1-p2/、/comics-region2-tag1-status1-order2-p3/
 *     组合片段顺序固定为 region → tag → status → order，实测可叠加；
 *  5. 分类筛选全部是路径段而非 query 参数，故本源把筛选拼进路径；
 *  6. 搜索为 /search?title=<编码>&page=N，每页 21 条；
 *     实测无结果时站点会**回退返回全站内容**（不返回 0 结果），无法识别空态；
 *  7. 详情页章节列表实测为「旧 → 新」（第1卷 在前），本源仍做顺序探测，
 *     若站点改为倒序会自动反转，保证 Venera 侧始终旧 → 新；
 *  8. 站点无付费章节、无章节锁，阅读不需要登录；
 *  9. 登录为页面内浮层（无独立登录页，/login/ 返回 404），
 *     接口：POST /login.ashx，字段 name / password / code / remember，返回 JSON。
 * 10. 更新日期「11月13号」在章节列表表头（div.text-13 内的 <span>）；
 *     页面其它位置（推荐位卡片、章节名）也有带月份的文案，故 _findCnDate
 *     先收敛到「信息区 / 章节区 / 表头」，再做「整段就是日期」的全文档兜底。
 * ==================================================================
 */

const TK_BASE = "https://www.tuku.cc";
const TK_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * 题材 → 站内 tag 编号
 * 实测来源：/comics/ 筛选区与全站 /comics-tag{N}/ 链接反查，共 35 项。
 */
const TK_TAGS = [
  ["热血", 1],
  ["恋爱", 2],
  ["校园", 3],
  ["百合", 4],
  ["彩虹", 5],
  ["冒险", 6],
  ["伪娘", 7],
  ["职场", 8],
  ["后宫", 9],
  ["治愈", 10],
  ["格斗", 11],
  ["科幻", 12],
  ["励志", 13],
  ["生活", 14],
  ["战争", 15],
  ["悬疑", 16],
  ["推理", 17],
  ["搞笑", 18],
  ["奇幻", 19],
  ["魔法", 20],
  ["恐怖", 21],
  ["神鬼", 22],
  ["萌系", 23],
  ["历史", 24],
  ["魔幻", 25],
  ["玄幻", 26],
  ["美食", 27],
  ["同人", 28],
  ["运动", 29],
  ["绅士", 30],
  ["古风", 31],
  ["动作", 32],
  ["都市", 33],
  ["异世界", 34],
  ["限制级", 35]
];

/** 地区编号（/comics-region{N}/） */
const TK_REGIONS = [
  ["港台", 1],
  ["日本", 2],
  ["韩国", 3],
  ["大陆", 4],
  ["欧美", 5]
];

/** 进度编号（/comics-status{N}/） */
const TK_STATUS = [
  ["连载中", 1],
  ["已完结", 2]
];

/** 排序编号（/comics-order{N}/，0 = 默认人气热门，不带片段） */
const TK_ORDERS = [
  ["人气热门", 0],
  ["更新时间", 2],
  ["新品上架", 18]
];

/** 列表每页条数（实测：分类页 24，搜索页 21） */
const TK_PER_PAGE = 24;
const TK_PER_PAGE_SEARCH = 21;

class TukuSource extends ComicSource {
  /* ================================================================
   * 源元信息
   * ================================================================ */

  name = "图库漫画";
  key = "tuku";
  version = "1.0.0";
  minAppVersion = "1.16.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/tuku.js";

  baseUrl = TK_BASE;

  /**
   * 站点通用请求头。
   * HTML 页面实测并不校验，但图床校验 Referer，故统一携带，便于复用。
   */
  headers = {
    "User-Agent": TK_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: TK_BASE + "/"
  };

  /* ================================================================
   * 基础安全工具
   * —— 宿主桥接后拿到的可能是 Map / List / null，这里统一做类型收口，
   *    绝不对未知类型直接调用 indexOf / includes / contains 等字符串方法。
   * ================================================================ */

  /** 任意值 → 字符串（null/undefined → ""） */
  _s(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    try {
      return String(v);
    } catch (e) {
      return "";
    }
  }

  /** 安全读取节点文本（节点可能为 null，桥接可能抛错） */
  _text(el) {
    if (!el) return "";
    let raw;
    try {
      raw = el.text;
    } catch (e) {
      return "";
    }
    return this._s(raw).replace(/\s+/g, " ").trim();
  }

  /** 安全读取节点属性（Venera 用 el.attributes 而非 getAttribute） */
  _attr(el, name) {
    if (!el) return "";
    let attrs;
    try {
      attrs = el.attributes;
    } catch (e) {
      return "";
    }
    if (!attrs || typeof attrs !== "object") return "";
    const v = attrs[name];
    if (v === undefined || v === null) return "";
    return this._s(v);
  }

  /** 相对路径 → 绝对 URL；"../assets/..." 这类静态资源返回 "" */
  _abs(href) {
    const h = this._s(href).trim();
    if (!h) return "";
    if (h.indexOf("assets/images") >= 0) return "";
    if (/^https?:\/\//i.test(h)) return h;
    if (h.indexOf("//") === 0) return "https:" + h;
    if (h.charAt(0) === "/") return this.baseUrl + h;
    return this.baseUrl + "/" + h.replace(/^(\.\.\/)+/, "");
  }

  /**
   * 图片 URL 规整：路径里的中文（如 /x/新著龙虎门/...）做百分号编码，
   * 查询串保持原样（含 & cid key type，不能整体 encodeURI）。
   */
  _imgUrl(u) {
    const s = this._s(u).trim();
    if (!s) return "";
    const q = s.indexOf("?");
    const path = q < 0 ? s : s.slice(0, q);
    const query = q < 0 ? "" : s.slice(q);
    let out = path;
    try {
      out = encodeURI(path);
    } catch (e) {
      out = path;
    }
    return out + query;
  }

  /** /manga-70923/ → "70923" */
  _mangaId(href) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(/\/manga-(\d+)/);
    return m && m[1] ? m[1] : "";
  }

  /** /chapter923408/ → "923408" */
  _chapterId(href) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(/\/chapter(\d+)/);
    return m && m[1] ? m[1] : "";
  }

  /**
   * 收集节点内所有 <a> 的 href / 文本 / title。
   * 站点在不同列表里给同一语义的链接用了不同 class
   * （card-item-title / text-black title / new-text / card-item-chapter…），
   * 因此按 href 正则匹配比按 class 匹配更稳。
   */
  _links(el) {
    const out = [];
    if (!el) return out;
    let nodes = null;
    try {
      nodes = el.querySelectorAll("a");
    } catch (e) {
      return out;
    }
    if (!nodes || typeof nodes.length !== "number") return out;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      out.push({
        href: this._attr(a, "href"),
        title: this._attr(a, "title"),
        text: this._text(a)
      });
    }
    return out;
  }

  /** 拼接非空片段 */
  _join(parts, sep) {
    const list = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._s(parts[i]).trim();
      if (v) list.push(v);
    }
    return list.join(sep || " · ");
  }

  /** 把 "海贼王 第1201话" 里的作品名前缀去掉，只留章节名 */
  _stripComicName(text, comicTitle) {
    let t = this._s(text).replace(/\s+/g, " ").trim();
    const name = this._s(comicTitle).replace(/\s+/g, " ").trim();
    if (!t) return "";
    if (name && t.indexOf(name) === 0) {
      t = t.slice(name.length).trim();
    }
    return t;
  }

  /* ================================================================
   * 网络与 DOM
   * ================================================================ */

  /** GET：校验状态码后返回 HTML 字符串 */
  async _get(path) {
    const p = this._s(path);
    const url = /^https?:\/\//i.test(p) ? p : this.baseUrl + (p.charAt(0) === "/" ? p : "/" + p);
    const res = await Network.get(url, this.headers);
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status === 404) {
      throw new Error("页面不存在（HTTP 404）：" + url);
    }
    if (status < 200 || status >= 300) {
      throw new Error("请求失败（HTTP " + status + "）：" + url);
    }
    const body = this._s(res && res.body);
    if (!body) {
      throw new Error("响应内容为空：" + url);
    }
    return body;
  }

  /** 逐节点解析并吞掉单条异常，避免一个坏卡片拖垮整页 */
  _collect(nodes, parseOne) {
    const out = [];
    if (!nodes || typeof nodes.length !== "number") return out;
    for (let i = 0; i < nodes.length; i++) {
      let comic = null;
      try {
        comic = parseOne(nodes[i]);
      } catch (e) {
        comic = null;
      }
      if (comic) out.push(comic);
    }
    return out;
  }

  /** 按 id 去重（同一卡片在站点里通常有两个指向同一作品的锚点） */
  _dedupe(list) {
    const out = [];
    const seen = {};
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (!c || !c.id) continue;
      if (seen[c.id]) continue;
      seen[c.id] = true;
      out.push(c);
    }
    return out;
  }

  /**
   * 计算 maxPage。
   * 站点分页是「滑动 10 个页码 + 下一页箭头」的窗口，页码条里的最大值
   * 只代表窗口末端，不能当总页数（实测 /comics-tag1/ 共 122 页，
   * 但第 1 页页码条只到 10）。因此改用：
   *   - 本页不满 perPage → 已是末页；
   *   - 否则看是否存在 .next 箭头 → 有则还有下一页。
   */
  _pageMax(doc, items, page, perPage) {
    const p = Math.max(1, Number(page) || 1);
    const n = items && typeof items.length === "number" ? items.length : 0;
    if (n < perPage) return p;
    let next = null;
    try {
      next = doc ? doc.querySelectorAll(".next a") : null;
    } catch (e) {
      next = null;
    }
    if (next && typeof next.length === "number" && next.length > 0) return p + 1;
    return p;
  }

  /* ================================================================
   * 参数工具（分类 / 搜索共用）
   * ================================================================ */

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
      try {
        k = decodeURIComponent(k);
      } catch (e) {
        /* 保留原值 */
      }
      try {
        v = decodeURIComponent(v);
      } catch (e) {
        /* 保留原值 */
      }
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

  /**
   * 合并 Venera 的筛选项。
   * options 可能是 null / 字符串 / 数组（甚至 Dart List 桥接对象），
   * 单项格式 "值-显示名"，此处只取 "值" 段再按 k=v 解析。
   */
  _applyOptions(params, options) {
    if (!options) return;
    let list = [];
    if (typeof options === "string") {
      list = [options];
    } else if (options && typeof options.length === "number") {
      for (let i = 0; i < options.length; i++) list.push(options[i]);
    } else {
      return;
    }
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

  /** 过滤成纯数字片段（拼路径前必须收口，避免把任意字符串塞进 URL） */
  _numOf(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    return /^\d+$/.test(s) ? s : "";
  }

  /**
   * 构造分类列表路径。
   * 站点规则：/comics-<片段1>-<片段2>.../，片段顺序 region → tag → status → order，
   * 分页再追加 -pN，即 /comics-region2-tag1-status1-order2-p3/。
   */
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

  /* ================================================================
   * 列表解析器
   * ================================================================ */

  /**
   * 通用网格卡片（更新页 / 分类页 / 推荐页 / 搜索页共用同一套结构）
   * 实测结构：
   *   a.swiper-card-item-img[href=/manga-N/] > img[data-original]
   *   a.card-item-title（搜索页为 a.text-black.title）
   *   p.card-item-chapter           更新时间文本（"12月07号 更新"）
   *   a.new-text | a.card-item-chapter   最新章节（搜索页无 class）
   *   .swiper-card-item-tag-warp .tag     题材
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
        titleFromLink = this._s(l.title) || this._s(l.text);
        continue;
      }
      if (!chapterName && this._chapterId(l.href)) {
        chapterName = this._s(l.text);
        chapterTitle = this._s(l.title);
      }
    }
    if (!id) return null;

    const titleEl = el.querySelector("a.card-item-title") || el.querySelector("a.title");
    const title =
      this._text(titleEl) || this._attr(titleEl, "title") || titleFromLink;
    if (!title) return null;

    const img = el.querySelector("img");
    let cover = this._attr(img, "data-original");
    if (!cover) cover = this._attr(img, "data-src");
    if (!cover) cover = this._attr(img, "src");

    const updateText = this._text(el.querySelector("p.card-item-chapter"));
    const chapText = chapterName || this._stripComicName(chapterTitle, title);

    const tags = [];
    const tagNodes = el.querySelectorAll(".tag");
    if (tagNodes && typeof tagNodes.length === "number") {
      for (let i = 0; i < tagNodes.length; i++) {
        const t = this._text(tagNodes[i]);
        if (t && tags.indexOf(t) < 0) tags.push(t);
      }
    }

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([chapText, updateText], " · "),
      cover: this._abs(cover),
      tags: tags,
      description: ""
    });
  }

  /**
   * 排行榜卡片（/rank/ 专用）
   * 实测结构：
   *   p.rank                      名次（仅前 9 条带编号）
   *   a.card-item-title[href]     标题
   *   img[data-original]          封面
   *   p "作者：<a>作者名</a>"
   *   p.multi-ellipsis            简介
   *   .top-card-tag .tag          题材
   */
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
    if (titleEl) {
      title = this._text(titleEl) || this._attr(titleEl, "title") || title;
    }
    if (!title) return null;

    const rank = this._text(el.querySelector(".rank"));
    const authorEl = el.querySelector("p a");
    const author = this._text(authorEl);
    const desc = this._text(el.querySelector("p.multi-ellipsis"));

    const tags = [];
    const tagNodes = el.querySelectorAll(".top-card-tag .tag");
    if (tagNodes && typeof tagNodes.length === "number") {
      for (let i = 0; i < tagNodes.length; i++) {
        const t = this._text(tagNodes[i]);
        if (t && tags.indexOf(t) < 0) tags.push(t);
      }
    }

    const img = el.querySelector("img");
    let cover = this._attr(img, "data-original");
    if (!cover) cover = this._attr(img, "src");

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([rank ? "第 " + rank + " 名" : "", author ? "作者：" + author : ""], " · "),
      cover: this._abs(cover),
      tags: tags,
      description: desc
    });
  }

  /* ================================================================
   * 探索页（按要求至多 3 个栏目，标题统一 "图库漫画·<栏目名>"）
   * ================================================================ */

  explore = [
    {
      /**
       * 最近更新：GET /update/（实测单页渲染 8 天、约 827 部，无分页）
       * 卡片结构：article 无包裹，直接 div.swiper-card-item
       */
      title: "图库漫画·最近更新",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/update/");
        const doc = new HtmlDocument(html);
        try {
          const comics = this._dedupe(
            this._collect(doc.querySelectorAll(".swiper-card-item"), (n) => this._parseCard(n))
          );
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      /**
       * 人气榜：GET /rank/（实测单页 99 部，无分页）
       * 另有人气榜以外的专题榜 /rank/?t=1..6（完结/少年/少女/热血/恋爱/日韩），
       * 本栏目只取默认人气榜，避免栏目数超限。
       */
      title: "图库漫画·人气榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/rank/");
        const doc = new HtmlDocument(html);
        try {
          const comics = this._dedupe(
            this._collect(doc.querySelectorAll(".top-card"), (n) => this._parseRankCard(n))
          );
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      /**
       * 新作榜：GET /comics-order18/（站点文案「新品上架」，按上架时间倒序）
       * 实测作品 ID 递增（128526 → 128519…），确为最新上架在前。
       * 分页：/comics-order18-pN/，每页 24 条。
       */
      title: "图库漫画·新作榜",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const html = await this._get(this._listPath({ order: "18" }, p));
        const doc = new HtmlDocument(html);
        try {
          const comics = this._dedupe(
            this._collect(doc.querySelectorAll(".swiper-card-item"), (n) => this._parseCard(n))
          );
          return { comics: comics, maxPage: this._pageMax(doc, comics, p, TK_PER_PAGE) };
        } finally {
          doc.dispose();
        }
      }
    }
  ];

  /* ================================================================
   * 分类页
   * —— 站点筛选是「路径段」而非 query，故把 题材/地区/进度 做成 parts，
   *    排序放进 categoryComics.optionList，load 时统一拼成
   *    /comics[-region][-tag][-status][-order][-pN]/
   * ================================================================ */

  category = {
    title: "图库漫画",
    enableRankingPage: false,
    parts: [
      {
        name: "题材",
        type: "fixed",
        itemType: "category",
        categories: ["全部"].concat(TK_TAGS.map((x) => x[0])),
        categoryParams: [""].concat(TK_TAGS.map((x) => "tag=" + x[1]))
      },
      {
        name: "地区",
        type: "fixed",
        itemType: "category",
        categories: ["全部"].concat(TK_REGIONS.map((x) => x[0])),
        categoryParams: [""].concat(TK_REGIONS.map((x) => "region=" + x[1]))
      },
      {
        name: "进度",
        type: "fixed",
        itemType: "category",
        categories: ["全部"].concat(TK_STATUS.map((x) => x[0])),
        categoryParams: [""].concat(TK_STATUS.map((x) => "status=" + x[1]))
      }
    ]
  };

  /* ================================================================
   * 分类结果
   * ================================================================ */

  categoryComics = {
    optionList: [
      {
        label: "排序",
        options: ["order=0-人气热门", "order=2-更新时间", "order=18-新品上架"]
      }
    ],

    /**
     * @param {string} category 分类名（本源不依赖，仅用于展示）
     * @param {string|null} param 形如 "tag=1"
     * @param {string[]|null} options 各分组选中值，如 ["order=2-更新时间"]
     * @param {number} page 1 起
     */
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);
      const p = Math.max(1, Number(page) || 1);

      const html = await this._get(this._listPath(params, p));
      const doc = new HtmlDocument(html);
      try {
        const comics = this._dedupe(
          this._collect(doc.querySelectorAll(".swiper-card-item"), (n) => this._parseCard(n))
        );
        return { comics: comics, maxPage: this._pageMax(doc, comics, p, TK_PER_PAGE) };
      } finally {
        doc.dispose();
      }
    }
  };

  /* ================================================================
   * 搜索
   * —— GET /search?title=<URL编码>&page=N，每页 21 条
   *    实测站点在「无匹配」时不返回空态，而是回退展示全站内容，
   *    因此源端无法区分「空结果」，只能原样返回站点给的数据。
   *    另：/search?...&f=2 为按作者检索（详情页作者链接即用它），
   *    language 参数实测对结果无影响，故不暴露给用户。
   * ================================================================ */

  search = {
    load: async (keyword, options, page) => {
      const kw = this._s(keyword).trim();
      const p = Math.max(1, Number(page) || 1);
      const params = { title: kw };
      if (p > 1) params.page = String(p);

      const html = await this._get("/search" + this._query(params));
      const doc = new HtmlDocument(html);
      try {
        const comics = this._dedupe(
          this._collect(doc.querySelectorAll(".swiper-card-item"), (n) => this._parseCard(n))
        );
        return {
          comics: comics,
          maxPage: this._pageMax(doc, comics, p, TK_PER_PAGE_SEARCH)
        };
      } finally {
        doc.dispose();
      }
    }
  };

  /* ================================================================
   * 详情 / 章节 / 图片
   * ================================================================ */

  comic = {
    idMatch: "manga-(\\d+)",

    link: {
      domains: ["www.tuku.cc", "tuku.cc"],
      linkToId: (url) => {
        const id = this._mangaId(url);
        return id ? id : null;
      }
    },

    /**
     * 详情页：GET /manga-<id>/
     * 实测关键节点：
     *   .manga-info-card h1                     标题
     *   a.manga-cover > img[src]                封面（注意是 src 直链，非 data-original）
     *   .manga-info-wrap p a                    作者
     *   .manga-info-wrap p "状态：连载中"        状态
     *   .manga-info-wrap h2 > a[href=/comics-tagN/]  题材
     *   p.multi-ellipsis                        简介
     *   a.manga-chapter-item[href=/chapterN/]   章节（实测 1067 条，旧 → 新）
     *   章节数文案 "(1067)"                      仅作参考，不参与解析
     */
    loadInfo: async (id) => {
      const cid = this._s(id).trim();
      if (!cid) throw new Error("图库漫画：缺少作品 ID");

      const html = await this._get("/manga-" + encodeURIComponent(cid) + "/");
      const doc = new HtmlDocument(html);
      try {
        const title = this._text(doc.querySelector("h1"));
        if (!title) throw new Error("图库漫画：详情页未解析到标题（页面结构可能已变更）");

        // ---- 封面：优先 a.manga-cover 内的 img，兜底 img.manga-cover
        const coverEl =
          doc.querySelector("a.manga-cover img") || doc.querySelector("img.manga-cover");
        let cover = this._attr(coverEl, "src");
        if (!cover) cover = this._attr(coverEl, "data-original");

        // ---- 信息区
        const wrap = doc.querySelector(".manga-info-wrap");
        let author = "";
        let statusText = "";
        let description = "";
        const genres = [];
        const tags = {};

        if (wrap) {
          const a = wrap.querySelector("p a");
          author = this._text(a);

          const gNodes = wrap.querySelectorAll("h2 a");
          if (gNodes && typeof gNodes.length === "number") {
            for (let i = 0; i < gNodes.length; i++) {
              const g = this._text(gNodes[i]);
              if (g && genres.indexOf(g) < 0) genres.push(g);
            }
          }

          const ps = wrap.querySelectorAll("p");
          if (ps && typeof ps.length === "number") {
            for (let i = 0; i < ps.length; i++) {
              const t = this._text(ps[i]);
              if (!t) continue;
              if (t.indexOf("状态") === 0) {
                const idx = t.indexOf("：") >= 0 ? t.indexOf("：") : t.indexOf(":");
                statusText = idx >= 0 ? t.slice(idx + 1).trim() : "";
              }
            }
          }

          description = this._text(wrap.querySelector("p.multi-ellipsis"));
        }

        if (genres.length) tags["题材"] = genres;
        if (statusText) tags["状态"] = [statusText];
        if (author) tags["作者"] = [author];

        // ---- 最新章节与更新时间（站点只给 "12月04号"，年份按当前时间推断）
        let latestChapter = "";
        let updateTime = "";
        const cnDate = this._findCnDate(doc);
        if (cnDate) updateTime = cnDate;

        // ---- 章节列表：旧 → 新；若站点改为倒序则自动反转
        const anchors = doc.querySelectorAll("a.manga-chapter-item");
        const raw = [];
        if (anchors && typeof anchors.length === "number") {
          for (let i = 0; i < anchors.length; i++) {
            const epId = this._chapterId(this._attr(anchors[i], "href"));
            if (!epId) continue;
            let name = this._text(anchors[i].querySelector("span.i-b"));
            if (!name) name = this._text(anchors[i]);
            if (!name) continue;
            raw.push({ id: epId, name: name });
          }
        }

        if (raw.length > 1) {
          const first = this._chapterNumber(raw[0].name);
          const last = this._chapterNumber(raw[raw.length - 1].name);
          if (first >= 0 && last >= 0 && first > last) raw.reverse();
        }
        if (raw.length) latestChapter = raw[raw.length - 1].name;

        // 纯数字 key 会被强制按数值升序枚举，加 "c_" 前缀锁定顺序，loadEp 时剥掉
        const chapters = {};
        for (let i = 0; i < raw.length; i++) {
          chapters["c_" + raw[i].id] = raw[i].name;
        }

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
      } finally {
        doc.dispose();
      }
    },

    /**
     * 章节图片：GET /chapter<id>/
     * 实测正文容器唯一 .content，内为
     *   <img class="no-drag lazy" src="占位图" data-original="https://image1041.tuku.cc/...?cid=&key=&type=1">
     * 无 Base64 / 无加密 / 无二次接口；data-original 已带签名参数，直接使用。
     */
    loadEp: async (comicId, epId) => {
      let sid = this._s(epId).trim();
      if (sid.indexOf("c_") === 0) sid = sid.slice(2);
      if (!/^\d+$/.test(sid)) return { images: [] };

      const html = await this._get("/chapter" + encodeURIComponent(sid) + "/");
      const doc = new HtmlDocument(html);
      try {
        const images = [];
        const seen = {};

        let nodes = null;
        try {
          nodes = doc.querySelectorAll(".content img");
        } catch (e) {
          nodes = null;
        }

        if (nodes && typeof nodes.length === "number") {
          for (let i = 0; i < nodes.length; i++) {
            const img = nodes[i];
            let src = this._attr(img, "data-original");
            if (!src) src = this._attr(img, "data-src");
            if (!src) src = this._attr(img, "data-lazy-src");
            if (!src) src = this._attr(img, "src");
            if (!src) continue;
            if (src.indexOf("data:") === 0) continue;
            if (src.indexOf("manga-img-default") >= 0) continue;
            if (src.indexOf("assets/images") >= 0) continue;

            const abs = this._imgUrl(this._abs(src));
            if (!abs) continue;
            if (seen[abs]) continue;
            seen[abs] = true;
            images.push(abs);
          }
        }

        return { images: images };
      } finally {
        doc.dispose();
      }
    },

    /**
     * 正文图片请求头。
     * 实测 image*.tuku.cc 强校验 Referer：非 tuku.cc 域名直接 403，
     * UA 反而不校验；这里仍一并带上，保持与缩略图一致。
     */
    onImageLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": TK_UA,
        Referer: TK_BASE + "/"
      }
    }),

    /** 封面缩略图：cover*.tuku.cc 实测不校验 Referer，仍保持一致配置 */
    onThumbnailLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": TK_UA,
        Referer: TK_BASE + "/"
      }
    }),

    /**
     * 标签点击：
     *  - 题材 → 跳分类页（站点 /comics-tag{N}/ 已在 category.parts 里）
     *  - 作者 / 其他 → 跳搜索
     */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      if (!t) return null;
      const ns = this._s(namespace);
      if (ns === "题材" || ns === "分类") {
        const id = this._tagId(t);
        if (id) {
          return { page: "category", attributes: { category: t, param: "tag=" + id } };
        }
      }
      if (ns === "状态") {
        const sid = this._statusId(t);
        if (sid) {
          return { page: "category", attributes: { category: t, param: "status=" + sid } };
        }
      }
      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /* ================================================================
   * 账号
   * —— 站点阅读无需登录，此段只为书架 / 收藏同步场景。
   *    实测：登录为页面内浮层，无独立登录页（/login/ 返回 404 但仍渲染浮层壳），
   *          接口 POST /login.ashx，字段 name / password / code / remember，
   *          返回 JSON：{"msg":"success"} 或 {"msg":"error","error":"...","valcode":"0"}。
   *    待实测：valcode 为 "1" 时是否要求验证码（需真实账号触发风控才会出现）。
   * ================================================================ */

  account = {
    login: async (account, password) => {
      const acc = this._s(account).trim();
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("请输入账号与密码");

      const body =
        "name=" +
        encodeURIComponent(acc) +
        "&password=" +
        encodeURIComponent(pwd) +
        "&code=" +
        "&remember=";

      const headers = {
        "User-Agent": TK_UA,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "X-Requested-With": "XMLHttpRequest",
        Referer: this.baseUrl + "/"
      };

      const res = await Network.post(this.baseUrl + "/login.ashx", headers, body);
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status !== 200) {
        throw new Error("登录请求失败：HTTP " + status);
      }

      const raw = this._s(res && res.body).trim();
      if (!raw) throw new Error("登录失败：接口无返回");

      let data = null;
      try {
        data = JSON.parse(raw);
      } catch (e) {
        throw new Error("登录失败：返回内容不是 JSON，站点可能已改版");
      }
      if (!data || typeof data !== "object") throw new Error("登录失败：返回结构异常");

      const msg = this._s(data.msg);
      if (msg === "success") return "登录成功";

      // valcode=1 表示需要图形/短信验证码，表单登录无法继续，优先提示
      if (this._s(data.valcode) === "1") {
        throw new Error("站点要求验证码，请在网页端登录（待实测确认）");
      }

      const err = this._s(data.error);
      if (err) throw new Error(err);

      throw new Error("登录失败：未知原因");
    },

    logout: async () => {
      try {
        // 实测 GET /logout/ → 302 跳 /comicindex/
        await Network.get(this.baseUrl + "/logout/", this.headers);
      } catch (e) {
        /* 退出接口异常时仍清理本地 Cookie */
      }
      try {
        Network.deleteCookies(this.baseUrl);
      } catch (e) {
        /* 宿主不支持时忽略 */
      }
    },

    // 站点无独立登录页（/login/ 为 404 壳页面，登录是浮层），故不提供 Webview 方案
    registerWebsite: "https://www.tuku.cc/register/"
  };

  /* ================================================================
   * 内部工具：题材 / 状态反查、章节序号、中文日期
   * ================================================================ */

  /** 题材名 → tag 编号字符串 */
  _tagId(name) {
    const n = this._s(name).trim();
    if (!n) return "";
    for (let i = 0; i < TK_TAGS.length; i++) {
      if (TK_TAGS[i][0] === n) return String(TK_TAGS[i][1]);
    }
    return "";
  }

  /** 进度名 → status 编号字符串 */
  _statusId(name) {
    const n = this._s(name).trim();
    if (!n) return "";
    for (let i = 0; i < TK_STATUS.length; i++) {
      if (TK_STATUS[i][0] === n) return String(TK_STATUS[i][1]);
    }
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
   * 详情页只输出 "12月04号" / "11月13号" 这种无年份日期。
   * 推断规则：月份大于当前月份 → 视为去年，否则本年。
   *
   * 实测（2026-12）日期有两处形态：
   *   · 作品更新日期：章节列表头部 "<p class=flex …><span>最新</span><a>…</a>
   *     <span class=f-left>11月13号</span></p>"（在 div.text-13 内）
   *   · 推荐位卡片："<p class=card-item-chapter>12月04号 更新</p>"（不是 span，
   *     但章节名里的 "2月的魔女" 这类文案会落在 span 上）
   * 因此先把查询范围收敛到「信息区 / 章节区 / 章节表头」，再做一次
   * 「整段就是日期」的全文档兜底，最后才退回原来的宽松匹配。
   */
  _findCnDate(doc) {
    if (!doc) return "";

    // 顺序即优先级：章节表头（实测日期就在 div.text-13 里）→ 信息区 → 章节区
    const scopes = [".text-13", ".manga-info-wrap", ".manga-chapter-wrap"];
    for (let i = 0; i < scopes.length; i++) {
      let boxes = null;
      try {
        boxes = doc.querySelectorAll(scopes[i]);
      } catch (e) {
        boxes = null;
      }
      if (!boxes || typeof boxes.length !== "number") continue;
      for (let b = 0; b < boxes.length; b++) {
        const hit = this._scanCnDate(boxes[b], true);
        if (hit) return hit;
      }
    }

    // 兜底 1：全文档只认「整段就是日期」的 span
    const strict = this._scanCnDate(doc, true);
    if (strict) return strict;

    // 兜底 2：保留原有宽松匹配，防止站点改版把日期与其它文案塞进同一节点
    return this._scanCnDate(doc, false);
  }

  /**
   * 在 container 内的 <span> 里找中文日期。
   * @param {boolean} strict true = 节点文本必须「整段就是日期」，否则允许前缀匹配
   */
  _scanCnDate(container, strict) {
    if (!container) return "";

    let nodes = null;
    try {
      nodes = container.querySelectorAll("span");
    } catch (e) {
      return "";
    }
    if (!nodes || typeof nodes.length !== "number") return "";

    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth() + 1;

    for (let i = 0; i < nodes.length; i++) {
      const t = this._text(nodes[i]);
      if (!t) continue;

      const full = t.match(
        strict ? /^(\d{4})-(\d{1,2})-(\d{1,2})$/ : /(\d{4})-(\d{1,2})-(\d{1,2})/
      );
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
          const mm = m < 10 ? "0" + m : String(m);
          const dd = d < 10 ? "0" + d : String(d);
          return y + "-" + mm + "-" + dd;
        }
      }
    }
    return "";
  }
}
