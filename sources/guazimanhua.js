/**
 * 瓜子漫画 Venera 漫画源
 * ------------------------------------------------------------------
 * 站点：https://www.guazimanhua.com/
 * 依据：《瓜子漫画网站解析报告》（同目录 ../瓜子漫画网站解析报告.md）
 *
 * 站点特征：
 *  - 全站服务端渲染，列表 / 详情 / 章节图片均直接写在 HTML 中，无需执行 JS；
 *  - 章节图片为 <img src="..."> 直链（img.guazicdn.com），无加密/Base64/二次接口；
 *  - 图片 CDN 实测不强制 Referer，但保留 Referer/UA 以降低未来风控影响；
 *  - 章节目录在站点为「最新在前」，本源在 loadInfo 中反转为「旧 → 新」；
 *  - 登录为表单 POST /login.php，失败仍返回 200，需解析 .form-alert.error 文案。
 *
 * 注意：标注「待实测」的位置请在 Venera 真机/调试器中用有效账号或真实章节复核。
 * ------------------------------------------------------------------
 */
class GuazimanhuaSource extends ComicSource {
  name = "瓜子漫画";
  key = "guazimanhua";
  version = "1.0.0";
  // 依据 VeneraNext 编写指南显式填写；旧版 Venera 实测通过后可下调。
  minAppVersion = "1.16.0";
  url = "https://cdn.jsdelivr.net/gh/ultra-ice/ManManHua@main/sources/guazimanhua.js";
  baseUrl = "https://www.guazimanhua.com";

  headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Referer": "https://www.guazimanhua.com/"
  };

  /* ============================================================
   * 通用工具方法（原型方法，回调里通过 this 调用）
   * ============================================================ */

  /** GET 并校验状态码，返回 body 字符串 */
  async _get(path) {
    const url = String(path || "").startsWith("http")
      ? String(path)
      : this.baseUrl + String(path || "/");
    const res = await Network.get(url, this.headers);
    if (!res || res.status !== 200) {
      throw new Error("HTTP " + (res ? res.status : "null") + " @ " + url);
    }
    return res.body || "";
  }

  /** 安全读取节点文本 */
  _text(el) {
    if (!el || typeof el.text === "undefined" || el.text === null) return "";
    return String(el.text).trim();
  }

  /** 安全读取节点属性（Venera 用 attributes 而非 getAttribute） */
  _attr(el, name) {
    if (!el || !el.attributes) return "";
    const v = el.attributes[name];
    return v === undefined || v === null ? "" : String(v);
  }

  /** 相对路径转绝对 URL */
  _abs(href) {
    const h = String(href || "").trim();
    if (!h) return "";
    if (h.indexOf("http://") === 0 || h.indexOf("https://") === 0) return h;
    if (h.indexOf("//") === 0) return "https:" + h;
    return this.baseUrl + (h.charAt(0) === "/" ? h : "/" + h);
  }

  /** 从 /comic.php?id=123 或 /chapter.php?id=123 中提取数字 ID */
  _idFromHref(href, kind) {
    const h = String(href || "");
    const m = h.match(new RegExp(kind + "\\.php\\?id=(\\d+)"));
    return m ? m[1] : "";
  }

  /** 解析 "cid=25&sort=hits" 形式的参数串，带容错 */
  _parseParams(str) {
    const out = {};
    const s = String(str || "");
    const pairs = s.split("&");
    for (const pair of pairs) {
      if (!pair) continue;
      const i = pair.indexOf("=");
      if (i < 0) continue;
      let k = pair.slice(0, i);
      let v = pair.slice(i + 1);
      try {
        k = decodeURIComponent(k);
        v = decodeURIComponent(v);
      } catch (e) {
        // 非法百分号编码时保留原值
      }
      out[k] = v;
    }
    return out;
  }

  /** 对象转查询串（自动编码，空值跳过） */
  _query(params) {
    const parts = [];
    for (const k in params) {
      const v = params[k];
      if (v === undefined || v === null || v === "") continue;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
    }
    return parts.length ? "?" + parts.join("&") : "";
  }

  /**
   * 将 Venera 筛选项（"值-显示名" 字符串数组）合并到参数对象。
   * 例："sort=daily-今日热门" -> {sort: "daily"}；"-默认" 忽略。
   */
  _applyOptions(params, options) {
    if (!options) return;
    const list = Array.isArray(options) ? options : [options];
    for (const item of list) {
      if (!item) continue;
      const s = String(item);
      const dash = s.indexOf("-");
      const frag = dash > 0 ? s.slice(0, dash) : s;
      if (!frag) continue;
      const parsed = this._parseParams(frag);
      for (const k in parsed) params[k] = parsed[k];
    }
  }

  /** 从分页容器读取最大页码；没有数字页码时返回 1 */
  _maxPage(doc, selector) {
    const links = doc.querySelectorAll(selector + " a");
    let max = 1;
    if (!links) return max;
    for (const a of links) {
      const t = this._text(a);
      if (/^\d+$/.test(t)) {
        const n = parseInt(t, 10);
        if (n > max) max = n;
      }
    }
    return max;
  }

  /** 解析分类/搜索卡片 article.card */
  _parseCard(el) {
    if (!el) return null;
    const a = el.querySelector("a.cover-wrap") || el.querySelector("a");
    const id = this._idFromHref(this._attr(a, "href"), "comic");
    if (!id) return null;
    const img = el.querySelector("img.cover") || el.querySelector("img");
    const titleEl = el.querySelector("h3 a") || el.querySelector("h2 a") || a;
    const genre = this._text(el.querySelector(".genre"));
    const cover = this._abs(this._attr(img, "src"));
    const tags = [];
    if (genre) tags.push(genre);
    return new Comic({
      id: id,
      title: this._text(titleEl) || this._attr(img, "alt").replace(/漫画封面$/, ""),
      cover: cover,
      subtitle: this._text(el.querySelector(".meta")),
      tags: tags
    });
  }

  /** 解析更新页文章 article.timeline-item（桌面） */
  _parseUpdate(el) {
    if (!el) return null;
    const card = el.querySelector(".update-card") || el;
    const coverA =
      card.querySelector("a.update-card-cover") || card.querySelector("a");
    const id = this._idFromHref(this._attr(coverA, "href"), "comic");
    if (!id) return null;
    const img = card.querySelector("img");
    const titleEl = card.querySelector(".title-line h2 a") || card.querySelector("h2 a");
    const chapterA = card.querySelector(".chapter-row a");
    const chapterId = this._idFromHref(this._attr(chapterA, "href"), "chapter");
    const chapterName = this._text(chapterA);
    const time = this._text(card.querySelector(".update-time"));
    const tagEls = card.querySelectorAll(".chapter-row a.tag");
    const tags = [];
    if (tagEls) {
      for (const t of tagEls) {
        const v = this._text(t);
        if (v) tags.push(v);
      }
    }
    let subtitle = chapterName || "";
    if (time) subtitle += (subtitle ? " · " : "") + time;
    return new Comic({
      id: id,
      title: this._text(titleEl) || this._attr(img, "alt").replace(/最新更新封面$/, ""),
      cover: this._abs(this._attr(img, "src")),
      subtitle: subtitle,
      tags: tags,
      description: this._text(card.querySelector(".desc"))
    });
  }

  /** 解析排行榜行 article.table-row */
  _parseRank(el) {
    if (!el) return null;
    const a = el.querySelector("a.comic-cell") || el.querySelector("a");
    const id = this._idFromHref(this._attr(a, "href"), "comic");
    if (!id) return null;
    const img = el.querySelector("img.cover") || el.querySelector("img");
    const titleEl = el.querySelector("a.comic-cell b") || el.querySelector("b");
    const rank = this._text(el.querySelector(".rank-num"));
    const hot = this._text(el.querySelector(".hot"));
    const genreEl = el.querySelector("small");
    const tags = [];
    const g = this._text(genreEl);
    if (g) tags.push(g);
    let subtitle = rank ? "第 " + rank + " 名" : "";
    if (hot) subtitle += (subtitle ? " · 热度 " : "热度 ") + hot;
    return new Comic({
      id: id,
      title: this._text(titleEl),
      cover: this._abs(this._attr(img, "src")),
      subtitle: subtitle,
      tags: tags
    });
  }

  /** 从详情页 JSON-LD 里取 dateModified（DOM 日期缺失时的兜底） */
  _jsonLdUpdateTime(doc) {
    const scripts = doc.querySelectorAll("script");
    if (!scripts) return "";
    for (const s of scripts) {
      if (this._attr(s, "type") !== "application/ld+json") continue;
      try {
        const data = JSON.parse(s.innerHTML);
        const list = Array.isArray(data)
          ? data
          : data && data["@graph"]
          ? data["@graph"]
          : [data];
        for (const item of list) {
          if (item && item.dateModified) {
            return String(item.dateModified).slice(0, 10);
          }
        }
      } catch (e) {
        // 忽略非法 JSON
      }
    }
    return "";
  }

  /* ============================================================
   * 探索页
   * ============================================================ */

  explore = [
    {
      // 最近更新：/update.php?page=N，每页 30 条
      title: "最近更新",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const html = await this._get("/update.php?page=" + p);
        const doc = new HtmlDocument(html);
        try {
          const nodes = doc.querySelectorAll("article.timeline-item");
          const comics = [];
          if (nodes) {
            for (const n of nodes) {
              const c = this._parseUpdate(n);
              if (c) comics.push(c);
            }
          }
          return { comics: comics, maxPage: this._maxPage(doc, "nav.pagination") };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 人气榜：/top.php（无分页）
      title: "人气榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/top.php");
        const doc = new HtmlDocument(html);
        try {
          const nodes = doc.querySelectorAll("article.table-row");
          const comics = [];
          if (nodes) {
            for (const n of nodes) {
              const c = this._parseRank(n);
              if (c) comics.push(c);
            }
          }
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 新作榜：/top.php?type=new
      title: "新作榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/top.php?type=new");
        const doc = new HtmlDocument(html);
        try {
          const nodes = doc.querySelectorAll("article.table-row");
          const comics = [];
          if (nodes) {
            for (const n of nodes) {
              const c = this._parseRank(n);
              if (c) comics.push(c);
            }
          }
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 收藏榜：/top.php?type=fav　（待实测：内容是否随 type 变化）
      title: "收藏榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/top.php?type=fav");
        const doc = new HtmlDocument(html);
        try {
          const nodes = doc.querySelectorAll("article.table-row");
          const comics = [];
          if (nodes) {
            for (const n of nodes) {
              const c = this._parseRank(n);
              if (c) comics.push(c);
            }
          }
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 分类精选：/category.php?sort=daily&page=N
      title: "分类精选",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const html = await this._get("/category.php?sort=daily&page=" + p);
        const doc = new HtmlDocument(html);
        try {
          const nodes = doc.querySelectorAll("section.grid article.card");
          const comics = [];
          if (nodes) {
            for (const n of nodes) {
              const c = this._parseCard(n);
              if (c) comics.push(c);
            }
          }
          return { comics: comics, maxPage: this._maxPage(doc, "nav.pager") };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      // 首页推荐：多分区（无 viewMore，避免跳转目标格式版本差异）
      title: "首页推荐",
      type: "multiPartPage",
      load: async () => {
        const html = await this._get("/");
        const doc = new HtmlDocument(html);
        try {
          const hotNodes = doc.querySelectorAll("#hot article.comic-card");
          const pickNodes = doc.querySelectorAll(".today-panel article.pick-row");
          const hot = [];
          const picks = [];
          if (hotNodes) {
            for (const n of hotNodes) {
              const c = this._parseCard(n);
              if (c) hot.push(c);
            }
          }
          if (pickNodes) {
            for (const n of pickNodes) {
              const c = this._parseCard(n);
              if (c) picks.push(c);
            }
          }
          const result = [];
          if (hot.length) result.push({ title: "今日热门", comics: hot });
          if (picks.length) result.push({ title: "本周热门", comics: picks });
          return result;
        } finally {
          doc.dispose();
        }
      }
    }
  ];

  /* ============================================================
   * 分类与分类结果
   * category 的 param 直接编码为查询串片段（如 cid=25&is_end=2）
   * ============================================================ */

  category = {
    title: "瓜子漫画分类",
    parts: [
      {
        name: "题材",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部漫画", param: "" } } },
          { label: "耽美", target: { page: "category", attributes: { category: "耽美", param: "cid=41" } } },
          { label: "恋爱", target: { page: "category", attributes: { category: "恋爱", param: "cid=9" } } },
          { label: "校园", target: { page: "category", attributes: { category: "校园", param: "cid=29" } } },
          { label: "霸总", target: { page: "category", attributes: { category: "霸总", param: "cid=5" } } },
          { label: "都市", target: { page: "category", attributes: { category: "都市", param: "cid=42" } } },
          { label: "穿越", target: { page: "category", attributes: { category: "穿越", param: "cid=8" } } },
          { label: "古风", target: { page: "category", attributes: { category: "古风", param: "cid=23" } } },
          { label: "玄幻", target: { page: "category", attributes: { category: "玄幻", param: "cid=25" } } },
          { label: "奇幻", target: { page: "category", attributes: { category: "奇幻", param: "cid=31" } } },
          { label: "科幻", target: { page: "category", attributes: { category: "科幻", param: "cid=22" } } },
          { label: "灵异", target: { page: "category", attributes: { category: "灵异", param: "cid=21" } } },
          { label: "动作", target: { page: "category", attributes: { category: "动作", param: "cid=54" } } },
          { label: "悬疑", target: { page: "category", attributes: { category: "悬疑", param: "cid=11" } } },
          { label: "冒险", target: { page: "category", attributes: { category: "冒险", param: "cid=30" } } },
          { label: "搞笑", target: { page: "category", attributes: { category: "搞笑", param: "cid=15" } } },
          { label: "热血", target: { page: "category", attributes: { category: "热血", param: "cid=13" } } },
          { label: "恐怖", target: { page: "category", attributes: { category: "恐怖", param: "cid=14" } } },
          { label: "系统", target: { page: "category", attributes: { category: "系统", param: "cid=148" } } },
          { label: "逆袭", target: { page: "category", attributes: { category: "逆袭", param: "cid=97" } } },
          { label: "脑洞", target: { page: "category", attributes: { category: "脑洞", param: "cid=55" } } },
          { label: "复仇", target: { page: "category", attributes: { category: "复仇", param: "cid=61" } } },
          { label: "真人", target: { page: "category", attributes: { category: "真人", param: "cid=17" } } },
          { label: "其它", target: { page: "category", attributes: { category: "其它", param: "cid=27" } } }
        ]
      },
      {
        name: "地区",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部地区", param: "" } } },
          { label: "大陆", target: { page: "category", attributes: { category: "大陆", param: "city=42" } } },
          { label: "欧美", target: { page: "category", attributes: { category: "欧美", param: "city=43" } } },
          { label: "港台", target: { page: "category", attributes: { category: "港台", param: "city=77" } } },
          { label: "日韩", target: { page: "category", attributes: { category: "日韩", param: "city=78" } } },
          { label: "国漫", target: { page: "category", attributes: { category: "国漫", param: "city=338" } } }
        ]
      },
      {
        name: "受众",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部受众", param: "" } } },
          { label: "男频", target: { page: "category", attributes: { category: "男频", param: "audience=1" } } },
          { label: "女频", target: { page: "category", attributes: { category: "女频", param: "audience=2" } } }
        ]
      },
      {
        name: "进度",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部进度", param: "" } } },
          { label: "连载中", target: { page: "category", attributes: { category: "连载中", param: "is_end=2" } } },
          { label: "已完结", target: { page: "category", attributes: { category: "已完结", param: "is_end=1" } } }
        ]
      }
    ],
    enableRankingPage: true
  };

  categoryComics = {
    optionList: [
      {
        label: "排序",
        options: [
          "-默认",
          "sort=daily-今日热门",
          "sort=hits-人气",
          "sort=update-更新",
          "sort=score-评分"
        ]
      }
    ],

    /** 分类结果：GET /category.php?<param>&<options>&page=N */
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);
      const p = Math.max(1, Number(page) || 1);
      params.page = String(p);
      const html = await this._get("/category.php" + this._query(params));
      const doc = new HtmlDocument(html);
      try {
        const nodes = doc.querySelectorAll("section.grid article.card");
        const comics = [];
        if (nodes) {
          for (const n of nodes) {
            const c = this._parseCard(n);
            if (c) comics.push(c);
          }
        }
        return { comics: comics, maxPage: this._maxPage(doc, "nav.pager") };
      } finally {
        doc.dispose();
      }
    },

    /** 排行榜：GET /top.php?type=...&period=...，站点无分页 */
    ranking: {
      // 【兼容修复 / NoSuchMethodError】
      // Venera 的 Dart 层在解析 categoryComics.ranking.options 时，会对数组里
      // 的每一个元素直接调用 option.contains("-") 并按 "-" 切成
      // 「加载值-显示名」。因此这里必须是扁平的字符串数组；原先写成
      // [{label, options}] 对象（2 个键的 Map）会被 Dart 当成 Map，
      // 在「添加源」阶段就抛出 _Map<String, dynamic> has no instance method 'contains'。
      options: [
        "type=-全站人气榜",
        "type=new-新作榜",
        "type=fav-收藏榜",
        "type=sale-畅销榜",
        "period=today-今日榜",
        "period=week-近7天榜",
        "period=month-近30天榜"
      ],
      load: async (option, page) => {
        const params = {};
        if (Array.isArray(option)) {
          this._applyOptions(params, option);
        } else if (typeof option === "string") {
          this._applyOptions(params, [option]);
        } else if (option && typeof option === "object") {
          for (const k in option) {
            if (option[k] !== undefined && option[k] !== null && option[k] !== "") {
              params[k] = option[k];
            }
          }
        }
        const html = await this._get("/top.php" + this._query(params));
        const doc = new HtmlDocument(html);
        try {
          const nodes = doc.querySelectorAll("article.table-row");
          const comics = [];
          if (nodes) {
            for (const n of nodes) {
              const c = this._parseRank(n);
              if (c) comics.push(c);
            }
          }
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    }
  };

  /* ============================================================
   * 搜索：GET /category.php?keyword=<编码>&page=N
   * ============================================================ */

  search = {
    optionList: [],
    load: async (keyword, options, page) => {
      const params = { keyword: keyword || "" };
      this._applyOptions(params, options);
      const p = Math.max(1, Number(page) || 1);
      params.page = String(p);
      const html = await this._get("/category.php" + this._query(params));
      const doc = new HtmlDocument(html);
      try {
        const nodes = doc.querySelectorAll("section.grid article.card");
        const comics = [];
        if (nodes) {
          for (const n of nodes) {
            const c = this._parseCard(n);
            if (c) comics.push(c);
          }
        }
        return { comics: comics, maxPage: this._maxPage(doc, "nav.pager") };
      } finally {
        doc.dispose();
      }
    }
  };

  /* ============================================================
   * 详情 / 章节 / 图片
   * ============================================================ */

  comic = {
    /** 链接识别：/comic.php?id=18741 */
    link: {
      domains: ["www.guazimanhua.com", "guazimanhua.com"],
      linkToId: (url) => {
        const m = String(url || "").match(/comic\.php\?id=(\d+)/);
        return m ? m[1] : null;
      }
    },
    idMatch: "comic\\.php\\?id=\\d+",

    /** 详情：站点章节为倒序，这里反转为「旧 → 新」 */
    loadInfo: async (id) => {
      const cid = String(id || "");
      const html = await this._get("/comic.php?id=" + encodeURIComponent(cid));
      const doc = new HtmlDocument(html);
      try {
        const title = this._text(doc.querySelector("#cinema-title"));
        if (!title) throw new Error("瓜子漫画：未解析到漫画标题");

        const cover = this._abs(this._attr(doc.querySelector(".cinema-cover"), "src"));
        const description = this._text(doc.querySelector(".cinema-info p"));
        const status = this._text(doc.querySelector(".meta .badge"));

        const tags = {};
        if (status) tags["状态"] = [status];

        // .cinema-strip 的「作者 / 分类 / 题材 / 热度 / 最新」
        const strips = doc.querySelectorAll(".cinema-strip div");
        if (strips) {
          for (const d of strips) {
            const label = this._text(d.querySelector("span"));
            const value = this._text(d.querySelector("b"));
            if (!value) continue; // 站点部分作品的分类/题材为空
            if (label === "作者") {
              tags["author"] = value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
            } else {
              tags[label] = [value];
            }
          }
        }

        // 更新日期：优先正文「阅读状态」，兜底 JSON-LD dateModified
        let updateTime = "";
        const summaryArticles = doc.querySelectorAll(".geo-summary-panel article");
        if (summaryArticles) {
          for (const a of summaryArticles) {
            const b = this._text(a.querySelector("b"));
            if (b === "阅读状态") {
              const m = this._text(a.querySelector("p")).match(
                /最近记录日期为\s*(\d{4}-\d{2}-\d{2})/
              );
              if (m) updateTime = m[1];
              break;
            }
          }
        }
        if (!updateTime) updateTime = this._jsonLdUpdateTime(doc);

        // 章节：PC 与移动两份 DOM 内容一致，优先 PC
        let anchors = doc.querySelectorAll(".all-chapter-grid a");
        if (!anchors || anchors.length === 0) {
          anchors = doc.querySelectorAll(".mobile-chapter-grid a");
        }
        const forward = [];
        if (anchors) {
          for (const a of anchors) {
            const epId = this._idFromHref(this._attr(a, "href"), "chapter");
            const name = this._text(a);
            if (epId && name) forward.push({ id: epId, name: name });
          }
        }
        // 站点顺序为新→旧，反转为旧→新；用 ep_ 前缀保证对象键按插入顺序枚举
        const chapters = {};
        for (let i = forward.length - 1; i >= 0; i--) {
          chapters["ep_" + forward[i].id] = forward[i].name;
        }

        return new ComicDetails({
          title: title,
          cover: cover,
          tags: tags,
          chapters: forward.length ? chapters : null,
          description: description,
          updateTime: updateTime,
          url: this.baseUrl + "/comic.php?id=" + cid
        });
      } finally {
        doc.dispose();
      }
    },

    /** 章节正文：服务端直出 <img src>，按 DOM 顺序输出 */
    loadEp: async (comicId, epId) => {
      let siteId = String(epId || "");
      if (siteId.indexOf("ep_") === 0) siteId = siteId.slice(3);
      if (!siteId) return { images: [] };

      const html = await this._get("/chapter.php?id=" + encodeURIComponent(siteId));
      const doc = new HtmlDocument(html);
      try {
        const imgs = doc.querySelectorAll(".comic-page-stream img");
        const images = [];
        if (imgs) {
          for (const img of imgs) {
            let src = this._attr(img, "src");
            // 站点当前只用 src；保留 data-original/data-src 作未来兼容
            if (!src) src = this._attr(img, "data-original") || this._attr(img, "data-src");
            const abs = this._abs(src);
            if (abs) images.push(abs);
          }
        }
        // 待实测：若站点新增接口动态返回图片，可在此处追加 JSON 解析分支
        return { images: images };
      } finally {
        doc.dispose();
      }
    },

    /** 正文图片请求头：实测图床不强制 Referer，保留以兼容未来策略 */
    onImageLoad: (imageKey) => ({
      url: imageKey,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": "https://www.guazimanhua.com/"
      }
    }),

    /** 封面/缩略图不继承正文请求头，必须同步单独配置 */
    onThumbnailLoad: (imageKey) => ({
      url: imageKey,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": "https://www.guazimanhua.com/"
      }
    }),

    /** 标签点击：作者/题材统一转搜索；需要分类跳转可在此改为 {page:"category",...} */
    onClickTag: (namespace, tag) => {
      if (!tag) return null;
      return { page: "search", attributes: { text: String(tag), options: [] } };
    }
  };

  /* ============================================================
   * 账号：表单 POST /login.php
   * 失败返回 HTTP 200 + .form-alert.error，不能只看状态码
   * ============================================================ */

  account = {
    login: async (account, password) => {
      const body =
        "account=" + encodeURIComponent(account || "") +
        "&password=" + encodeURIComponent(password || "") +
        "&remember=1";
      const headers = Object.assign({}, this.headers, {
        "Content-Type": "application/x-www-form-urlencoded"
      });
      const res = await Network.post(this.baseUrl + "/login.php", headers, body);
      if (!res || (res.status !== 200 && res.status !== 302)) {
        throw new Error("登录请求失败：HTTP " + (res ? res.status : "null"));
      }

      // 1) 检查错误提示（桌面与移动两套节点）
      const doc = new HtmlDocument(res.body || "");
      let errorMsg = "";
      try {
        const alert =
          doc.querySelector(".form-alert.error") ||
          doc.querySelector(".mobile-auth-alert.error");
        if (alert) errorMsg = this._text(alert);
      } finally {
        doc.dispose();
      }
      if (errorMsg) throw new Error(errorMsg);

      // 2) 待实测：成功后是否 302 到 /user.php、会话 Cookie 名称未知。
      //    用个人中心页面是否不再出现「未登录」作为二次判定。
      const verify = await Network.get(this.baseUrl + "/user.php", this.headers);
      if (
        verify &&
        verify.status === 200 &&
        verify.body.indexOf("登录后进入个人中心") === -1 &&
        verify.body.indexOf("未登录") === -1
      ) {
        return "登录成功";
      }
      throw new Error("登录状态未确认：请检查账号或使用 WebView 登录（待实测确认）");
    },

    logout: async () => {
      try {
        await Network.get(this.baseUrl + "/logout.php", this.headers);
      } catch (e) {
        // 退出接口异常时仍清理本地 Cookie
      }
      try {
        await Network.deleteCookies(this.baseUrl);
      } catch (e) {
        // 宿主不支持时忽略
      }
    },

    // 降级方案：账号密码登录失效时，用内置 WebView 完成站内登录
    loginWithWebview: {
      url: "https://www.guazimanhua.com/login.php",
      checkStatus: (url, title) => {
        const u = String(url || "");
        const t = String(title || "");
        return u.indexOf("/user.php") >= 0 || t.indexOf("个人中心") >= 0;
      }
    },

    registerWebsite: "https://www.guazimanhua.com/register.php"
    // 待实测：取得有效会话 Cookie 名称后，可补充 loginWithCookies
  };
}
