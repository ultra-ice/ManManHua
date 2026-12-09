class GuazimanhuaSource extends ComicSource {
  name = "瓜子漫画";
  key = "guazimanhua";
  version = "1.0.2";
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
   * 通用工具方法
   * ============================================================ */

  _str(v) {
    if (v === undefined || v === null) return "";
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      return String(v);
    }
    return "";
  }

  async _get(path) {
    const rawPath = this._str(path);
    const url = rawPath.indexOf("http://") === 0 || rawPath.indexOf("https://") === 0
      ? rawPath
      : this.baseUrl + (rawPath ? (rawPath.charAt(0) === "/" ? rawPath : "/" + rawPath) : "/");
    const res = await Network.get(url, this.headers);
    if (!res || res.status !== 200) {
      throw new Error("HTTP " + (res ? res.status : "null") + " @ " + url);
    }
    return this._str(res.body);
  }

  _text(el) {
    if (!el || typeof el.text === "undefined" || el.text === null) return "";
    return this._str(el.text).trim();
  }

  _attr(el, name) {
    if (!el || !el.attributes) return "";
    const v = el.attributes[name];
    return this._str(v);
  }

  _abs(href) {
    const h = this._str(href).trim();
    if (!h) return "";
    if (h.indexOf("http://") === 0 || h.indexOf("https://") === 0) return h;
    if (h.indexOf("//") === 0) return "https:" + h;
    return this.baseUrl + (h.charAt(0) === "/" ? h : "/" + h);
  }

  _idFromHref(href, kind) {
    const h = this._str(href);
    const m = h.match(new RegExp(kind + "\\.php\\?id=(\\d+)"));
    return m ? m[1] : "";
  }

  _parseParams(str) {
    const out = {};
    if (typeof str !== "string") return out;
    const pairs = str.split("&");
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
        // 保留原值
      }
      if (k) out[k] = v;
    }
    return out;
  }

  _query(params) {
    const parts = [];
    if (!params || typeof params !== "object") return "";
    for (const k in params) {
      const v = this._str(params[k]);
      if (!v) continue;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
    }
    return parts.length ? "?" + parts.join("&") : "";
  }

  _applyOptions(params, options) {
    if (!options || !params || typeof params !== "object") return;
    const list = Array.isArray(options) ? options : [options];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const dash = item.indexOf("-");
      const frag = dash > 0 ? item.slice(0, dash) : item;
      if (!frag) continue;
      const parsed = this._parseParams(frag);
      for (const k in parsed) {
        params[k] = parsed[k];
      }
    }
  }

  _maxPage(doc, selector, currentPage) {
    const links = doc.querySelectorAll(selector + " a");
    let max = 1;
    let hasNextLink = false;
    if (links) {
      for (const a of links) {
        const t = this._text(a);
        if (/^\d+$/.test(t)) {
          const n = parseInt(t, 10);
          if (n > max) max = n;
        } else if (t === ">" || t === "下一页" || /next/i.test(this._attr(a, "class"))) {
          hasNextLink = true;
        }
      }
    }
    const p = Math.max(1, Number(currentPage) || 1);
    if (hasNextLink && p >= max) {
      return p + 1;
    }
    return Math.max(max, p);
  }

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
    const title = this._text(titleEl) || this._attr(img, "alt").replace(/漫画封面$/, "");
    return new Comic({
      id: id,
      title: title,
      cover: cover,
      subtitle: this._text(el.querySelector(".meta")),
      tags: tags
    });
  }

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
    const title = this._text(titleEl) || this._attr(img, "alt").replace(/最新更新封面$/, "");
    return new Comic({
      id: id,
      title: title,
      cover: this._abs(this._attr(img, "src")),
      subtitle: subtitle,
      tags: tags,
      description: this._text(card.querySelector(".desc"))
    });
  }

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

  _jsonLdUpdateTime(doc) {
    const scripts = doc.querySelectorAll("script");
    if (!scripts) return "";
    for (const s of scripts) {
      if (this._attr(s, "type") !== "application/ld+json") continue;
      try {
        const data = JSON.parse(this._str(s.innerHTML));
        const list = Array.isArray(data)
          ? data
          : data && data["@graph"]
          ? data["@graph"]
          : [data];
        for (const item of list) {
          if (item && item.dateModified) {
            return this._str(item.dateModified).slice(0, 10);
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
          return { comics: comics, maxPage: this._maxPage(doc, "nav.pagination", p) };
        } finally {
          doc.dispose();
        }
      }
    },
    {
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
          return { comics: comics, maxPage: this._maxPage(doc, "nav.pager", p) };
        } finally {
          doc.dispose();
        }
      }
    },
    {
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
        return { comics: comics, maxPage: this._maxPage(doc, "nav.pager", p) };
      } finally {
        doc.dispose();
      }
    },

    ranking: {
      options: [
        {
          label: "榜单",
          options: [
            "type=-人气榜",
            "type=new-新作榜",
            "type=fav-收藏榜",
            "type=sale-畅销榜"
          ]
        },
        {
          label: "周期",
          options: [
            "period=-全部",
            "period=today-今天",
            "period=week-近7天",
            "period=month-近30天"
          ]
        }
      ],
      load: async (option) => {
        const params = {};
        if (Array.isArray(option)) {
          this._applyOptions(params, option);
        } else if (typeof option === "string") {
          this._applyOptions(params, [option]);
        } else if (option && typeof option === "object") {
          for (const k in option) {
            const val = this._str(option[k]);
            if (val) params[k] = val;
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
   * 搜索
   * ============================================================ */

  search = {
    optionList: [],
    load: async (keyword, options, page) => {
      const params = { keyword: this._str(keyword) };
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
        return { comics: comics, maxPage: this._maxPage(doc, "nav.pager", p) };
      } finally {
        doc.dispose();
      }
    }
  };

  /* ============================================================
   * 详情 / 章节 / 图片
   * ============================================================ */

  comic = {
    link: {
      domains: ["www.guazimanhua.com", "guazimanhua.com"],
      linkToId: (url) => {
        const m = this._str(url).match(/comic\.php\?id=(\d+)/);
        return m ? m[1] : null;
      }
    },
    idMatch: "comic\\.php\\?id=\\d+",

    loadInfo: async (id) => {
      const cid = this._str(id);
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

        const strips = doc.querySelectorAll(".cinema-strip div");
        if (strips) {
          for (const d of strips) {
            const label = this._text(d.querySelector("span"));
            const value = this._text(d.querySelector("b"));
            if (!value) continue;
            if (label === "作者") {
              tags["author"] = value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
            } else {
              tags[label] = [value];
            }
          }
        }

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

    loadEp: async (comicId, epId) => {
      let siteId = this._str(epId);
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
            if (!src) src = this._attr(img, "data-original") || this._attr(img, "data-src");
            const abs = this._abs(src);
            if (abs) images.push(abs);
          }
        }
        if (!images.length) {
          throw new Error("瓜子漫画：未解析到章节图片（章节 ID: " + siteId + "）");
        }
        return { images: images };
      } finally {
        doc.dispose();
      }
    },

    onImageLoad: (imageKey) => ({
      url: this._str(imageKey),
      headers: {
        "User-Agent": this.headers["User-Agent"],
        "Referer": this.headers["Referer"]
      }
    }),

    onThumbnailLoad: (imageKey) => ({
      url: this._str(imageKey),
      headers: {
        "User-Agent": this.headers["User-Agent"],
        "Referer": this.headers["Referer"]
      }
    }),

    onClickTag: (namespace, tag) => {
      const t = this._str(tag);
      if (!t) return null;
      return { page: "search", attributes: { text: t, options: [] } };
    }
  };

  /* ============================================================
   * 账号
   * ============================================================ */

  account = {
    login: async (account, password) => {
      const body =
        "account=" + encodeURIComponent(this._str(account)) +
        "&password=" + encodeURIComponent(this._str(password)) +
        "&remember=1";
      const reqHeaders = Object.assign({}, this.headers, {
        "Content-Type": "application/x-www-form-urlencoded"
      });
      const res = await Network.post(this.baseUrl + "/login.php", reqHeaders, body);
      if (!res || (res.status !== 200 && res.status !== 302)) {
        throw new Error("登录请求失败：HTTP " + (res ? res.status : "null"));
      }

      const doc = new HtmlDocument(this._str(res.body));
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

      const verify = await Network.get(this.baseUrl + "/user.php", this.headers);
      const verifyBody = verify ? this._str(verify.body) : "";
      if (
        verify &&
        verify.status === 200 &&
        verifyBody.indexOf("登录后进入个人中心") === -1 &&
        verifyBody.indexOf("未登录") === -1
      ) {
        return "登录成功";
      }
      throw new Error("登录状态未确认：请检查账号密码或改用 WebView 登录");
    },

    logout: async () => {
      try {
        await Network.get(this.baseUrl + "/logout.php", this.headers);
      } catch (e) {
        // 忽略登出请求异常
      }
      try {
        await Network.deleteCookies(this.baseUrl);
      } catch (e) {
        // 宿主不支持时忽略
      }
    },

    loginWithWebview: {
      url: "https://www.guazimanhua.com/login.php",
      checkStatus: (url, title) => {
        const u = this._str(url);
        const t = this._str(title);
        return u.indexOf("/user.php") >= 0 || t.indexOf("个人中心") >= 0;
      }
    },

    registerWebsite: "https://www.guazimanhua.com/register.php"
  };
}