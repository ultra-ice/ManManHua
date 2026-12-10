/**
 * 漫本 · Venera 漫画源
 * ==================================================================
 * 站点：https://www.manben.com/
 * 解析方式：2026-12 线上实测（curl 直取 + 接口探活 + 节点级核对）
 *
 * 【站点实测结论】
 *  1. 站点为 ASP.NET（IIS 10）服务端渲染，无 Cloudflare、无 JS 挑战、无验证码；
 *     HTML 页面裸请求即 200（不校验 UA / Referer），支持 gzip/br 压缩。
 *  2. 漫画详情是 slug 路由：/mh-<slug>/（注意与 /mh-updated/、/mh-list/、
 *     /mh-ranklist/ 等固定路由同层级，靠 slug 前缀区分）；
 *     章节阅读是数字路由：/m<章节ID>/。
 *  3. **列表接口**：POST /pagerdata.ashx（返回 JSON 数组，每页 10 条）
 *       - 最近更新：t=8，参数 pageindex(1 起)、sc=1
 *       - 分类检索：t=2，额外传 tsort / tagid / tst / tarea / tgroup
 *     JSON 字段齐全：Id / Title / Url / BigPic / Author[] / TagList[] /
 *     Status / Content / LastPartShowName / LastPartTime，无需再解析 HTML。
 *  4. **排行榜**：/mh-ranklist/（人气榜）、/mh-ranklist-score/（评分榜）、
 *     /mh-ranklist-collections/（收藏榜）、/mh-ranklist-comment/（吐槽榜）。
 *     实测每个榜单服务端固定渲染 **9 条**、无分页；
 *     其中「收藏榜」前 9 条与「人气榜」完全一致（站点数据重复），故本源
 *     采用「人气榜 + 评分榜」两个内容确实互不相同的榜单。
 *  5. **搜索**：GET /search?title=<URL编码>&language=1&page=N，每页 12 条，
 *     总数取自页面文案「共找到 N 条 “关键词” 相关的结果」。
 *     两个站点坑：① 页码超出总数时返回 **HTTP 500**（不是空页）；
 *     ② 部分关键词（如纯乱码）直接 500 / 空响应，没有「无结果」空态页面。
 *     本源用总数算 maxPage，避免请求越界。
 *  6. **详情页**：.comicInfo 区块
 *       .cover .img img             封面（180x240 直链）
 *       .info p.title               标题（文本前面混入「9.3分 187人评价」，需剥离）
 *       .info a.avatar              作者（可多个）
 *       .info span「类  别：热血/奇幻」 题材（斜杠分隔）
 *       .info span「状  态：连载中」    状态
 *       .info p.content             简介
 *       .chapterList .topBar「更新时间：YYYY-MM-DD」
 *  7. **章节列表**：#chapterlistload 下固定 3 个 .list 块
 *       block0 = 「话」分组，block1 = 空占位，block2 = 「番外」分组（可能无）。
 *     站点顺序为 **倒序（新 → 旧）**，本源统一反转为「旧 → 新」；
 *     章节链接 /m<数字>/ 的数字大小与时间**无单调关系**，绝不能按数字排序，
 *     只能保留 DOM 顺序，故 key 加 "c_" 前缀锁定插入顺序。
 *  8. **章节图片**：阅读页 HTML 里只有 <img id="mangaImg_N" src=""> 空占位，
 *     真实地址由 POST/GET /imageshow.ashx 返回一段 JS 变量：
 *       var chapterimage={"PageIndex":2,"Images":["/1_xxx.jpg?cid=..&key=.."],
 *                        "ImagePix":"https://manhuaXXXX.cdndm5.com/..","IsEnd":false,
 *                        "PreloadImages":[...]}
 *     图片 URL = ImagePix + Images[i]；一次请求返回 2 页，并额外给出下一页
 *     的 2 页 PreloadImages，故步进 2 可把请求数减半；IsEnd=true 表示到末页。
 *     无加密、无 Base64、无需登录、无付费章节。
 *  9. **图床防盗链（关键）**：正文图 manhua*.cdndm5.com 强校验 Referer，
 *     非 manben.com 域名一律返回 **404 + 13KB 占位图**（不是 403），
 *     key 反而不校验；封面 mhfm*.cdndm5.com 不校验。故 onImageLoad /
 *     onThumbnailLoad 统一补齐 Referer=https://www.manben.com/。
 * 10. **账号**：有独立登录页 /login/，普通表单 POST（txt_name / txt_password /
 *     check），失败也返回 HTTP 200，文案「账号或密码错误」。退出 GET /logout/ → 302。
 *     阅读完全不需要登录，此段仅供收藏 / 阅读记录。
 *
 * 【待实测确认】
 *  - 登录成功后是 302 跳转还是 200 渲染：本源两种都判（无登录表单即视为成功）。
 *  - /mh-list/ 的「字母索引」参数 tnm 实测**无效**（传 a/b/z 结果完全相同），
 *    故未暴露该筛选项；站点后续若修复可再加。
 *  - 地区「欧美」（tarea=52）实测返回 0 条，故未放进筛选项。
 *
 * 【章节 ID 修复记录】
 *  - 修复「打开章节报 缺少章节 ID」：宿主章节图片方法签名是
 *    `loadEp(comicId, epId)`（comicId 在前，epId 在后），早期误写成
 *    `loadEp(epId)`，于是漫画 slug（如 mh-yaoshenji）被当成章节 ID，
 *    数字提取失败 → 直接抛错。
 *  - 章节 ID 的提取规则在 loadInfo 与 loadEp 中统一为 `_chapterId()`
 *    （只认站内 /m<数字>/ 路由），并新增 `_resolveEpArg()` 兼容旧签名；
 *    同时支持 c_ 前缀的章节 key、纯数字、完整 URL 以及桥接传来的对象。
 *
 * 【阅读容错】
 *  - loadEp 分页循环不再「一次网络异常就 break」：单页失败先原地重试
 *    （MB_EP_PAGE_TRY = 2），仍失败则跳过该页继续翻页，只有连续
 *    MB_EP_FAIL_MAX = 3 页失败才收手；图片按 URL 去重，跳过重叠页不会重复。
 *  - `_buildChapters(doc)` 去掉从未使用的 html 入参（章节结构全部取自 DOM）。
 * ==================================================================
 */

const MB_BASE = "https://www.manben.com";
const MB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 列表接口每页条数（pagerdata.ashx） */
const MB_LIST_PER_PAGE = 10;
/** 搜索页每页条数（/search） */
const MB_SEARCH_PER_PAGE = 12;
/** 单话最多请求次数（每 2 次约 4 页，留足余量防止死循环） */
const MB_EP_MAX_REQ = 120;

/** 单页图片接口的尝试次数（首次 + 1 次原地重试），用于吸收偶发网络抖动 */
const MB_EP_PAGE_TRY = 2;

/** 连续失败页数达到该值才收手：单页失败只跳过，不截断整话 */
const MB_EP_FAIL_MAX = 3;

/** 重试前的等待基准（毫秒，按第几次重试递增）；环境无定时器时自动跳过等待 */
const MB_EP_RETRY_DELAY = 220;

/**
 * 题材 → 站内 tagid
 * 实测来源：/mh-list/ 侧边筛选区 onclick="tagClick(2, <id>, this)"
 */
const MB_TAGS = [
  ["搞笑", 37],
  ["奇幻", 14],
  ["热血", 31],
  ["悬疑", 17],
  ["格斗", 28],
  ["科幻", 25],
  ["励志", 10],
  ["校园", 1],
  ["爱情", 26],
  ["日常", 7],
  ["战争", 12],
  ["其他", 3]
];

/** 地区 → tarea（欧美 52 实测 0 条，未启用） */
const MB_AREAS = [
  ["港台", 35],
  ["日韩", 36],
  ["大陆", 37]
];

/** 受众 → tgroup */
const MB_GROUPS = [
  ["少年向", 1],
  ["少女向", 2],
  ["青年向", 3]
];

/** 进度 → tst */
const MB_STATUS = [
  ["连载中", 1],
  ["已完结", 2]
];

/** 排序 → tsort */
const MB_ORDERS = [
  ["更新时间", 2],
  ["热门人气", 4]
];

class ManbenSource extends ComicSource {
  /* ================================================================
   * 元信息
   * ================================================================ */

  name = "漫本";

  key = "manben";

  version = "1.0.0";

  minAppVersion = "1.16.0";

  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/manben.js";

  baseUrl = MB_BASE;

  /**
   * 站点 HTML 页面不校验 UA / Referer，这里仍统一带上：
   * 一是让 /pagerdata.ashx、/imageshow.ashx 的行为与浏览器一致，
   * 二是为将来站点收紧策略留出余量。
   */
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

  /* ================================================================
   * 安全工具
   * —— 宿主桥接（Dart）返回的值可能是 null / 数字 / Map，
   *    对它们直接调 .indexOf / .includes 会抛 NoSuchMethodError，
   *    因此所有取值先经 _s() 收口成字符串，节点访问全部判空。
   * ================================================================ */

  /** 任意值 → 字符串（null/undefined → ""） */
  _s(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") {
      try {
        return String(v);
      } catch (e) {
        return "";
      }
    }
    return "";
  }

  /** 安全读取节点文本 */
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

  /** 安全读取节点属性（Venera 用 el.attributes，而非 getAttribute） */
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
  _abs(u) {
    const s = this._s(u).trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.indexOf("//") === 0) return "https:" + s;
    if (s.charAt(0) === "/") return this.baseUrl + s;
    return this.baseUrl + "/" + s.replace(/^(\.\.\/)+/, "");
  }

  /**
   * 图片 URL 规整：路径段做百分号编码，查询串原样保留
   * （图片 URL 带 ?cid=&key=，整体 encodeURI 会把 & 变成 %26 导致 404）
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

  /** /mh-yaoshenji/ → "mh-yaoshenji" */
  _slugId(href) {
    const h = this._s(href);
    if (!h) return "";
    const m = h.match(/\/mh-([A-Za-z0-9_\-]+)\/?/);
    return m && m[1] ? "mh-" + m[1] : "";
  }

  /** 安全读取桥接对象/Map 的字段（不存在或非字符串 → ""） */
  _objField(obj, name) {
    if (!obj || typeof obj !== "object") return "";
    let v;
    try {
      v = obj[name];
    } catch (e) {
      v = undefined;
    }
    if (v === undefined || v === null) {
      try {
        if (typeof obj.get === "function") v = obj.get(name);
      } catch (e) {
        v = undefined;
      }
    }
    return this._s(v);
  }

  /**
   * 章节链接 → 章节 ID（唯一规则，loadInfo 与 loadEp 共用）
   * 只认站内章节路由 /m<数字>/，因此 /mh-xxx/ 详情、/mh-list/ 列表
   * 这类 slug 不会被误判成章节；返回纯数字字符串，无数字则 ""。
   */
  _chapterId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const m = s.match(/(?:^|\/)m(\d+)\/?(?:[?#].*)?$/);
    return m && m[1] ? m[1] : "";
  }

  /**
   * 任意值 → 章节数字 ID
   * 支持：c_426476（chapters 的 key）/ 426476 / /m426476/ / 完整 URL / 数字 /
   * 桥接传来的对象（取 id、epId、key、url 字段）。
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

    // 1) chapters 的 key（c_ 前缀用于锁定顺序）
    let m = s.match(/^c_(\d+)$/);
    if (m && m[1]) return m[1];

    // 2) 纯数字
    if (/^\d+$/.test(s)) return s;

    // 3) 站内章节路由 /m<数字>/
    const route = this._chapterId(s);
    if (route) return route;

    // 4) 兜底：带参数的数字串（如 imageshow.ashx?cid=123）
    m = s.match(/(?:^|[=?&_\-])(\d{2,})(?:[^\d]|$)/);
    return m && m[1] ? m[1] : "";
  }

  /**
   * 从 loadEp 的实参中定位章节 ID。
   * 宿主签名固定为 loadEp(comicId, epId) —— 第二个参数才是章节 ID；
   * 首个参数是漫画 ID（本站为 slug，如 mh-yaoshenji），绝不可当作章节。
   * 这里仍保留旧签名 loadEp(epId) 的兼容分支：仅当首参呈「章节 ID 形态」
   * （c_123 / 123 / /m123/）时才采用，避免把 slug 里的数字误当章节号。
   */
  _resolveEpArg(comicId, epId) {
    const fromEp = this._epId(epId);
    if (fromEp) return fromEp;

    const raw = this._s(comicId).trim();
    if (!raw) return "";

    const m = raw.match(/^(?:c_)?(\d+)$/);
    if (m && m[1]) return m[1];

    return this._chapterId(raw);
  }

  /** 拼接非空片段 */
  _join(parts, sep) {
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const v = this._s(parts[i]).trim();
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
      try {
        one = parseOne(nodes[i]);
      } catch (e) {
        one = null;
      }
      if (one) out.push(one);
    }
    return out;
  }

  /** 逐 JSON 对象解析 */
  _mapJson(list, parseOne) {
    const out = [];
    if (!list || typeof list.length !== "number") return out;
    for (let i = 0; i < list.length; i++) {
      let one = null;
      try {
        one = parseOne(list[i]);
      } catch (e) {
        one = null;
      }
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

  /** "tagid=31" → {tagid:"31"}；支持 "a=1&b=2" */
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
      const v = seg.slice(idx + 1).trim();
      if (k) params[k] = v;
    }
    return params;
  }

  /**
   * 合并用户多选筛选项。
   * 宿主传入的选项形如 "tst=1-连载中"，取 "-" 前的键值对；
   * 以 "-" 开头的（"-全部"）视为清空。
   */
  _applyOptions(params, options) {
    if (!options) return;
    let list = [];
    if (typeof options === "string") list = [options];
    else if (typeof options.length === "number") list = options;
    else return;

    for (let i = 0; i < list.length; i++) {
      const opt = this._s(list[i]).trim();
      if (!opt) continue;
      if (opt.charAt(0) === "-") continue;
      const cut = opt.indexOf("-");
      const kv = cut < 0 ? opt : opt.slice(0, cut);
      const parsed = this._parseParams(kv);
      for (const k in parsed) {
        if (Object.prototype.hasOwnProperty.call(parsed, k)) params[k] = parsed[k];
      }
    }
  }

  /** 只保留纯数字字符串，避免任意输入拼进 URL */
  _numOf(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    return /^\d+$/.test(s) ? s : "";
  }

  /* ================================================================
   * 网络
   * ================================================================ */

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
    const body = this._s(res && res.body);
    if (status === 200) return body;
    if (status === 500) {
      // 站点对「不存在的作品 / 越界页码」返回 500 + 57 字节错误页
      throw new Error("漫本：页面不存在（站点返回 HTTP 500）");
    }
    if (status === 404) throw new Error("漫本：页面不存在（HTTP 404）");
    throw new Error("漫本：请求异常（HTTP " + status + "）");
  }

  /**
   * 等待若干毫秒（重试退避用）。
   * 宿主若未提供 setTimeout，则立即返回 —— 宁可少一次退避，也不让重试本身报错。
   */
  _pause(ms) {
    return new Promise((resolve) => {
      try {
        if (typeof setTimeout !== "function") {
          resolve();
          return;
        }
        setTimeout(resolve, Math.max(0, Number(ms) || 0));
      } catch (e) {
        resolve();
      }
    });
  }

  /**
   * POST /pagerdata.ashx —— 更新列表与分类检索共用
   * @param {Object} data 键值对（数字 / 字符串均可）
   * @returns {Promise<Array>} JSON 数组（异常时返回空数组）
   */
  async _ajax(data) {
    const pairs = [];
    for (const k in data) {
      if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
      pairs.push(k + "=" + encodeURIComponent(this._s(data[k])));
    }
    const body = pairs.join("&");
    const url = this.baseUrl + "/pagerdata.ashx?d=" + new Date().getTime();

    let res;
    try {
      res = await Network.post(url, this._formHeaders, body);
    } catch (e) {
      throw new Error("漫本：列表接口请求失败（" + this._s(e && e.message) + "）");
    }
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status !== 200) throw new Error("漫本：列表接口异常（HTTP " + status + "）");

    const raw = this._s(res && res.body).trim();
    if (!raw) return [];
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      return [];
    }
    return json && typeof json.length === "number" ? json : [];
  }

  /* ================================================================
   * 列表项解析
   * ================================================================ */

  /**
   * pagerdata.ashx 返回的单条记录 → Comic
   * 字段：Url / Title / BigPic / Author[] / TagList[] / Content / LastPartShowName / LastPartTime
   */
  _comicFromJson(o) {
    if (!o || typeof o !== "object") return null;

    const id = this._slugId(o.Url);
    const title = this._s(o.Title).trim();
    if (!id || !title) return null;

    let author = "";
    if (o.Author && typeof o.Author.length === "number") {
      const arr = [];
      for (let i = 0; i < o.Author.length; i++) {
        const a = this._s(o.Author[i]).trim();
        if (a) arr.push(a);
      }
      author = arr.join(" / ");
    } else {
      author = this._s(o.Author).trim();
    }

    let tags = [];
    if (o.TagList && typeof o.TagList.length === "number") {
      for (let i = 0; i < o.TagList.length; i++) {
        const t = this._s(o.TagList[i]).trim();
        if (t && tags.indexOf(t) < 0) tags.push(t);
      }
    }

    const sub = [];
    if (author) sub.push(author);
    if (this._s(o.LastPartShowName).trim()) sub.push(this._s(o.LastPartShowName).trim());
    else if (this._s(o.LastUpdateInfo).trim()) sub.push(this._s(o.LastUpdateInfo).trim());
    if (this._s(o.LastPartTime).trim()) sub.push(this._s(o.LastPartTime).trim());

    let cover = this._s(o.BigPic).trim();
    if (!cover) cover = this._s(o.Pic).trim();

    return new Comic({
      id: id,
      title: title,
      subTitle: this._join(sub, " · "),
      cover: this._imgUrl(this._abs(cover)),
      tags: tags,
      description: this._s(o.Content).trim()
    });
  }

  /**
   * 排行榜条目（/mh-ranklist/、/mh-ranklist-score/）
   * 结构：.searchResult .list > .ib.item
   *   .img img[src]        封面
   *   .img .sign           名次
   *   .img a.tip           最新章节
   *   .info .title a       标题 + /mh-<slug>/
   *   .info a.avatar       作者
   */
  _parseRankItem(el) {
    if (!el) return null;

    const a = el.querySelector(".info .title a") || el.querySelector(".title a");
    const href = this._attr(a, "href");
    const id = this._slugId(href);
    const title = this._text(a) || this._attr(a, "title");
    if (!id || !title) return null;

    const coverEl = el.querySelector(".img img");
    const cover = this._imgUrl(this._abs(this._attr(coverEl, "src")));

    const sign = this._text(el.querySelector(".img .sign"));
    const latest = this._text(el.querySelector(".img a.tip"));
    const author = this._text(el.querySelector(".info a.avatar"));

    const sub = [];
    if (sign) sub.push("第 " + sign + " 名");
    if (author) sub.push(author);
    if (latest) sub.push(latest);

    // 简介：最后一段 .info p.line 文本（实测为作品简介）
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
      cover: cover,
      tags: [],
      description: desc
    });
  }

  /* ================================================================
   * 发现页（严格 3 栏，标题统一前缀「漫本·」）
   * ================================================================ */

  explore = [
    {
      /**
       * 最近更新：POST /pagerdata.ashx {t:8, pageindex:N, sc:1}
       * 每页 10 条 JSON，实测约 44 页（近期待更新窗口），无总数返回，
       * 故采用「满页则允许多一页」的探测式 maxPage。
       */
      title: "漫本·最近更新",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const list = await this._ajax({ t: 8, pageindex: p, sc: 1 });
        const comics = this._dedupe(this._mapJson(list, (o) => this._comicFromJson(o)));
        const maxPage = comics.length >= MB_LIST_PER_PAGE ? p + 1 : p;
        return { comics: comics, maxPage: maxPage };
      }
    },
    {
      /**
       * 人气榜：GET /mh-ranklist/（服务端固定渲染 9 条，无分页）
       */
      title: "漫本·人气榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/mh-ranklist/");
        const doc = new HtmlDocument(html);
        try {
          const comics = this._dedupe(
            this._collect(doc.querySelectorAll(".searchResult .list .item"), (n) => this._parseRankItem(n))
          );
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      /**
       * 评分榜：GET /mh-ranklist-score/（9 条，无分页）
       * 实测榜单内容与「人气榜」明显不同（不变专辑 / 大编剧 / 燕归来…），
       * 而「收藏榜」前 9 条与人气榜完全一致，故取评分榜作为第三栏。
       */
      title: "漫本·评分榜",
      type: "multiPageComicList",
      load: async () => {
        const html = await this._get("/mh-ranklist-score/");
        const doc = new HtmlDocument(html);
        try {
          const comics = this._dedupe(
            this._collect(doc.querySelectorAll(".searchResult .list .item"), (n) => this._parseRankItem(n))
          );
          return { comics: comics, maxPage: 1 };
        } finally {
          doc.dispose();
        }
      }
    }
  ];

  /* ================================================================
   * 分类页
   * —— 站点筛选全部走 POST /pagerdata.ashx 的字段，不做路径拼接；
   *    题材放进 parts（固定标签），地区 / 受众 / 进度 / 排序放进
   *    categoryComics.optionList 做多维组合。
   * ================================================================ */

  category = {
    title: "漫本",
    enableRankingPage: false,
    parts: [
      {
        name: "题材",
        type: "fixed",
        itemType: "category",
        categories: ["全部"].concat(MB_TAGS.map((x) => x[0])),
        categoryParams: [""].concat(MB_TAGS.map((x) => "tagid=" + x[1]))
      }
    ]
  };

  categoryComics = {
    optionList: [
      {
        label: "地区",
        options: ["-全部"].concat(MB_AREAS.map((x) => "tarea=" + x[1] + "-" + x[0]))
      },
      {
        label: "受众",
        options: ["-全部"].concat(MB_GROUPS.map((x) => "tgroup=" + x[1] + "-" + x[0]))
      },
      {
        label: "进度",
        options: ["-全部"].concat(MB_STATUS.map((x) => "tst=" + x[1] + "-" + x[0]))
      },
      {
        label: "排序",
        options: MB_ORDERS.map((x) => "tsort=" + x[1] + "-" + x[0])
      }
    ],

    /**
     * @param {string} category 分类名（本源不依赖，仅展示）
     * @param {string|null} param 形如 "tagid=31"
     * @param {string[]|null} options 各分组选中值
     * @param {number} page 1 起
     */
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);

      const p = Math.max(1, Number(page) || 1);
      const data = { t: 2, pageindex: p, sc: 1, tsort: 2 };
      for (const k in params) {
        if (Object.prototype.hasOwnProperty.call(params, k)) {
          const v = this._numOf(params[k]);
          if (v) data[k] = v;
        }
      }

      const list = await this._ajax(data);
      const comics = this._dedupe(this._mapJson(list, (o) => this._comicFromJson(o)));
      const maxPage = comics.length >= MB_LIST_PER_PAGE ? p + 1 : p;
      return { comics: comics, maxPage: maxPage };
    }
  };

  /* ================================================================
   * 搜索
   * —— GET /search?title=<编码>&language=1&page=N，12 条/页
   *    总数取页面文案；页码越界会 500，故先用总数算 maxPage。
   * ================================================================ */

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
        // 越界页 / 无结果关键词都可能直接 500，按空结果处理
        return { comics: [], maxPage: p };
      }

      const doc = new HtmlDocument(html);
      try {
        const comics = this._dedupe(
          this._collect(doc.querySelectorAll(".mainSearch .bookList_2 .item"), (n) => this._parseSearchItem(n))
        );

        let total = 0;
        const m = this._s(html).match(/共找到\s*(\d+)\s*条/);
        if (m && m[1]) total = Number(m[1]) || 0;

        let maxPage = p;
        if (total > 0) {
          maxPage = Math.ceil(total / MB_SEARCH_PER_PAGE);
          if (maxPage < 1) maxPage = 1;
        }

        return { comics: comics, maxPage: maxPage };
      } finally {
        doc.dispose();
      }
    }
  };

  /** 搜索结果条目：.mainSearch .bookList_2 .item */
  _parseSearchItem(el) {
    if (!el) return null;
    const a = el.querySelector("p.title a") || el.querySelector("a");
    const href = this._attr(a, "href");
    const id = this._slugId(href);
    const title = this._text(a) || this._attr(a, "alt");
    if (!id || !title) return null;

    const coverEl = el.querySelector(".book img") || el.querySelector("img");
    const cover = this._imgUrl(this._abs(this._attr(coverEl, "src")));
    const desc = this._text(el.querySelector("p.tip a")) || this._text(el.querySelector("p.tip"));

    return new Comic({
      id: id,
      title: title,
      subTitle: "",
      cover: cover,
      tags: [],
      description: desc
    });
  }

  /* ================================================================
   * 详情 / 章节 / 图片
   * ================================================================ */

  comic = {
    idMatch: "mh-([A-Za-z0-9_\\-]+)",

    link: {
      domains: ["www.manben.com", "manben.com"],
      linkToId: (url) => {
        const id = this._slugId(url);
        return id ? id : null;
      }
    },

    /**
     * 详情页：GET /<slug>/
     * 站点固定节点见文件头「详情页」一节。
     */
    loadInfo: async (id) => {
      const cid = this._s(id).trim();
      if (!cid) throw new Error("漫本：缺少作品 ID");

      const html = await this._get("/" + encodeURIComponent(cid) + "/");
      const doc = new HtmlDocument(html);
      try {
        const info = doc.querySelector(".comicInfo");
        if (!info) throw new Error("漫本：详情页未找到 .comicInfo（页面结构可能已变更）");

        // ---- 标题：文本前面混入「9.3分 187人评价」，需要剥离
        let title = this._text(info.querySelector(".info p.title"));
        title = title.replace(/^[\d.]+\s*分\s*\d*\s*人评价\s*/, "").trim();
        if (!title) {
          // 兜底：<title> 形如「妖神记_妖神记漫画_… - 漫本」
          const t = this._s(html).match(/<title>([^<]*)<\/title>/);
          if (t && t[1]) title = this._s(t[1]).split("_")[0].trim();
        }
        if (!title) throw new Error("漫本：详情页未解析到标题");

        // ---- 评分（9.3 分）
        let stars = 0;
        const f1 = this._text(info.querySelector(".info .grading .font_1"));
        const f2 = this._text(info.querySelector(".info .grading .font_2"));
        if (f1 || f2) {
          const v = Number((f1 + f2).replace(/[^\d.]/g, ""));
          if (!isNaN(v) && v > 0) stars = v;
        }

        // ---- 封面
        const coverEl =
          info.querySelector(".cover .img img") || info.querySelector(".cover img");
        const cover = this._imgUrl(this._abs(this._attr(coverEl, "src")));

        // ---- 作者（可多个）
        const authors = [];
        const authorNodes = info.querySelectorAll(".info a.avatar");
        if (authorNodes && typeof authorNodes.length === "number") {
          for (let i = 0; i < authorNodes.length; i++) {
            const a = this._text(authorNodes[i]);
            if (a && authors.indexOf(a) < 0) authors.push(a);
          }
        }
        const author = authors.join(" / ");

        // ---- 题材 / 状态：.info 下 span 的「类  别：」「状  态：」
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

            if (compact.indexOf("类别") === 0) {
              const idx = t.indexOf("：") >= 0 ? t.indexOf("：") : t.indexOf(":");
              const val = idx >= 0 ? t.slice(idx + 1) : "";
              const arr = val.split("/");
              for (let j = 0; j < arr.length; j++) {
                const g = arr[j].trim();
                if (g && genres.indexOf(g) < 0) genres.push(g);
              }
            } else if (compact.indexOf("类型") === 0) {
              // 「类  型：少年热血」在页面上是 display:none 的冗余字段，
              // 与「类别」重复，单独收进 tags 而不并入题材，避免脏数据。
              const idx = t.indexOf("：") >= 0 ? t.indexOf("：") : t.indexOf(":");
              const val = idx >= 0 ? t.slice(idx + 1).trim() : "";
              if (val) typeText = val;
            } else if (compact.indexOf("状态") === 0) {
              const idx = t.indexOf("：") >= 0 ? t.indexOf("：") : t.indexOf(":");
              statusText = idx >= 0 ? t.slice(idx + 1).trim() : "";
            }
          }
        }

        if (genres.length) tags["题材"] = genres;
        if (typeText) tags["类型"] = [typeText];
        if (statusText) tags["状态"] = [statusText];
        if (author) tags["作者"] = [author];

        // ---- 简介
        const description = this._text(info.querySelector(".info p.content"));

        // ---- 更新时间：章节区顶部「更新时间：2026-12-09」
        let updateTime = "";
        const um = this._s(html).match(/更新时间\s*[：:]\s*(\d{4}-\d{2}-\d{2})/);
        if (um && um[1]) updateTime = um[1];

        // ---- 章节：3 个 .list 块，跳过空块，每块内部为倒序
        const chapters = this._buildChapters(doc);

        return new ComicDetails({
          title: title,
          subTitle: this._join([author, statusText, stars ? "评分 " + stars : ""], " · "),
          cover: cover,
          tags: tags,
          description: description,
          chapters: chapters,
          updateTime: updateTime,
          stars: stars > 0 ? stars : null,
          url: this.baseUrl + "/" + cid + "/"
        });
      } finally {
        doc.dispose();
      }
    },

    /**
     * 单话图片：GET /imageshow.ashx?cid=<章节ID>&page=N&showtype=1&ispre=1
     * 返回一段 JS：var chapterimage={"Images":[...],"ImagePix":"...","IsEnd":false,
     *                              "PreloadImages":[...]}
     * 图片 URL = ImagePix + Images[i]
     * 一次请求给当前 2 页 + 下 2 页 Preload，故有 Preload 时步进 2，否则步进 1。
     *
     * 容错：单页求失败先原地重试（MB_EP_PAGE_TRY），仍失败就跳过该页继续翻，
     *       只有连续 MB_EP_FAIL_MAX 页都失败才收手；避免一次网络抖动截断整话。
     *
     * 参数：宿主固定按 loadEp(comicId, epId) 调用 —— comicId 是详情页 slug
     *       （mh-xxx），epId 才是章节 key（c_426476）。二者都必须走
     *       _resolveEpArg 归一化，任一为空都不能直接当成章节 ID。
     */
    loadEp: async (comicId, epId) => {
      const cid = this._resolveEpArg(comicId, epId);
      if (!cid) {
        const rawEp = this._s(epId).trim();
        const rawComic = this._s(comicId).trim();
        // 无分章作品（chapters: null）宿主会传空 epId，按规范返回空图集而非报错
        if (!rawEp && !rawComic) return { images: [] };
        throw new Error(
          "漫本：未识别到章节 ID（epId=" +
            (rawEp || "空") +
            "，comicId=" +
            (rawComic || "空") +
            "）"
        );
      }

      const images = [];
      const seen = {};
      let prefix = "";
      let page = 1;
      // 单页容错状态：偶发抖动先原地重试同一页；仍失败就跳过该页继续往后翻，
      // 只有「连续 MB_EP_FAIL_MAX 页都失败」才收手，避免一次抖动截断整话。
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
          txt = await this._get(
            "/imageshow.ashx?cid=" +
              cid +
              "&page=" +
              page +
              "&showtype=1&ispre=1&d=" +
              new Date().getTime()
          );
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
          // ② 重试仍失败：跳过这一页继续翻页（不 break），连续多页失败才收手
          tryNo = 0;
          failStreak++;
          if (failStreak >= MB_EP_FAIL_MAX) break;
          page += 1;
          continue;
        }

        const data = this._parseChapterImage(txt);
        if (!data) {
          // 解析不出数据多为「已到末页」；但一张图都没拿到时按一次抖动处理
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

        // 有预加载说明后面还有 2 页，直接跳到下下页；否则步进 1 收尾
        const hasPre =
          data.PreloadImages &&
          typeof data.PreloadImages.length === "number" &&
          data.PreloadImages.length > 0;
        page += hasPre ? 2 : 1;
      }

      if (!images.length) {
        throw new Error(
          "漫本：该话未取到图片（章节 ID 可能已失效" +
            (lastErr ? "；最后错误：" + lastErr : "") +
            "）"
        );
      }
      return { images: images };
    },

    /**
     * 正文图片请求头 —— **必须带 manben.com 的 Referer**。
     * 实测：无 Referer / 或 example.com 作为 Referer 时，图床返回 404 +
     * 13KB 占位图（不是 403，很容易被误判成「章节没图」）。
     */
    onImageLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": MB_UA,
        Referer: MB_BASE + "/"
      }
    }),

    /** 封面缩略图：mhfm*.cdndm5.com 实测不校验，配置保持一致 */
    onThumbnailLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": MB_UA,
        Referer: MB_BASE + "/"
      }
    }),

    /**
     * 标签点击：
     *  - 题材 → 分类页（tagid）
     *  - 状态 → 分类页（tst）
     *  - 作者 / 其它 → 搜索
     */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      if (!t) return null;
      const ns = this._s(namespace);

      if (ns === "题材" || ns === "分类") {
        for (let i = 0; i < MB_TAGS.length; i++) {
          if (MB_TAGS[i][0] === t) {
            return { page: "category", attributes: { category: t, param: "tagid=" + MB_TAGS[i][1] } };
          }
        }
      }

      if (ns === "状态") {
        for (let i = 0; i < MB_STATUS.length; i++) {
          if (MB_STATUS[i][0] === t) {
            return { page: "category", attributes: { category: t, param: "tst=" + MB_STATUS[i][1] } };
          }
        }
      }

      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /**
   * 构建章节分组：{ "话": { "c_426476": "第1回 …" }, "番外": {...} }
   * - 站点每个分组都是倒序（新 → 旧），这里统一反转成「旧 → 新」；
   * - 纯数字 key 会被 JS 按数值升序重排，故加 "c_" 前缀锁定插入顺序。
   */
  _buildChapters(doc) {
    const blocks = doc.querySelectorAll("#chapterlistload .list");
    if (!blocks || typeof blocks.length !== "number" || blocks.length === 0) return null;

    // 分组名：取自 tab 文案，「话( 244 )」→「话」
    const labels = [];
    const tabNodes = doc.querySelectorAll(".chapterList .topBar .tool a");
    if (tabNodes && typeof tabNodes.length === "number") {
      for (let i = 0; i < tabNodes.length; i++) {
        const t = this._text(tabNodes[i]).replace(/\(\s*\d+\s*\)/g, "").trim();
        labels.push(t || "第" + (i + 1) + "组");
      }
    }

    const grouped = {};
    let gi = 0;
    let totalChapters = 0;

    for (let b = 0; b < blocks.length; b++) {
      const anchors = blocks[b].querySelectorAll("a");
      if (!anchors || typeof anchors.length !== "number") continue;

      // 先按 DOM 顺序（新 → 旧）收集，去重
      const items = [];
      const seen = {};
      for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        const href = this._attr(a, "href");
        // 与 loadEp 使用同一套规则：只认站内 /m<数字>/ 章节路由，
        // 这样 /mh-xxx/ 详情、/mh-list/ 之类不会混进章节列表。
        const epId = this._chapterId(href);
        if (!epId) continue;
        if (seen[epId]) continue;
        seen[epId] = true;
        const name = this._text(a) || "第" + epId + "话";
        items.push({ id: epId, name: name });
      }

      if (!items.length) continue;

      // 反转 → 旧 → 新
      const inner = {};
      for (let i = items.length - 1; i >= 0; i--) {
        inner["c_" + items[i].id] = items[i].name;
      }

      const gname = labels[gi] || "第" + (gi + 1) + "组";
      grouped[gname] = inner;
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
    const jsonStr = s.slice(l, r + 1);
    try {
      const obj = JSON.parse(jsonStr);
      return obj && typeof obj === "object" ? obj : null;
    } catch (e) {
      return null;
    }
  }

  /* ================================================================
   * 账号
   * —— 阅读无需登录，此段仅供收藏 / 阅读记录。
   *    登录：POST /login/（表单 txt_name / txt_password / check）
   *          失败仍 HTTP 200，页面含「账号或密码错误」。
   *    退出：GET /logout/ → 302 回首页。
   * ================================================================ */

  account = {
    login: async (account, password) => {
      const acc = this._s(account).trim();
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("请输入账号与密码");

      const body =
        "txt_name=" +
        encodeURIComponent(acc) +
        "&txt_password=" +
        encodeURIComponent(pwd) +
        "&check=0";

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
      if (this._s(html).indexOf("账号或密码错误") >= 0) throw new Error("登录失败：账号或密码错误");

      // 2) 仍渲染登录表单 → 视为未通过
      if (this._s(html).indexOf('id="txt_name"') >= 0) {
        throw new Error("登录失败：站点未通过校验（可能需要验证码，请改用网页登录）");
      }

      return "登录成功";
    },

    logout: async () => {
      try {
        await Network.get(this.baseUrl + "/logout/", this.headers);
      } catch (e) {
        // 302 可能被宿主直接抛错，这里忽略并继续清 cookie
      }
      try {
        Network.deleteCookies(this.baseUrl);
      } catch (e) {
        // ignore
      }
      return true;
    },

    /**
     * 待实测确认：登录成功后的落点与登录态判定。
     * 站点登录成功预期跳到首页（无 /login），失败则留在登录页（标题含「登录」）。
     */
    loginWithWebview: {
      url: MB_BASE + "/login/",
      checkStatus: (url, title) => {
        const u = this._s(url);
        const t = this._s(title);
        if (!u) return false;
        if (u.indexOf("manben.com") < 0) return false;
        if (u.indexOf("/login") >= 0) return false;
        if (t.indexOf("登录") >= 0) return false;
        return true;
      }
    },

    registerWebsite: MB_BASE + "/register/"
  };
}
