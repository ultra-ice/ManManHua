/**
 * 瓜子漫画 · Venera 漫画源 v1.1.0
 * 站点：https://www.guazimanhua.com/ （全站服务端渲染，列表 / 详情 / 章节图片都在 HTML 里）
 *
 * 要点：
 *  1. 章节图是 <img src> 直链（img.guazicdn.com），无加密、无二次 JSON 接口；
 *     图床当前不校验 Referer，仍带 UA/Referer 以兼容将来收紧。
 *  2. 详情页章节为「新 → 旧」，本源翻转为「旧 → 新」；纯数字 key 会被 JS 按数值重排，
 *     故加 "c_" 前缀锁序，loadEp 里剥掉。
 *  3. 同页常同时内嵌桌面版 + 移动版 DOM，一律优先桌面选择器，移动版只作兜底。
 *  4. 登录 POST /login.php（account / password / remember），失败仍回 HTTP 200，
 *     必须解析 .form-alert.error / .mobile-auth-alert.error；阅读本身无需登录。
 *  5. 无付费章节、无章节锁。
 */

const GZ_BASE = "https://www.guazimanhua.com";
const GZ_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

class GuazimanhuaSource extends ComicSource {
  name = "瓜子漫画";
  key = "guazimanhua";
  version = "1.1.0";
  minAppVersion = "1.10.0";
  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/guazimanhua.js";

  baseUrl = GZ_BASE;

  siteHeaders = {
    "User-Agent": GZ_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: GZ_BASE + "/"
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
  _abs(href) {
    const h = this._s(href).trim();
    if (!h) return "";
    if (/^https?:\/\//i.test(h)) return h;
    if (h.indexOf("//") === 0) return "https:" + h;
    return this.baseUrl + (h.charAt(0) === "/" ? h : "/" + h);
  }
  /** 从 /comic.php?id=123 或 /chapter.php?id=123 取数字 ID */
  _idOf(href, kind) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(new RegExp(kind + "\\.php\\?id=(\\d+)"));
    return m && m[1] ? m[1] : "";
  }
  /** 按 "/" "·" "|" 切分标签串（站点两种分隔符混用） */
  _splitTags(txt) {
    const s = this._s(txt);
    if (!s) return [];
    const out = [];
    const parts = s.split(/\s*[\/·|]\s*/);
    for (let i = 0; i < parts.length; i++) {
      const v = parts[i].trim();
      if (v) out.push(v);
    }
    return out;
  }
  /** 去掉行内图标字体的 ligature 文本："schedule15:37 更新" → "15:37 更新" */
  _stripIconText(txt) {
    return this._s(txt).replace(/^[A-Za-z_]+/, "").replace(/\s+/g, " ").trim();
  }
  _join(parts, sep) {
    const list = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._s(parts[i]).trim();
      if (v) list.push(v);
    }
    return list.join(sep || " · ");
  }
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

  /* ---------------- 网络与 DOM ---------------- */

  async _get(path) {
    const p = this._s(path);
    const url = /^https?:\/\//i.test(p) ? p : this.baseUrl + (p.charAt(0) === "/" ? p : "/" + p);
    const res = await Network.get(url, this.siteHeaders);
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status === 404) throw new Error("页面不存在（HTTP 404）：" + url);
    if (status < 200 || status >= 300) throw new Error("请求失败（HTTP " + status + "）：" + url);
    const body = this._s(res.body);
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
  async _page(path, fn) {
    return this._dom(await this._get(path), fn);
  }

  /** 从分页容器读最大页码：<nav class="pagination"><a href="?page=711">711</a></nav> */
  _maxPage(doc, selector) {
    let max = 1;
    if (!doc) return max;
    let links = null;
    try { links = doc.querySelectorAll(selector + " a"); } catch (e) { return max; }
    if (!links || typeof links.length !== "number") return max;
    for (let i = 0; i < links.length; i++) {
      const t = this._text(links[i]);
      if (/^\d+$/.test(t)) {
        const n = parseInt(t, 10);
        if (n > max) max = n;
      }
    }
    return max;
  }

  /* ---------------- 参数工具（分类 / 搜索共用） ---------------- */

  /** "cid=25&is_end=2" → {cid:"25", is_end:"2"}，非法编码保持原值 */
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

  /**
   * 合并筛选项。options 可能是 null / 字符串 / 数组（含 Dart List 桥接对象），
   * 单项格式 "值-显示名"，此处只取 "值" 段按 k=v 解析。
   */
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

  /* ---------------- 列表解析器 ---------------- */

  /**
   * 分类页 / 搜索页网格卡片 article.card：
   *   a.cover-wrap[href=/comic.php?id=N] > img.cover + span.score + span.genre
   *   h3 > a 标题 · div.meta "作者 · 题材 · 题材"
   */
  _parseGridCard(el) {
    if (!el) return null;
    const a = el.querySelector("a.cover-wrap") || el.querySelector("a");
    const id = this._idOf(this._attr(a, "href"), "comic");
    if (!id) return null;

    const img = el.querySelector("img.cover") || el.querySelector("img");
    const titleEl = el.querySelector("h3 a") || el.querySelector("h3") || a;
    const metaSegs = this._splitTags(this._text(el.querySelector(".meta")));
    // 实测 ≥3 段时首段为作者（「之画文化 · 穿越 · 冒险」），否则整段视为题材
    const hasAuthor = metaSegs.length >= 3;
    const author = hasAuthor ? metaSegs[0] : "";
    const tags = hasAuthor ? metaSegs.slice(1) : metaSegs;

    const status = this._text(el.querySelector(".genre"));
    const score = this._text(el.querySelector(".score"));
    const title = this._text(titleEl) || this._attr(img, "alt").replace(/漫画封面$/, "");
    if (!title) return null;

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([author, status, score ? "评分 " + score : ""], " · "),
      cover: this._abs(this._attr(img, "src")),
      tags: tags,
      description: ""
    });
  }

  /**
   * 更新条目（/update.php 时间线与首页 #latest 卡片共用）：
   *   a.update-card-cover[href] > img · .title-line h2 a · .chapter-row a + a.tag · .desc · .update-time
   */
  _parseUpdate(el) {
    if (!el) return null;
    const card = el.querySelector(".update-card") || el;
    const coverA = card.querySelector("a.update-card-cover") || card.querySelector("a");
    const id = this._idOf(this._attr(coverA, "href"), "comic");
    if (!id) return null;

    const img = card.querySelector("img");
    const titleEl = card.querySelector(".title-line h2 a") || card.querySelector("h2 a") || card.querySelector("h3 a");
    const chapterName = this._text(card.querySelector(".chapter-row a"));
    const desc = this._text(card.querySelector(".desc")) || this._text(card.querySelector(".update-desc"));
    const tags = this._texts(card.querySelectorAll(".chapter-row a.tag"));

    // 时间：时间线用 .time-cell，首页卡片用 .update-foot，兜底 .update-time
    let time = "";
    const cell = el.querySelector(".time-cell");
    if (cell) time = this._join([this._text(cell.querySelector("span")), this._text(cell.querySelector("strong"))], " ");
    if (!time) {
      const foot = el.querySelector(".update-foot");
      if (foot) time = this._text(foot.querySelector("span"));
    }
    if (!time) time = this._stripIconText(this._text(card.querySelector(".update-time")));

    const title = this._text(titleEl) || this._attr(img, "alt").replace(/漫画(最新更新)?封面$/, "");
    if (!title) return null;

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([chapterName, time], " · "),
      cover: this._abs(this._attr(img, "src")),
      tags: tags,
      description: desc
    });
  }

  /** 排行榜行 article.table-row（/top.php）：span.rank-num · a.comic-cell > img + b + span · small · span.hot */
  _parseRankRow(el) {
    if (!el) return null;
    const a = el.querySelector("a.comic-cell") || el.querySelector("a");
    const id = this._idOf(this._attr(a, "href"), "comic");
    if (!id) return null;

    const img = el.querySelector("img.cover") || el.querySelector("img");
    const titleEl = (a && a.querySelector("b")) || el.querySelector("b");
    const rank = this._text(el.querySelector(".rank-num"));
    const hot = this._text(el.querySelector(".hot"));
    const tags = this._splitTags(this._text(el.querySelector("small")));
    const title = this._text(titleEl) || this._attr(img, "alt").replace(/漫画封面$/, "");
    if (!title) return null;

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([rank ? "第 " + rank + " 名" : "", hot ? "热度 " + hot : ""], " · "),
      cover: this._abs(this._attr(img, "src")),
      tags: tags,
      description: ""
    });
  }

  /* ---------------- 探索页（固定 3 栏） ---------------- */

  explore = [
    {
      // 最近更新：/update.php?page=N（实测每页 30 条）
      title: "瓜子漫画·最近更新",
      type: "multiPageComicList",
      load: async (page) => await this._page("/update.php?page=" + Math.max(1, Number(page) || 1), (doc) => ({
        comics: this._collect(doc.querySelectorAll("article.timeline-item"), (n) => this._parseUpdate(n)),
        maxPage: this._maxPage(doc, "nav.pagination")
      }))
    },
    {
      // 人气总榜：/top.php（实测无分页）
      title: "瓜子漫画·人气榜",
      type: "multiPageComicList",
      load: async () => await this._page("/top.php", (doc) => ({
        comics: this._collect(doc.querySelectorAll("article.table-row"), (n) => this._parseRankRow(n)),
        maxPage: 1
      }))
    },
    {
      // 新作榜：/top.php?type=new（实测内容与默认榜不同）
      title: "瓜子漫画·新作榜",
      type: "multiPageComicList",
      load: async () => await this._page("/top.php?type=new", (doc) => ({
        comics: this._collect(doc.querySelectorAll("article.table-row"), (n) => this._parseRankRow(n)),
        maxPage: 1
      }))
    }
  ];

  /* ---------------- 分类页 ----------------
   * category.parts 一次只能携带一个 param，故「题材 cid / 细分 tid」放 parts；
   * 「地区 / 受众 / 进度 / 排序」放 categoryComics.optionList，由 App 以多选数组传入。
   */

  category = {
    title: "瓜子漫画",
    enableRankingPage: true,
    parts: [
      {
        name: "题材",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部", param: "" } } },
          { label: "玄幻", target: { page: "category", attributes: { category: "玄幻", param: "cid=25" } } },
          { label: "热血", target: { page: "category", attributes: { category: "热血", param: "cid=13" } } },
          { label: "冒险", target: { page: "category", attributes: { category: "冒险", param: "cid=30" } } },
          { label: "恋爱", target: { page: "category", attributes: { category: "恋爱", param: "cid=9" } } },
          { label: "都市", target: { page: "category", attributes: { category: "都市", param: "cid=42" } } },
          { label: "校园", target: { page: "category", attributes: { category: "校园", param: "cid=29" } } },
          { label: "霸总", target: { page: "category", attributes: { category: "霸总", param: "cid=5" } } },
          { label: "穿越", target: { page: "category", attributes: { category: "穿越", param: "cid=8" } } },
          { label: "古风", target: { page: "category", attributes: { category: "古风", param: "cid=23" } } },
          { label: "奇幻", target: { page: "category", attributes: { category: "奇幻", param: "cid=31" } } },
          { label: "科幻", target: { page: "category", attributes: { category: "科幻", param: "cid=22" } } },
          { label: "灵异", target: { page: "category", attributes: { category: "灵异", param: "cid=21" } } },
          { label: "动作", target: { page: "category", attributes: { category: "动作", param: "cid=54" } } },
          { label: "悬疑", target: { page: "category", attributes: { category: "悬疑", param: "cid=11" } } },
          { label: "搞笑", target: { page: "category", attributes: { category: "搞笑", param: "cid=15" } } },
          { label: "恐怖", target: { page: "category", attributes: { category: "恐怖", param: "cid=14" } } },
          { label: "系统", target: { page: "category", attributes: { category: "系统", param: "cid=148" } } },
          { label: "逆袭", target: { page: "category", attributes: { category: "逆袭", param: "cid=97" } } },
          { label: "脑洞", target: { page: "category", attributes: { category: "脑洞", param: "cid=55" } } },
          { label: "复仇", target: { page: "category", attributes: { category: "复仇", param: "cid=61" } } },
          { label: "真人", target: { page: "category", attributes: { category: "真人", param: "cid=17" } } },
          { label: "耽美", target: { page: "category", attributes: { category: "耽美", param: "cid=41" } } },
          { label: "其它", target: { page: "category", attributes: { category: "其它", param: "cid=27" } } }
        ]
      },
      {
        name: "细分题材",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部", param: "" } } },
          { label: "纯爱", target: { page: "category", attributes: { category: "纯爱", param: "tid=102" } } },
          { label: "剧情", target: { page: "category", attributes: { category: "剧情", param: "tid=95" } } },
          { label: "日常", target: { page: "category", attributes: { category: "日常", param: "tid=113" } } },
          { label: "欧风", target: { page: "category", attributes: { category: "欧风", param: "tid=101" } } },
          { label: "大女主", target: { page: "category", attributes: { category: "大女主", param: "tid=109" } } },
          { label: "重生", target: { page: "category", attributes: { category: "重生", param: "tid=150" } } },
          { label: "治愈", target: { page: "category", attributes: { category: "治愈", param: "tid=142" } } },
          { label: "战斗", target: { page: "category", attributes: { category: "战斗", param: "tid=120" } } }
        ]
      }
    ]
  };

  /* ---------------- 分类结果 & 排行榜 ---------------- */

  categoryComics = {
    optionList: [
      { label: "地区", options: ["-全部", "city=42-大陆", "city=43-欧美", "city=77-中国港台", "city=78-日韩", "city=338-国漫"] },
      { label: "受众", options: ["-全部", "audience=1-男频", "audience=2-女频"] },
      { label: "进度", options: ["-全部", "is_end=2-连载中", "is_end=1-已完结"] },
      { label: "排序", options: ["-默认", "sort=daily-今日热门", "sort=hits-人气", "sort=update-最新更新", "sort=score-评分"] }
    ],

    // /category.php?<param>&<options>&page=N
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);
      params.page = String(Math.max(1, Number(page) || 1));
      return await this._page("/category.php" + this._query(params), (doc) => ({
        comics: this._collect(doc.querySelectorAll("section.grid article.card"), (n) => this._parseGridCard(n)),
        maxPage: this._maxPage(doc, "nav.pager")
      }));
    },

    ranking: {
      // 单项必须是 "值-显示名"，宿主按第一个 "-" 切分
      options: [
        "all-人气总榜", "type=new-新作榜", "type=fav-收藏榜", "type=sale-畅销榜",
        "period=today-今日榜", "period=week-本周榜", "period=month-本月榜"
      ],
      // /top.php?<option>（实测无分页）
      load: async (option, page) => {
        const params = {};
        if (typeof option === "string" && option) {
          const parsed = this._parseParams(option);
          for (const k in parsed) {
            if (Object.prototype.hasOwnProperty.call(parsed, k)) params[k] = parsed[k];
          }
        }
        return await this._page("/top.php" + this._query(params), (doc) => ({
          comics: this._collect(doc.querySelectorAll("article.table-row"), (n) => this._parseRankRow(n)),
          maxPage: 1
        }));
      }
    }
  };

  /* ---------------- 搜索：/category.php?keyword=<编码>&page=N（与分类共用渲染） ---------------- */

  search = {
    optionList: [
      { label: "排序", options: ["-默认", "sort=update-最新更新", "sort=hits-人气", "sort=daily-今日热门", "sort=score-评分"] }
    ],

    load: async (keyword, options, page) => {
      const params = { keyword: this._s(keyword) };
      this._applyOptions(params, options);
      params.page = String(Math.max(1, Number(page) || 1));
      // 无结果时站点输出「当前筛选暂无漫画…」，空数组交给宿主提示
      return await this._page("/category.php" + this._query(params), (doc) => ({
        comics: this._collect(doc.querySelectorAll("section.grid article.card"), (n) => this._parseGridCard(n)),
        maxPage: this._maxPage(doc, "nav.pager")
      }));
    }
  };

  /* ---------------- 详情 / 章节 / 图片 ---------------- */

  comic = {
    idMatch: "comic\\.php\\?id=\\d+",

    link: {
      domains: ["www.guazimanhua.com", "guazimanhua.com"],
      linkToId: (url) => this._idOf(url, "comic") || null
    },

    loadInfo: async (id) => {
      const cid = this._s(id).trim();
      if (!cid) throw new Error("瓜子漫画：缺少作品 ID");

      return await this._page("/comic.php?id=" + encodeURIComponent(cid), (doc) => {
        const title = this._text(doc.querySelector("#cinema-title"));
        if (!title) throw new Error("瓜子漫画：详情页未解析到标题（页面结构可能已变更）");

        const cover = this._abs(this._attr(doc.querySelector("img.cinema-cover"), "src"));
        const description = this._text(doc.querySelector(".cinema-info p"));

        // 题材来自 a.badge；状态只认「连载 / 完结」，避免把 "0" 当状态
        const tags = {};
        const genres = this._texts(doc.querySelectorAll(".cinema-info .meta a.badge"));
        if (genres.length) tags["题材"] = genres;
        const statusText = this._text(doc.querySelector(".cinema-info .meta span.badge"));
        const statusOk = /^(连载|完结|已完结|暂停)/.test(statusText);
        if (statusOk) tags["状态"] = [statusText];

        // .cinema-strip：作者 / 分类 / 热度 / 最新
        let author = "";
        let latestChapter = "";
        const strips = doc.querySelectorAll(".cinema-strip div");
        if (strips && typeof strips.length === "number") {
          for (let i = 0; i < strips.length; i++) {
            const label = this._text(strips[i].querySelector("span"));
            const value = this._text(strips[i].querySelector("b"));
            if (!label || !value) continue;
            if (label === "作者") {
              author = value;
              // 作者用逗号分隔，不走题材的 "·" 切分
              const names = [];
              const raw = value.split(/[,，]/);
              for (let k = 0; k < raw.length; k++) {
                const nm = this._s(raw[k]).trim();
                if (nm && names.indexOf(nm) < 0) names.push(nm);
              }
              if (names.length) tags["作者"] = names;
            } else if (label === "分类") {
              const segs = this._splitTags(value);
              if (segs.length) tags["分类"] = segs;
            } else if (label === "热度") {
              tags["热度"] = [value];
            } else if (label === "最新") {
              latestChapter = value;
            }
          }
        }

        // 更新时间：优先正文「阅读状态」里的日期，兜底 JSON-LD dateModified
        let updateTime = "";
        const summaryItems = doc.querySelectorAll(".geo-summary-panel article");
        if (summaryItems && typeof summaryItems.length === "number") {
          for (let i = 0; i < summaryItems.length; i++) {
            if (this._text(summaryItems[i].querySelector("b")) !== "阅读状态") continue;
            const m = this._text(summaryItems[i].querySelector("p")).match(/(\d{4}-\d{2}-\d{2})/);
            if (m) updateTime = m[1];
            break;
          }
        }
        if (!updateTime) updateTime = this._jsonLdField(doc, "dateModified", 10);

        // 章节：桌面网格优先，移动网格兜底；站点倒序 → 反转即正序
        let anchors = doc.querySelectorAll(".all-chapter-grid a");
        if (!anchors || !anchors.length) anchors = doc.querySelectorAll(".mobile-chapter-grid a");
        const forward = [];
        if (anchors && typeof anchors.length === "number") {
          for (let i = 0; i < anchors.length; i++) {
            const epId = this._idOf(this._attr(anchors[i], "href"), "chapter");
            const name = this._text(anchors[i]);
            if (epId && name) forward.push({ id: epId, name: name });
          }
        }
        // 纯数字 key 会被 JS 强制按数值升序枚举，加 "c_" 前缀锁序，loadEp 里再剥掉
        const chapters = {};
        for (let i = forward.length - 1; i >= 0; i--) chapters["c_" + forward[i].id] = forward[i].name;

        return new ComicDetails({
          title: title,
          subTitle: this._join([author, statusOk ? statusText : ""], " · "),
          cover: cover,
          tags: tags,
          chapters: forward.length ? chapters : null,
          description: description || latestChapter,
          updateTime: updateTime,
          url: this.baseUrl + "/comic.php?id=" + cid
        });
      });
    },

    // /chapter.php?id=<epId>：正文容器 section.comic-page-stream 内为 <img class="reading-image" src=...>
    loadEp: async (comicId, epId) => {
      let siteId = this._s(epId).trim();
      if (siteId.indexOf("c_") === 0) siteId = siteId.slice(2);
      if (!/^\d+$/.test(siteId)) return { images: [] };

      return await this._page("/chapter.php?id=" + encodeURIComponent(siteId), (doc) => {
        const imgs = doc.querySelectorAll(".comic-page-stream img");
        const images = [];
        if (imgs && typeof imgs.length === "number") {
          for (let i = 0; i < imgs.length; i++) {
            // 兜底：未来若改懒加载，可能落到 data-src / data-original
            let src = this._attr(imgs[i], "src") || this._attr(imgs[i], "data-src") || this._attr(imgs[i], "data-original");
            if (!src || src.indexOf("data:") === 0) continue;
            const abs = this._abs(src);
            if (abs && images.indexOf(abs) < 0) images.push(abs);
          }
        }
        return { images: images };
      });
    },

    /** 正文图 / 缩略图请求头（图床不校验 Referer，保留以兼容将来策略） */
    onImageLoad: (url) => ({ url: url, headers: { "User-Agent": GZ_UA, Referer: GZ_BASE + "/" } }),

    onThumbnailLoad: (url) => ({ url: url, headers: { "User-Agent": GZ_UA, Referer: GZ_BASE + "/" } }),

    /** 标签点击：tag= 在站内会 301，故所有命名空间统一走站内搜索；text/keyword 双键适配 */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      return t ? { page: "search", attributes: { text: t, keyword: t } } : null;
    }
  };

  /* ---------------- 账号（阅读无需登录，仅书架 / 历史同步用） ---------------- */

  account = {
    login: async (account, password) => {
      const body = "account=" + encodeURIComponent(this._s(account)) +
        "&password=" + encodeURIComponent(this._s(password)) + "&remember=1";
      const headers = {
        "User-Agent": GZ_UA,
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: this.baseUrl + "/login.php"
      };

      const res = await Network.post(this.baseUrl + "/login.php", headers, body);
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status !== 200 && status !== 302) throw new Error("登录请求失败：HTTP " + status);

      // 1) HTTP 200 也可能是失败，先看错误提示
      const errorMsg = this._dom(this._s(res.body), (doc) => {
        const alert = doc.querySelector(".form-alert.error") || doc.querySelector(".mobile-auth-alert.error");
        return alert ? this._text(alert) : "";
      });
      if (errorMsg) throw new Error(errorMsg);

      // 2) 再用个人中心反查登录态：未登录时页面含「未登录」
      const verify = await Network.get(this.baseUrl + "/user.php", this.siteHeaders);
      const verifyStatus = verify && typeof verify.status === "number" ? verify.status : 0;
      const verifyBody = this._s(verify && verify.body);
      if (verifyStatus === 200 && verifyBody && verifyBody.indexOf("未登录") < 0) return "登录成功";
      throw new Error("登录状态未确认，请改用网页登录（待实测确认）");
    },

    logout: async () => {
      try { await Network.get(this.baseUrl + "/logout.php", this.siteHeaders); } catch (e) { /* 仍清理本地 Cookie */ }
      try { Network.deleteCookies(this.baseUrl); } catch (e) { /* 宿主不支持时忽略 */ }
    },

    // 账号密码登录失败 / 站点改版时的降级方案
    loginWithWebview: {
      url: "https://www.guazimanhua.com/login.php",
      checkStatus: (url, title) => {
        const u = this._s(url);
        const t = this._s(title);
        return u.indexOf("/user.php") >= 0 || t.indexOf("个人中心") >= 0;
      }
    },

    registerWebsite: "https://www.guazimanhua.com/register.php"
  };

  /* ---------------- 内部工具：JSON-LD 兜底字段 ---------------- */

  /** 从 application/ld+json 取字段（支持 @graph），maxLen 用于截断日期 */
  _jsonLdField(doc, field, maxLen) {
    if (!doc) return "";
    let scripts = null;
    try { scripts = doc.querySelectorAll('script[type="application/ld+json"]'); } catch (e) { return ""; }
    if (!scripts || typeof scripts.length !== "number") return "";
    for (let i = 0; i < scripts.length; i++) {
      let data = null;
      try { data = JSON.parse(this._s(scripts[i].innerHTML)); } catch (e) { continue; }
      const list = Array.isArray(data) ? data : data && data["@graph"] ? data["@graph"] : [data];
      for (let j = 0; j < list.length; j++) {
        const item = list[j];
        if (!item || typeof item !== "object") continue;
        const v = item[field];
        if (v === undefined || v === null) continue;
        const sv = this._s(v);
        return maxLen ? sv.slice(0, maxLen) : sv;
      }
    }
    return "";
  }
}
