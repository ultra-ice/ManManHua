/**
 * 瓜子漫画 · Venera 漫画源
 * ==================================================================
 * 站点：https://www.guazimanhua.com/
 * 解析方式：2026-12 线上 HTML 全量实测（curl 直取 + 节点级核对）
 *
 * 【站点实测结论】
 *  1. 全站服务端渲染，列表 / 详情 / 章节图片全部直写在 HTML 里，无需执行 JS；
 *  2. 章节图片为 <img src="..."> 直链（img.guazicdn.com），无 Base64 / 无加密 /
 *     无二次 JSON 接口，懒加载只用 loading="lazy"，src 始终有值；
 *  3. 图床实测「不强校验 Referer」：带与不带 Referer 均返回 200 的 image/webp，
 *     本源仍附带 Referer/UA，仅为兼容将来可能收紧的防盗链；
 *  4. 详情页章节为「最新在前（倒序）」，本源在 loadInfo 中翻转为「旧 → 新」；
 *  5. 站点无付费章节、无章节锁，阅读不需要登录；
 *  6. 登录为表单 POST /login.php（account / password / remember），失败仍返回
 *     HTTP 200，必须解析 .form-alert.error / .mobile-auth-alert.error 文案；
 *  7. 同一页面常同时内嵌「桌面版 + 移动版」两份 DOM，本源一律优先取桌面版选择器，
 *     移动版只作兜底，避免重复抓取。
 *
 * 【标注「待实测」的位置】需要真机 / 有效账号才能确认，见各函数内注释。
 * ==================================================================
 */

const GZ_BASE = "https://www.guazimanhua.com";
const GZ_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

class GuazimanhuaSource extends ComicSource {
  name = "瓜子漫画";
  key = "guazimanhua";
  version = "1.1.0";
  minAppVersion = "1.10.0";
  url = "https://cdn.jsdelivr.net/gh/ultra-ice/ManManHua@main/sources/guazimanhua.js";

  /* ================================================================
   * 站点常量
   * ================================================================ */

  baseUrl = GZ_BASE;

  siteHeaders = {
    "User-Agent": GZ_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: GZ_BASE + "/"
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

  /** 安全读取节点文本（元素可能为 null，IPC 可能抛错） */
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

  /** 相对路径 → 绝对 URL */
  _abs(href) {
    const h = this._s(href).trim();
    if (!h) return "";
    if (/^https?:\/\//i.test(h)) return h;
    if (h.indexOf("//") === 0) return "https:" + h;
    if (h.charAt(0) === "/") return this.baseUrl + h;
    return this.baseUrl + "/" + h;
  }

  /** 从 /comic.php?id=123 或 /chapter.php?id=123 中提取数字 ID */
  _idOf(href, kind) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(new RegExp(kind + "\\.php\\?id=(\\d+)"));
    return m && m[1] ? m[1] : "";
  }

  /** 按 "/" 或 "·" 切分标签串（站点两种分隔符混用） */
  _splitTags(txt) {
    const s = this._s(txt);
    if (!s) return [];
    return s
      .split(/\s*[\/·|]\s*/)
      .map((x) => x.trim())
      .filter((x) => !!x);
  }

  /** 去掉行内图标字体的 ligature 文本，如 "schedule15:37 更新" → "15:37 更新" */
  _stripIconText(txt) {
    return this._s(txt)
      .replace(/^[A-Za-z_]+/, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** 把 "第 3 名" 之类的前缀计数拼成副标题 */
  _join(parts, sep) {
    const list = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._s(parts[i]).trim();
      if (v) list.push(v);
    }
    return list.join(sep || " · ");
  }

  /* ================================================================
   * 网络与 DOM
   * ================================================================ */

  /** GET 请求：校验状态码后返回 HTML 字符串 */
  async _get(path) {
    const p = this._s(path);
    const url = /^https?:\/\//i.test(p) ? p : this.baseUrl + (p.charAt(0) === "/" ? p : "/" + p);
    const res = await Network.get(url, this.siteHeaders);
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status === 404) {
      throw new Error("页面不存在（HTTP 404）：" + url);
    }
    if (status < 200 || status >= 300) {
      throw new Error("请求失败（HTTP " + status + "）：" + url);
    }
    const body = this._s(res.body);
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

  /**
   * 从分页容器读取最大页码。
   * 站点分页形如 <nav class="pagination"><a href="?page=711">711</a></nav>，
   * 数字锚点里包含「末页」页码，直接取最大值即可。
   */
  _maxPage(doc, selector) {
    let max = 1;
    if (!doc) return max;
    let links = null;
    try {
      links = doc.querySelectorAll(selector + " a");
    } catch (e) {
      return max;
    }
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

  /* ================================================================
   * 参数工具（分类 / 搜索共用）
   * ================================================================ */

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
   * Venera 传入的 options 可能是 null / 字符串 / 数组（甚至 Dart List 桥接对象），
   * 单项格式为 "值-显示名"，此处只取 "值" 段并按 k=v 解析。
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

  /* ================================================================
   * 列表解析器
   * ================================================================ */

  /**
   * 分类页 / 搜索页网格卡片 article.card
   * 实测结构：
   *   a.cover-wrap[href=/comic.php?id=N] > img.cover + span.score + span.genre(连载/完结)
   *   h3 > a            标题
   *   div.meta          "作者 · 题材 · 题材"
   */
  _parseGridCard(el) {
    if (!el) return null;
    const a = el.querySelector("a.cover-wrap") || el.querySelector("a");
    const id = this._idOf(this._attr(a, "href"), "comic");
    if (!id) return null;

    const img = el.querySelector("img.cover") || el.querySelector("img");
    const titleEl = el.querySelector("h3 a") || el.querySelector("h3") || a;
    const metaSegs = this._splitTags(this._text(el.querySelector(".meta")));
    // 实测 ≥3 段时首段为作者（如「之画文化 · 穿越 · 冒险」），否则整段视为题材
    const hasAuthor = metaSegs.length >= 3;
    const author = hasAuthor ? metaSegs[0] : "";
    const tags = hasAuthor ? metaSegs.slice(1) : metaSegs;

    const status = this._text(el.querySelector(".genre")); // 连载 / 完结 / 0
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
   * 首页「今日热门」卡片 article.comic-card（#hot 区）
   * 实测结构：a.hot-art > img.cover + span.hot-rank；h3 > a；p 为 "热血 / 玄幻"
   */
  _parseHotCard(el) {
    if (!el) return null;
    const a = el.querySelector("a.hot-art") || el.querySelector("a");
    const id = this._idOf(this._attr(a, "href"), "comic");
    if (!id) return null;

    const img = el.querySelector("img.cover") || el.querySelector("img");
    const titleEl = el.querySelector("h3 a") || el.querySelector("h3");
    const rank = this._text(el.querySelector(".hot-rank"));
    // 该卡片内唯一的 <p> 就是题材串（"热血 / 玄幻"），不用相邻兄弟选择器以兼容宿主解析器
    const tagText = this._text(el.querySelector("p"));

    const title = this._text(titleEl) || this._attr(img, "alt").replace(/漫画封面$/, "");
    if (!title) return null;

    return new Comic({
      id: id,
      title: title,
      subTitle: rank ? "TOP " + rank : "",
      cover: this._abs(this._attr(img, "src")),
      tags: this._splitTags(tagText),
      description: ""
    });
  }

  /**
   * 首页「本周热门」条目 article.pick-row（aside.today-panel 内）
   * 实测结构：a.pick-art > img.pick-cover + span.rank-badge；.pick-meta h3 a；.pick-meta p
   */
  _parsePickRow(el) {
    if (!el) return null;
    const a = el.querySelector("a.pick-art") || el.querySelector("a");
    const id = this._idOf(this._attr(a, "href"), "comic");
    if (!id) return null;

    const img = el.querySelector("img.pick-cover") || el.querySelector("img");
    const titleEl = el.querySelector(".pick-meta h3 a") || el.querySelector("h3 a");
    const rank = this._text(el.querySelector(".rank-badge"));
    const tagText = this._text(el.querySelector(".pick-meta p"));

    const title = this._text(titleEl) || this._attr(img, "alt").replace(/漫画封面$/, "");
    if (!title) return null;

    return new Comic({
      id: id,
      title: title,
      subTitle: rank ? "本周 #" + rank : "",
      cover: this._abs(this._attr(img, "src")),
      tags: this._splitTags(tagText),
      description: ""
    });
  }

  /**
   * 更新条目：两种情况共用一套解析
   *  - /update.php：article.timeline-item > .time-cell + .update-card
   *  - 首页 #latest：article.update-card（无 .time-cell，时间在 .update-foot）
   * 实测结构：a.update-card-cover[href] > img；.title-line h2 a；.chapter-row a(章节) +
   *          a.tag(题材)；.desc；.update-time
   */
  _parseUpdate(el) {
    if (!el) return null;
    const card = el.querySelector(".update-card") || el;
    const coverA = card.querySelector("a.update-card-cover") || card.querySelector("a");
    const id = this._idOf(this._attr(coverA, "href"), "comic");
    if (!id) return null;

    const img = card.querySelector("img");
    const titleEl =
      card.querySelector(".title-line h2 a") || card.querySelector("h2 a") || card.querySelector("h3 a");
    const chapterA = card.querySelector(".chapter-row a");
    const chapterName = this._text(chapterA);
    const desc = this._text(card.querySelector(".desc")) || this._text(card.querySelector(".update-desc"));

    const tags = [];
    const tagEls = card.querySelectorAll(".chapter-row a.tag");
    if (tagEls && typeof tagEls.length === "number") {
      for (let i = 0; i < tagEls.length; i++) {
        const t = this._text(tagEls[i]);
        if (t && tags.indexOf(t) < 0) tags.push(t);
      }
    }

    // 时间：时间线用 .time-cell，首页卡片用 .update-foot，兜底 .update-time
    let time = "";
    const cell = el.querySelector(".time-cell");
    if (cell) {
      time = this._join([this._text(cell.querySelector("span")), this._text(cell.querySelector("strong"))], " ");
    }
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

  /**
   * 排行榜行 article.table-row（/top.php）
   * 实测结构：span.rank-num；a.comic-cell[href] > img.cover + b(标题) + span(简介)；
   *          a > small("穿越 / 冒险")；span.hot(热度)
   */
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

  /**
   * 首页排行榜列表项（section.rank-card > ol > li）
   * 该区域只有文字没有封面，因此 cover 留空由宿主显示占位图。
   */
  _parseRankLi(el) {
    if (!el) return null;
    const a = el.querySelector("a.rank-name") || el.querySelector("a");
    const id = this._idOf(this._attr(a, "href"), "comic");
    if (!id) return null;

    const rank = this._text(el.querySelector(".rank-num"));
    const score = this._text(el.querySelector(".rank-hot"));
    const title = this._text(a);
    if (!title) return null;

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join([rank ? "第 " + rank + " 名" : "", score ? "评分 " + score : ""], " · "),
      cover: "",
      tags: [],
      description: ""
    });
  }

  /* ================================================================
   * 探索页
   * ================================================================ */

  explore = [
    {
      // 最近更新：/update.php?page=N，实测每页 30 条、共 4 页滚动窗口
      title: "最近更新",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const html = await this._get("/update.php?page=" + p);
        const doc = new HtmlDocument(html);
        try {
          const comics = this._collect(doc.querySelectorAll("article.timeline-item"), (n) => this._parseUpdate(n));
          return { comics: comics, maxPage: this._maxPage(doc, "nav.pagination") };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 首页聚合：今日热门 / 本周热门 / 最近更新 / 人气榜 前 10
      title: "首页精选",
      type: "multiPartPage",
      load: async () => {
        const html = await this._get("/");
        const doc = new HtmlDocument(html);
        try {
          const parts = [];

          const hot = this._collect(doc.querySelectorAll("#hot article.comic-card"), (n) => this._parseHotCard(n));
          if (hot.length) {
            parts.push({ title: "今日热门", comics: hot, viewMore: "category:全部@sort=daily" });
          }

          const picks = this._collect(
            doc.querySelectorAll("aside.today-panel article.pick-row"),
            (n) => this._parsePickRow(n)
          );
          if (picks.length) {
            parts.push({ title: "本周热门", comics: picks, viewMore: "category:全部@sort=hits" });
          }

          const updates = this._collect(
            doc.querySelectorAll("#latest article.update-card"),
            (n) => this._parseUpdate(n)
          );
          if (updates.length) {
            parts.push({ title: "最近更新", comics: updates, viewMore: null });
          }

          const rankCard = doc.querySelector(".rank-grid .rank-card");
          if (rankCard) {
            const ranks = this._collect(rankCard.querySelectorAll("li"), (n) => this._parseRankLi(n));
            if (ranks.length) {
              parts.push({ title: "人气榜 TOP10", comics: ranks, viewMore: null });
            }
          }

          return parts;
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 人气总榜：/top.php（实测无分页）
      title: "人气榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/top.php");
        const doc = new HtmlDocument(html);
        try {
          const comics = this._collect(doc.querySelectorAll("article.table-row"), (n) => this._parseRankRow(n));
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 新作榜：/top.php?type=new（实测内容与默认榜不同）
      title: "新作榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/top.php?type=new");
        const doc = new HtmlDocument(html);
        try {
          const comics = this._collect(doc.querySelectorAll("article.table-row"), (n) => this._parseRankRow(n));
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 分类精选：/category.php?sort=daily&page=N，每页 36 条
      title: "分类精选",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const html = await this._get("/category.php?sort=daily&page=" + p);
        const doc = new HtmlDocument(html);
        try {
          const comics = this._collect(doc.querySelectorAll("section.grid article.card"), (n) => this._parseGridCard(n));
          return { comics: comics, maxPage: this._maxPage(doc, "nav.pager") };
        } finally {
          doc.dispose();
        }
      }
    }
  ];

  /* ================================================================
   * 分类页
   * —— Venera 的 category.parts 一次只能携带一个 param，因此「题材 cid」
   *    放在 parts 里；「地区 / 受众 / 进度 / 排序」放在 categoryComics.optionList，
   *    由 App 以多选数组一并传入，实现真正的多维组合筛选。
   * ================================================================ */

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

  /* ================================================================
   * 分类结果 & 排行榜
   * ================================================================ */

  categoryComics = {
    optionList: [
      {
        label: "地区",
        options: ["-全部", "city=42-大陆", "city=43-欧美", "city=77-中国港台", "city=78-日韩", "city=338-国漫"]
      },
      {
        label: "受众",
        options: ["-全部", "audience=1-男频", "audience=2-女频"]
      },
      {
        label: "进度",
        options: ["-全部", "is_end=2-连载中", "is_end=1-已完结"]
      },
      {
        label: "排序",
        options: ["-默认", "sort=daily-今日热门", "sort=hits-人气", "sort=update-最新更新", "sort=score-评分"]
      }
    ],

    /**
     * 分类结果：GET /category.php?<param>&<options>&page=N
     * @param {string} category 分类名（本源的 load 只用 param，不依赖 category）
     * @param {string|null} param 形如 "cid=25"
     * @param {string[]|null} options 各分组选中值
     * @param {number} page 1 起
     */
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);
      params.page = String(Math.max(1, Number(page) || 1));

      const html = await this._get("/category.php" + this._query(params));
      const doc = new HtmlDocument(html);
      try {
        const comics = this._collect(doc.querySelectorAll("section.grid article.card"), (n) => this._parseGridCard(n));
        return { comics: comics, maxPage: this._maxPage(doc, "nav.pager") };
      } finally {
        doc.dispose();
      }
    },

    ranking: {
      // 单选项必须是 "值-显示名" 的字符串，宿主会按第一个 "-" 切分
      options: [
        "all-人气总榜",
        "type=new-新作榜",
        "type=fav-收藏榜",
        "type=sale-畅销榜",
        "period=today-今日榜",
        "period=week-本周榜",
        "period=month-本月榜"
      ],
      /** 排行榜：GET /top.php?<option>，实测无分页 */
      load: async (option, page) => {
        const params = {};
        if (typeof option === "string" && option) {
          const parsed = this._parseParams(option);
          for (const k in parsed) {
            if (Object.prototype.hasOwnProperty.call(parsed, k)) params[k] = parsed[k];
          }
        }
        const html = await this._get("/top.php" + this._query(params));
        const doc = new HtmlDocument(html);
        try {
          const comics = this._collect(doc.querySelectorAll("article.table-row"), (n) => this._parseRankRow(n));
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    }
  };

  /* ================================================================
   * 搜索：GET /category.php?keyword=<编码>&page=N（实测与分类共用渲染）
   * ================================================================ */

  search = {
    optionList: [
      {
        label: "排序",
        options: ["-默认", "sort=update-最新更新", "sort=hits-人气", "sort=daily-今日热门", "sort=score-评分"]
      }
    ],

    load: async (keyword, options, page) => {
      const params = { keyword: this._s(keyword) };
      this._applyOptions(params, options);
      params.page = String(Math.max(1, Number(page) || 1));

      const html = await this._get("/category.php" + this._query(params));
      const doc = new HtmlDocument(html);
      try {
        const comics = this._collect(doc.querySelectorAll("section.grid article.card"), (n) => this._parseGridCard(n));
        // 无结果时站点会输出「当前筛选暂无漫画…」，此处返回空数组即可，由宿主提示
        return { comics: comics, maxPage: this._maxPage(doc, "nav.pager") };
      } finally {
        doc.dispose();
      }
    }
  };

  /* ================================================================
   * 详情 / 章节 / 图片
   * ================================================================ */

  comic = {
    idMatch: "comic\\.php\\?id=\\d+",

    link: {
      domains: ["www.guazimanhua.com", "guazimanhua.com"],
      linkToId: (url) => {
        const id = this._idOf(url, "comic");
        return id ? id : null;
      }
    },

    /**
     * 详情页解析。
     * 实测关键节点：
     *   h1#cinema-title                                  标题（唯一）
     *   img.cover.cinema-cover                           封面
     *   .cinema-info .meta > a.badge(题材) + span.badge(状态，可能是 "0")
     *   .cinema-info p                                   简介
     *   .cinema-strip > div > span(标签) + b(值)          作者/分类/题材/热度/最新
     *   .geo-summary-panel article > b(项名) + p(内容)     "阅读状态 → 最近记录日期为 YYYY-MM-DD"
     *   .all-chapter-grid a[href=/chapter.php?id=N]      章节，站点为「新 → 旧」
     * JSON-LD（application/ld+json）作为日期 / 作者的兜底来源。
     */
    loadInfo: async (id) => {
      const cid = this._s(id).trim();
      if (!cid) throw new Error("瓜子漫画：缺少作品 ID");

      const html = await this._get("/comic.php?id=" + encodeURIComponent(cid));
      const doc = new HtmlDocument(html);
      try {
        const title = this._text(doc.querySelector("#cinema-title"));
        if (!title) throw new Error("瓜子漫画：详情页未解析到标题（页面结构可能已变更）");

        const cover = this._abs(this._attr(doc.querySelector("img.cinema-cover"), "src"));
        const description = this._text(doc.querySelector(".cinema-info p"));

        // ---- 标签：题材来自 a.badge，状态只认「连载 / 完结」，避免把 "0" 当状态
        const tags = {};
        const genreBadges = doc.querySelectorAll(".cinema-info .meta a.badge");
        const genres = [];
        if (genreBadges && typeof genreBadges.length === "number") {
          for (let i = 0; i < genreBadges.length; i++) {
            const g = this._text(genreBadges[i]);
            if (g && genres.indexOf(g) < 0) genres.push(g);
          }
        }
        if (genres.length) tags["题材"] = genres;

        const statusText = this._text(doc.querySelector(".cinema-info .meta span.badge"));
        if (/^(连载|完结|已完结|暂停)/.test(statusText)) {
          tags["状态"] = [statusText];
        }

        // ---- .cinema-strip：作者 / 分类 / 题材 / 热度 / 最新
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
              const names = value
                .split(/[,，]/)
                .map((s) => s.trim())
                .filter((s) => !!s);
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

        // ---- 更新时间：优先正文「最近记录日期」，兜底 JSON-LD dateModified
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

        // ---- 章节：桌面网格优先，移动网格兜底；站点为倒序，反转为「旧 → 新」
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

        // 注意：纯数字 key 在 JS 对象里会被强制按数值升序枚举，插入顺序无效，
        // 因此加 "c_" 前缀锁定顺序，loadEp 里再剥掉。站点倒序 → 反转即正序。
        const chapters = {};
        for (let i = forward.length - 1; i >= 0; i--) {
          chapters["c_" + forward[i].id] = forward[i].name;
        }

        return new ComicDetails({
          title: title,
          subTitle: this._join([author, statusText.match(/^(连载|完结|已完结|暂停)/) ? statusText : ""], " · "),
          cover: cover,
          tags: tags,
          chapters: forward.length ? chapters : null,
          description: description || latestChapter,
          updateTime: updateTime,
          url: this.baseUrl + "/comic.php?id=" + cid
        });
      } finally {
        doc.dispose();
      }
    },

    /**
     * 章节图片：/chapter.php?id=<epId>
     * 实测正文容器 section.comic-page-stream 内为 <img id="page-N" class="reading-image"
     * src="https://img.guazicdn.com/...">，按 data-page 顺序排列，无懒加载占位属性。
     */
    loadEp: async (comicId, epId) => {
      let siteId = this._s(epId).trim();
      if (siteId.indexOf("c_") === 0) siteId = siteId.slice(2);
      if (!/^\d+$/.test(siteId)) return { images: [] };

      const html = await this._get("/chapter.php?id=" + encodeURIComponent(siteId));
      const doc = new HtmlDocument(html);
      try {
        const imgs = doc.querySelectorAll(".comic-page-stream img");
        const images = [];
        if (imgs && typeof imgs.length === "number") {
          for (let i = 0; i < imgs.length; i++) {
            let src = this._attr(imgs[i], "src");
            // 兜底：未来若改懒加载，可能落到 data-src / data-original
            if (!src) src = this._attr(imgs[i], "data-src");
            if (!src) src = this._attr(imgs[i], "data-original");
            if (!src || src.indexOf("data:") === 0) continue;
            const abs = this._abs(src);
            if (abs && images.indexOf(abs) < 0) images.push(abs);
          }
        }
        return { images: images };
      } finally {
        doc.dispose();
      }
    },

    /** 正文图片请求头：实测图床不校验 Referer，保留以兼容将来策略 */
    onImageLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": GZ_UA,
        Referer: GZ_BASE + "/"
      }
    }),

    /** 封面/缩略图独立配置（不会继承正文请求头） */
    onThumbnailLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": GZ_UA,
        Referer: GZ_BASE + "/"
      }
    }),

    /**
     * 标签点击。
     * 返回 PageJumpTarget；「题材」类标签在站内对应 cid，这里统一转为关键词搜索，
     * 兼容性最好（tag=xxx 在站点会 301 跳转到 cid，不适合直接拼查询串）。
     * 同时给出 text / keyword 两个键，适配不同版本的搜索页取值。
     */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      if (!t) return null;
      if (namespace === "作者") {
        return { page: "search", attributes: { text: t, keyword: t } };
      }
      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /* ================================================================
   * 账号（站点阅读无需登录，此段仅供书架 / 历史同步场景）
   * 实测：POST /login.php，字段 account / password / remember；
   *      失败仍返回 HTTP 200，需解析 .form-alert.error（桌面）或
   *      .mobile-auth-alert.error（移动）；匿名访问会下发 guazi_pc_identifier。
   * 待实测：成功后的跳转与 Session Cookie 名称（需真实账号）。
   * ================================================================ */

  account = {
    login: async (account, password) => {
      const body =
        "account=" +
        encodeURIComponent(this._s(account)) +
        "&password=" +
        encodeURIComponent(this._s(password)) +
        "&remember=1";

      const headers = {
        "User-Agent": GZ_UA,
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: this.baseUrl + "/login.php"
      };

      const res = await Network.post(this.baseUrl + "/login.php", headers, body);
      const status = res && typeof res.status === "number" ? res.status : 0;
      if (status !== 200 && status !== 302) {
        throw new Error("登录请求失败：HTTP " + status);
      }

      // 1) 先看是否有错误提示（HTTP 200 也可能是失败）
      const doc = new HtmlDocument(this._s(res.body));
      let errorMsg = "";
      try {
        const alert =
          doc.querySelector(".form-alert.error") || doc.querySelector(".mobile-auth-alert.error");
        if (alert) errorMsg = this._text(alert);
      } finally {
        doc.dispose();
      }
      if (errorMsg) throw new Error(errorMsg);

      // 2) 再用个人中心反查登录态：未登录时页面含「未登录」
      const verify = await Network.get(this.baseUrl + "/user.php", this.siteHeaders);
      const verifyStatus = verify && typeof verify.status === "number" ? verify.status : 0;
      const verifyBody = this._s(verify && verify.body);
      if (verifyStatus === 200 && verifyBody && verifyBody.indexOf("未登录") < 0) {
        return "登录成功";
      }
      throw new Error("登录状态未确认，请改用网页登录（待实测确认）");
    },

    logout: async () => {
      try {
        await Network.get(this.baseUrl + "/logout.php", this.siteHeaders);
      } catch (e) {
        /* 退出接口异常时仍然清理本地 Cookie */
      }
      try {
        Network.deleteCookies(this.baseUrl);
      } catch (e) {
        /* 宿主不支持时忽略 */
      }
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

  /* ================================================================
   * 内部工具：JSON-LD 兜底字段
   * ================================================================ */

  /** 从 application/ld+json 中取字段（支持 @graph 结构），maxLen 用于截断日期 */
  _jsonLdField(doc, field, maxLen) {
    if (!doc) return "";
    let scripts = null;
    try {
      scripts = doc.querySelectorAll('script[type="application/ld+json"]');
    } catch (e) {
      return "";
    }
    if (!scripts || typeof scripts.length !== "number") return "";
    for (let i = 0; i < scripts.length; i++) {
      let data = null;
      try {
        data = JSON.parse(this._s(scripts[i].innerHTML));
      } catch (e) {
        continue;
      }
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
