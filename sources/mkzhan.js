/**
 * 漫客栈 · Venera 漫画源
 * ==================================================================
 * 站点：https://www.mkzhan.com/
 * 解析方式：2026-12 线上实测（curl 直取 + 前端脚本反查接口 + 节点级核对）
 *
 * 【站点实测结论】
 *  1. 服务端为 openresty（响应头 X-Powered-By: mkzhan-main-release），
 *     无 Cloudflare、无 JS 挑战、无验证码；HTML 裸请求即 200，
 *     不校验 UA / Referer，但带 CDN 缓存（X-CCDN-CacheTTL 1800s）。
 *  2. **路由规则**
 *       详情：/ <漫画ID> /            例 /207622/
 *       章节：/ <漫画ID> / <章节ID>.html   例 /207622/1071413.html
 *       分类：/category/?theme_id=&finish=&audience=&copyright=
 *                    &is_free=&is_fee=&is_vip=&order=&page=
 *       更新：/update/（按天分 7 栏，无分页）
 *       排行：/top/ 与子榜 /top/popularity/（人气）、/top/collection/（收藏）、
 *             /top/ticket/（月票）、/top/score/（评分）、/top/latest/（新作）…
 *     不存在的漫画 ID 直接返回 **404 + 空响应体**（不是软 404）。
 *  3. **列表页**：分类 / 搜索均 **30 条/页**，分页条为 #Pagination，
 *     `.end` 的 href 带末页页码；分类页另有「共 N 条筛选结果」文案。
 *     页码越界不报错，返回 200 + 空列表，故 maxPage 以站点给出的末页为准。
 *  4. **排行榜**：每个榜单页服务端一次性渲染「周 / 月 / 总」3 个 tab
 *     （`.top-list__box`），人气榜等各 99 条，新作榜各 16 条，**无分页**。
 *     条目类名 `.top-list__box-item`。
 *  5. **详情页**：信息区 `.de-info__box`
 *       .comic-title                标题（文本纯净）
 *       .de-info__cover img        封面（懒加载 data-src，!cover-400 规格）
 *       .comic-author .name a      作者（可多个；单个节点内可能是 "A / B" 拼接串）
 *       .comic-status .text        「题材: 冒险 热血 玄幻」「收藏: …」「人气: …」
 *       .comic-intro .intro-total  完整简介（.intro 是截断版且混入「展开」按钮）
 *       .de-chapter__title span    连载 / 完结
 *       .update-time               「2026.12.09 更新至 第541话1 心」
 *  6. **章节列表**：整份一次性渲染在 `.chapter__list .chapter__list-box`
 *     （妖神记实测 982 条），节点为 li.j-chapter-item > a.j-chapter-link，
 *     带 data-chapterid 与 data-hreflink。**顺序为倒序（新 → 旧）**，本源反转为
 *     「旧 → 新」；纯数字 key 会被 JS 按数值升序重排，故加 "c_" 前缀锁序。
 *     章节名文本混入 iconfont 私有区字形（U+E000–U+F8FF，锁图标），需剥离。
 *  7. **章节图片（关键）**：阅读页 HTML 里 **没有图片节点**，
 *     只有 `<!-- 渲染章节图片 -->` 占位，前端用 `chapter/content/v1/` 接口拉取。
 *     - 新接口 `https://comic.mkzcdn.com/chapter/content/v1/?comic_id=&chapter_id=&uid=&sign=`
 *       需要登录态，未登录返回 `{"code":"302","message":"用户未登录"}`。
 *     - **旧接口 `https://comic.mkzcdn.com/chapter/content/?comic_id=&chapter_id=`
 *       免登录可用**，返回 `{"code":"200","data":[{"page_id":"…","image":"http://oss.mkzcdn.com/…"}]}`，
 *       一次给完整一话（实测 9–15 张），无分页、无加密、无 Base64。
 *     - image 字段是 **http://**，必须升级为 https；图床 oss.mkzcdn.com 实测
 *       不校验 Referer（带/不带均 200），本源仍统一补 Referer 以防收紧。
 *  8. **账号**：登录页 /login/（注册同页 tab）。前端调用
 *     `POST https://member.mkzcdn.com/login/account/`（表单 account / password），
 *     失败仍返回 HTTP 200 + `{"code":"102","message":"账号不存在或密码错误"}`。
 *     阅读完全不需要登录，account 段仅供收藏 / 阅读记录。
 *
 * 【待实测确认】
 *  - 登录成功响应体的具体字段（uid / sign / cookie 落点），以及登录后
 *    v1 高清接口能否直接读取 —— 本源不依赖，故未实现。
 *  - 站点是否有登出接口：`GET /logout/` 实测 404，本源 logout 仅清本地 cookie。
 *  - 若站点将来关闭旧接口或对 VIP 章节收紧，接口会返回 code 200 + `data: []`，
 *    本源按「该话暂无可读图片」给出提示（降级方案）。
 *  - 分类 theme_id 缺 11 / 22 / 25，站内筛选区未提供，故未列出。
 *
 * 【多作者标签】
 *  - 作者名先按 MKZ_AUTHOR_SPLIT（/ ／ | ｜ 、 , ， ; ； & ＆）拆分，逐段去空白、
 *    去重后写入 tags["作者"]，点击标签按「单个作者」搜索；副标题仍用 " / " 拼接展示。
 * ==================================================================
 */

const MKZ_BASE = "https://www.mkzhan.com";
/** 章节图片接口独立域（与主站不同域，但没有跨域限制） */
const MKZ_API = "https://comic.mkzcdn.com";
/** 账号接口独立域 */
const MKZ_MEMBER = "https://member.mkzcdn.com";

const MKZ_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 分类页每页条数（实测 30） */
const MKZ_LIST_PER_PAGE = 30;
/** 搜索页每页条数（实测 30） */
const MKZ_SEARCH_PER_PAGE = 30;

/**
 * 多作者分隔符：站点常见 "A / B"、"A、B"、"A & B"、"A；B" 等拼接写法。
 * 只在这些符号处拆分，避免把作者名中的「·」「-」等字符误切。
 */
const MKZ_AUTHOR_SPLIT = /[\/／|｜、,，;；&＆]/;

/**
 * 题材 → theme_id
 * 实测来源：/category/ 筛选区 <a href="/category/?theme_id=N">
 */
const MKZ_THEMES = [
  ["霸总", 1],
  ["修真", 2],
  ["恋爱", 3],
  ["校园", 4],
  ["冒险", 5],
  ["搞笑", 6],
  ["生活", 7],
  ["热血", 8],
  ["架空", 9],
  ["后宫", 10],
  ["玄幻", 12],
  ["悬疑", 13],
  ["恐怖", 14],
  ["灵异", 15],
  ["动作", 16],
  ["科幻", 17],
  ["战争", 18],
  ["古风", 19],
  ["穿越", 20],
  ["竞技", 21],
  ["励志", 23],
  ["同人", 24],
  ["真人", 26]
];

/** 进度 → finish */
const MKZ_PROGRESS = [
  ["连载", 1],
  ["完结", 2]
];

/** 受众 → audience */
const MKZ_AUDIENCES = [
  ["少年", 1],
  ["少女", 2],
  ["青年", 3],
  ["少儿", 4]
];

/** 版权 → copyright */
const MKZ_COPYRIGHT = [
  ["独家", 1],
  ["合作", 2]
];

/**
 * 资费 → 三个独立键（站点用 is_free / is_fee / is_vip 分别表示，
 * 不是同一个键的枚举值，因此这里直接写整段参数）
 */
const MKZ_FEES = ["is_free=1-免费", "is_fee=1-付费", "is_vip=1-VIP"];

/** 排序 → order（1 热门人气 / 2 更新时间） */
const MKZ_ORDERS = [
  ["热门人气", 1],
  ["更新时间", 2]
];

class MkzhanSource extends ComicSource {
  /* ================================================================
   * 元信息
   * ================================================================ */

  name = "漫客栈";

  key = "mkzhan";

  version = "1.0.0";

  minAppVersion = "1.16.0";

  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/mkzhan.js";

  baseUrl = MKZ_BASE;

  /**
   * 站点页面不校验 UA / Referer，但章节接口在独立子域上，
   * 统一带 Referer 更贴近浏览器行为，也为将来收紧留余量。
   */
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

  /* ================================================================
   * 安全工具
   * —— 宿主桥接（Dart）返回的可能是 null / 数字 / Map，
   *    对它们直接调 .indexOf / .includes 会抛 NoSuchMethodError，
   *    所以所有取值先经 _s() 收口成字符串，节点访问全部判空。
   * ================================================================ */

  /** 任意值 → 字符串（null / undefined / 对象 → ""） */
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

  /**
   * 清洗文本：
   *  1) 去掉 iconfont 私有区字形（U+E000–U+F8FF，页面里的锁、箭头等图标）
   *  2) 去掉零宽字符与 BOM
   *  3) 压缩空白
   */
  _clean(s) {
    let t = this._s(s);
    if (!t) return "";
    t = t.replace(/[\uE000-\uF8FF]/g, "");
    t = t.replace(/[\u200B-\u200F\u2028\u2029\uFEFF]/g, "");
    t = t.replace(/\s+/g, " ");
    return t.trim();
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
    return this._clean(raw);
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

  /** 安全读取桥接对象 / Map 的字段 */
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

  /* ================================================================
   * ID / URL 工具
   * ================================================================ */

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
   * 图片 URL 规整：http → https（接口只给 http），路径做百分号编码，
   * 查询串原样保留；JSON 里可能带转义斜杠 \/ ，一并还原。
   */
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
    try {
      out = encodeURI(path);
    } catch (e) {
      out = path;
    }
    return out + query;
  }

  /**
   * 漫画 ID：只取路径里第一段纯数字
   * 兼容 "207622"、"/207622/"、"https://www.mkzhan.com/207622/"、
   * 以及章节 URL "https://www.mkzhan.com/207622/1071413.html"（取 207622）
   */
  _comicId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    let p = s.replace(/^https?:\/\/[^/]+/i, "");
    p = p.replace(/[?#].*$/, "");
    const segs = p.split("/");
    for (let i = 0; i < segs.length; i++) {
      const seg = this._s(segs[i]).trim();
      if (/^\d+$/.test(seg)) return seg;
    }
    return "";
  }

  /**
   * 章节 ID：唯一规则，loadInfo 与 loadEp 共用
   * 兼容 "c_1071413"（chapters 的 key）、"1071413"、"/207622/1071413.html"、
   * 以及完整章节 URL；返回纯数字字符串，识别不到则 ""。
   */
  _chapterId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const key = s.match(/^c_(\d+)$/i);
    if (key && key[1]) return key[1];
    if (/^\d+$/.test(s)) return s;
    const p = s.replace(/[?#].*$/, "");
    const tail = p.match(/\/(\d+)\.html?$/i);
    if (tail && tail[1]) return tail[1];
    return "";
  }

  /**
   * 章节 ID → 数字（支持桥接传来的对象）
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
    return this._chapterId(v);
  }

  /**
   * 从 loadEp 的实参中定位 (漫画 ID, 章节 ID)。
   * 宿主签名固定为 `loadEp(comicId, epId)` —— 第一个是漫画 ID（本参数还会被
   * 直接当成接口的 comic_id 使用，必填），第二个才是章节 ID。
   * 兼容旧签名 `loadEp(epId)`：首参呈章节形态（c_123 / 123 / …/123.html）时
   * 当章节用；若首参是**完整章节 URL**，还能顺带反推出漫画 ID
   * （单独一个 c_123 不含漫画 ID，本接口无法只凭章节 ID 取图，会明确报错）。
   */
  _resolveEpArg(comicId, epId) {
    const rawComic = this._s(comicId).trim();
    const rawEp = this._s(epId).trim();

    let cid = this._comicId(rawComic);
    let eid = this._epId(rawEp);

    if (!eid) {
      // 旧签名：首个参数即章节
      eid = this._chapterId(rawComic);
    }

    if (!cid) {
      // 从章节 URL（形如 /207622/476064.html）反推漫画 ID
      const urlLike = rawComic.indexOf(".html") >= 0 ? rawComic : rawEp;
      if (urlLike) {
        cid = this._comicId(urlLike.replace(/\/\d+\.html?.*$/i, ""));
      }
    }

    return { cid: cid, eid: eid };
  }

  /** 拼接非空片段 */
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
      try {
        one = parseOne(nodes[i]);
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

  /* ================================================================
   * 筛选参数
   * ================================================================ */

  /** "theme_id=12" → {theme_id:"12"}；支持 "a=1&b=2" */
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
   * 宿主传入的选项形如 "finish=1-连载"，取 "-" 前的键值对；
   * 以 "-" 开头的（"-全部"）视为清空，直接跳过。
   */
  _applyOptions(params, options) {
    if (!options) return params;
    let list = [];
    if (typeof options === "string") list = [options];
    else if (typeof options.length === "number") list = options;
    else return params;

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
    return params;
  }

  /** 只保留纯数字字符串，避免任意输入拼进 URL */
  _numOf(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    return /^\d+$/.test(s) ? s : "";
  }

  /** 参数对象 → 查询串（只放行纯数字值，page>1 才追加） */
  _query(params, page) {
    const out = [];
    for (const k in params) {
      if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
      const key = this._numOf(k) ? "" : this._s(k).trim();
      if (!key || !/^[a-z_]+$/i.test(key)) continue;
      const v = this._numOf(params[k]);
      if (!v) continue;
      out.push(encodeURIComponent(key) + "=" + encodeURIComponent(v));
    }
    if (page && page > 1) out.push("page=" + page);
    return out.length ? "?" + out.join("&") : "";
  }

  /* ================================================================
   * 网络
   * ================================================================ */

  /** GET 页面；404 给出可读错误（站点对不存在漫画返回 404 + 空体） */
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
    const body = this._s(res && res.body);
    if (status === 200) return body;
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
    const body = this._s(res && res.body).trim();
    if (status !== 200) throw new Error("漫客栈：接口异常（HTTP " + status + "）");
    if (!body) return null;
    try {
      return JSON.parse(body);
    } catch (e) {
      return null;
    }
  }

  /* ================================================================
   * 列表项解析
   * ================================================================ */

  /**
   * 通用漫画卡片：.common-comic-item（分类页 / 搜索页 / 更新页共用）
   *   a.cover[href=/<id>/]                      详情链接
   *   a.cover img[data-src]                     封面（懒加载，兜底 src）
   *   a.cover .comic-feature                    一句话卖点
   *   p.comic__title a                          标题
   *   p.comic-update a.hl                       最新章节
   *   p.comic-count                             人气 / 收藏
   */
  _parseListItem(el) {
    if (!el) return null;

    const coverA = el.querySelector("a.cover");
    const titleA = el.querySelector("p.comic__title a") || coverA;
    const href = this._attr(titleA, "href") || this._attr(coverA, "href");
    const id = this._comicId(href);
    const title = this._clean(this._text(titleA)) || this._clean(this._attr(coverA, "alt"));
    if (!id || !title) return null;

    const coverEl = el.querySelector("a.cover img") || el.querySelector("img");
    let cover = this._imgUrl(this._attr(coverEl, "data-src"));
    if (!cover) cover = this._imgUrl(this._attr(coverEl, "src"));

    const feature = this._clean(this._text(el.querySelector("a.cover .comic-feature")));
    const latest = this._clean(this._text(el.querySelector("p.comic-update a.hl")));
    const count = this._clean(this._text(el.querySelector("p.comic-count")));

    const sub = [];
    if (latest) sub.push("更至 " + latest);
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

  /**
   * 排行条目：.top-list__box-item
   *   span.tag                    名次
   *   a.cover[href=/<id>/]        详情
   *   p.comic__title a            标题
   *   p.comic-author a            作者
   *   p.comic-feature             卖点
   *   p.comic-update a            最新章节
   *   p.comic-count               周点击 / 月点击
   */
  _parseRankItem(el) {
    if (!el) return null;

    const coverA = el.querySelector("a.cover");
    const titleA = el.querySelector("p.comic__title a") || coverA;
    const href = this._attr(titleA, "href") || this._attr(coverA, "href");
    const id = this._comicId(href);
    const title = this._clean(this._text(titleA)) || this._clean(this._attr(coverA, "alt"));
    if (!id || !title) return null;

    const coverEl = el.querySelector("a.cover img") || el.querySelector("img");
    let cover = this._imgUrl(this._attr(coverEl, "data-src"));
    if (!cover) cover = this._imgUrl(this._attr(coverEl, "src"));

    const rank = this._clean(this._text(el.querySelector("span.tag")));
    const author = this._clean(this._text(el.querySelector("p.comic-author a")));
    const feature = this._clean(this._text(el.querySelector("p.comic-feature")));
    const latest = this._clean(this._text(el.querySelector("p.comic-update a")));
    const count = this._clean(this._text(el.querySelector("p.comic-count")));

    const sub = [];
    if (rank) sub.push("第 " + rank + " 名");
    if (author) sub.push(author);
    if (latest) sub.push("更至 " + latest);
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

  /** 解析通用漫画列表区（选择器传入，便于复用） */
  _parseListNodes(nodes) {
    return this._dedupe(this._collect(nodes, (n) => this._parseListItem(n)));
  }

  /**
   * 分页条 → 末页页码。
   * #Pagination 结构：<a class="end" href="…&page=69">69</a>
   * 单页 / 无结果时没有 .end，此时退回「共 N 条」文案推算。
   */
  _maxPageOf(doc, html, perPage, currentPage) {
    let maxPage = currentPage;

    const endNode = doc.querySelector("#Pagination .end");
    if (endNode) {
      // href 里可能是 &amp;page=69，先还原实体再取页码
      const href = this._attr(endNode, "href").replace(/&amp;/g, "&");
      const m = href.match(/[?&]page=(\d+)/);
      if (m && m[1]) {
        const n = Number(m[1]);
        if (n > 0) maxPage = n;
      }
    } else {
      const total = this._totalOf(html);
      if (total > 0) {
        maxPage = Math.ceil(total / perPage);
      }
    }

    if (!(maxPage >= currentPage)) maxPage = currentPage;
    return maxPage;
  }

  /** 「共 <span class="hl">2041</span> 条筛选结果」→ 2041 */
  _totalOf(html) {
    const s = this._s(html);
    let m = s.match(/共\s*<span[^>]*>\s*(\d+)\s*<\/span>\s*条/);
    if (m && m[1]) return Number(m[1]) || 0;
    m = s.match(/共\s*(\d+)\s*条/);
    return m && m[1] ? Number(m[1]) || 0 : 0;
  }

  /* ================================================================
   * 发现页（严格 3 栏，标题统一前缀「漫客栈·」）
   * ================================================================ */

  explore = [
    {
      /**
       * 最近更新：GET /category/?order=2&page=N
       * 站点「更新时间」排序即最近更新（2041 条 / 69 页 / 30 条一页），
       * 比 /update/（按天分 7 栏、无分页、每天约 10 条）更适合做发现页栏目。
       */
      title: "漫客栈·最近更新",
      type: "multiPageComicList",
      load: async (page) => {
        const p = Math.max(1, Number(page) || 1);
        const html = await this._get("/category/" + this._query({ order: 2 }, p));
        const doc = new HtmlDocument(html);
        try {
          const comics = this._parseListNodes(doc.querySelectorAll(".cate-comic-list .common-comic-item"));
          const maxPage = this._maxPageOf(doc, html, MKZ_LIST_PER_PAGE, p);
          return { comics: comics, maxPage: maxPage };
        } finally {
          doc.dispose();
        }
      }
    },
    {
      /**
       * 人气榜：GET /top/popularity/
       * 服务端一次渲染「周 / 月 / 总」3 组，各 99 条，无分页。
       */
      title: "漫客栈·人气榜",
      type: "multiPartPage",
      load: async () => {
        const html = await this._get("/top/popularity/");
        return this._parseRankPage(html);
      }
    },
    {
      /**
       * 新作榜：GET /top/latest/
       * 同为「周 / 月 / 总」3 组，各 16 条（新上架作品）。
       */
      title: "漫客栈·新作榜",
      type: "multiPartPage",
      load: async () => {
        const html = await this._get("/top/latest/");
        return this._parseRankPage(html);
      }
    }
  ];

  /**
   * 排行榜页 → multiPartPage 结构
   * .top-list__type-nav li   周 / 月 / 总
   * .top-list__box           对应 3 个榜单块
   */
  _parseRankPage(html) {
    const doc = new HtmlDocument(html);
    try {
      const boxes = doc.querySelectorAll(".top-list__box");
      if (!boxes || typeof boxes.length !== "number" || boxes.length === 0) return [];

      const tabs = [];
      const tabNodes = doc.querySelectorAll(".top-list__type-nav li");
      if (tabNodes && typeof tabNodes.length === "number") {
        for (let i = 0; i < tabNodes.length; i++) {
          tabs.push(this._clean(this._text(tabNodes[i])));
        }
      }

      const parts = [];
      for (let b = 0; b < boxes.length; b++) {
        const comics = this._dedupe(
          this._collect(boxes[b].querySelectorAll(".top-list__box-item"), (n) => this._parseRankItem(n))
        );
        if (!comics.length) continue;
        const label = tabs[b] || "第" + (b + 1);
        parts.push({
          title: label + "榜",
          comics: comics,
          viewMore: null
        });
      }
      return parts;
    } finally {
      doc.dispose();
    }
  }

  /* ================================================================
   * 分类页
   * —— 站点筛选全部走 /category/ 的查询参数：
   *    theme_id / finish / audience / copyright / is_free|is_fee|is_vip / order / page
   * ================================================================ */

  category = {
    title: "漫客栈",
    enableRankingPage: false,
    parts: [
      {
        name: "题材",
        type: "fixed",
        itemType: "category",
        categories: ["全部"].concat(MKZ_THEMES.map((x) => x[0])),
        categoryParams: [""].concat(MKZ_THEMES.map((x) => "theme_id=" + x[1]))
      }
    ]
  };

  categoryComics = {
    optionList: [
      {
        label: "进度",
        options: ["-全部"].concat(MKZ_PROGRESS.map((x) => "finish=" + x[1] + "-" + x[0]))
      },
      {
        label: "受众",
        options: ["-全部"].concat(MKZ_AUDIENCES.map((x) => "audience=" + x[1] + "-" + x[0]))
      },
      {
        label: "版权",
        options: ["-全部"].concat(MKZ_COPYRIGHT.map((x) => "copyright=" + x[1] + "-" + x[0]))
      },
      {
        label: "资费",
        options: ["-全部"].concat(MKZ_FEES)
      },
      {
        label: "排序",
        options: MKZ_ORDERS.map((x) => "order=" + x[1] + "-" + x[0])
      }
    ],

    /**
     * @param {string} category 分类名（本源不依赖，仅展示）
     * @param {string|null} param 形如 "theme_id=12"
     * @param {string[]|null} options 各分组选中值
     * @param {number} page 1 起
     */
    load: async (category, param, options, page) => {
      const params = this._parseParams(param);
      this._applyOptions(params, options);

      // 未指定排序时按站点默认「热门人气」
      if (!this._numOf(params.order)) params.order = "1";

      const p = Math.max(1, Number(page) || 1);
      const html = await this._get("/category/" + this._query(params, p));
      const doc = new HtmlDocument(html);
      try {
        const comics = this._parseListNodes(doc.querySelectorAll(".cate-comic-list .common-comic-item"));
        const maxPage = this._maxPageOf(doc, html, MKZ_LIST_PER_PAGE, p);
        return { comics: comics, maxPage: maxPage };
      } finally {
        doc.dispose();
      }
    }
  };

  /* ================================================================
   * 搜索
   * —— GET /search/?keyword=<编码>&page=N，30 条/页
   *    总数取页面文案「"关键词"搜索结果（66）」；
   *    无结果时站点会回退成「为您推荐」，必须显式识别，否则会把推荐当成结果。
   * ================================================================ */

  search = {
    load: async (keyword, options, page) => {
      const kw = this._clean(keyword);
      if (!kw) return { comics: [], maxPage: 1 };

      const p = Math.max(1, Number(page) || 1);
      const path = "/search/?keyword=" + encodeURIComponent(kw) + (p > 1 ? "&page=" + p : "");

      let html = "";
      try {
        html = await this._get(path);
      } catch (e) {
        // 站点偶发 5xx / 空响应，按空结果处理，避免整页报错
        return { comics: [], maxPage: p };
      }

      const doc = new HtmlDocument(html);
      try {
        const headText = this._clean(this._text(doc.querySelector(".search_head")));

        // 无结果：站点会推荐一批不相关作品，这里必须返回空
        if (headText.indexOf("没有找到") >= 0 || headText.indexOf("暂无") >= 0) {
          return { comics: [], maxPage: p };
        }

        const comics = this._parseListNodes(doc.querySelectorAll(".search-comic-list .common-comic-item"));

        // 「"妖"搜索结果（66）」→ 66
        let total = 0;
        const m = headText.match(/搜索结果\s*[（(]\s*(\d+)\s*[）)]/);
        if (m && m[1]) total = Number(m[1]) || 0;
        if (!total) {
          const raw = this._s(html).match(/搜索结果\s*[（(]\s*(\d+)\s*[）)]/);
          if (raw && raw[1]) total = Number(raw[1]) || 0;
        }

        let maxPage = p;
        if (total > 0) {
          maxPage = Math.ceil(total / MKZ_SEARCH_PER_PAGE);
          if (maxPage < p) maxPage = p;
        } else if (comics.length >= MKZ_SEARCH_PER_PAGE) {
          maxPage = p + 1;
        }

        return { comics: comics, maxPage: maxPage };
      } finally {
        doc.dispose();
      }
    }
  };

  /* ================================================================
   * 详情 / 章节 / 图片
   * ================================================================ */

  comic = {
    idMatch: "mkzhan\\.com/(\\d+)",

    link: {
      domains: ["www.mkzhan.com", "mkzhan.com"],
      linkToId: (url) => {
        const id = this._comicId(url);
        return id ? id : null;
      }
    },

    /**
     * 详情页：GET /<漫画ID>/
     * 关键节点见文件头「详情页」一节。
     */
    loadInfo: async (id) => {
      const cid = this._comicId(id);
      if (!cid) throw new Error("漫客栈：缺少作品 ID");

      const html = await this._get("/" + cid + "/");
      const doc = new HtmlDocument(html);
      try {
        const box = doc.querySelector(".de-info__box");
        if (!box) throw new Error("漫客栈：详情页未找到 .de-info__box（页面结构可能已变更）");

        // ---- 标题
        let title = this._clean(this._text(box.querySelector(".comic-title")));
        if (!title) {
          // 兜底：<title> 形如「妖神记_妖神记漫画_…」
          const t = this._s(html).match(/<title>([^<]*)<\/title>/);
          if (t && t[1]) title = this._clean(this._s(t[1]).split("_")[0]);
        }
        if (!title) throw new Error("漫客栈：详情页未解析到标题");

        // ---- 封面（懒加载 data-src 优先）
        const coverEl = box.querySelector(".de-info__cover img");
        let cover = this._imgUrl(this._attr(coverEl, "data-src"));
        if (!cover) cover = this._imgUrl(this._attr(coverEl, "src"));

        // ---- 作者（可能多个：多个 <a>，或单节点里 "A / B" 这类拼接串）
        const authorNames = [];
        const aNodes = box.querySelectorAll(".comic-author .name a");
        if (aNodes && typeof aNodes.length === "number") {
          for (let i = 0; i < aNodes.length; i++) {
            const raw = this._clean(this._text(aNodes[i]));
            if (!raw) continue;
            // 同一节点内也可能是拼接串，按常见分隔符拆开；逐段去空白并去重，
            // 这样点击标签会按「单个作者」检索，而不是拿整串去搜。
            const pieces = raw.split(MKZ_AUTHOR_SPLIT);
            for (let j = 0; j < pieces.length; j++) {
              const name = this._clean(pieces[j]);
              if (name && authorNames.indexOf(name) < 0) authorNames.push(name);
            }
          }
        }
        // 展示用：仍保留拼接形态，避免详情页副标题排版跳变
        const author = authorNames.join(" / ");

        // ---- 题材 / 收藏 / 人气：「题材: 冒险 热血 玄幻」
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

        // ---- 状态：.de-chapter__title 第一个 span 为「连载 / 完结」
        const statusText = this._clean(this._text(doc.querySelector(".de-chapter__title span")));

        // ---- 简介：.intro-total 为完整版，.intro 是截断版且混入「展开」
        let description = this._clean(this._text(doc.querySelector(".comic-intro .intro-total")));
        if (!description) {
          description = this._clean(this._text(doc.querySelector(".comic-intro .intro")));
          description = description.replace(/\s*展开\s*$/, "").trim();
        }

        // ---- 更新时间：「2026.12.09 更新至 第541话1 心」
        let updateTime = "";
        const ut = this._clean(this._text(doc.querySelector(".update-time")));
        const um = ut.match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
        if (um) {
          const mm = Number(um[2]) < 10 ? "0" + Number(um[2]) : "" + Number(um[2]);
          const dd = Number(um[3]) < 10 ? "0" + Number(um[3]) : "" + Number(um[3]);
          updateTime = um[1] + "-" + mm + "-" + dd;
        }

        // ---- 章节
        const chapters = this._buildChapters(doc);

        // ---- 标签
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
          chapters: chapters,
          updateTime: updateTime,
          url: this.baseUrl + "/" + cid + "/"
        });
      } finally {
        doc.dispose();
      }
    },

    /**
     * 章节图片：GET https://comic.mkzcdn.com/chapter/content/?comic_id=&chapter_id=
     * 返回 {"code":"200","data":[{"page_id":"…","image":"http://oss.mkzcdn.com/…"}]}
     * - 一次给完整一话，无分页；
     * - image 是 http，需升级 https；
     * - 无效章节 / 收紧后返回 code 200 + data: []；
     * - v1 高清接口需登录（code 302），本源不使用。
     */
    loadEp: async (comicId, epId) => {
      const arg = this._resolveEpArg(comicId, epId);

      if (!arg.eid) {
        // 无分章作品（chapters: null）宿主会传空 epId，按规范返回空图集
        if (!this._s(epId).trim() && !this._s(comicId).trim()) return { images: [] };
        throw new Error(
          "漫客栈：未识别到章节 ID（epId=" +
            (this._s(epId) || "空") +
            "，comicId=" +
            (this._s(comicId) || "空") +
            "）"
        );
      }

      if (!arg.cid) {
        // 接口强制要求 comic_id（缺失会返回 code 101）
        throw new Error("漫客栈：缺少作品 ID，无法请求章节图片（epId=" + arg.eid + "）");
      }

      const url =
        MKZ_API +
        "/chapter/content/?comic_id=" +
        encodeURIComponent(arg.cid) +
        "&chapter_id=" +
        encodeURIComponent(arg.eid) +
        "&d=" +
        new Date().getTime();

      const json = await this._getJson(url);
      if (!json || typeof json !== "object") {
        throw new Error("漫客栈：章节接口返回无法解析（可能是风控拦截页）");
      }

      const code = this._s(json.code).trim();
      if (code !== "200") {
        const msg = this._clean(json.message) || ("code=" + (code || "空"));
        throw new Error("漫客栈：章节接口返回异常（" + msg + "）");
      }

      const list = json.data;
      if (!list || typeof list.length !== "number") {
        throw new Error("漫客栈：章节接口未返回图片列表");
      }

      const images = [];
      const seen = {};
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item !== "object") continue;
        const raw = this._s(this._objField(item, "image")).trim();
        if (!raw) continue;
        const u = this._imgUrl(raw);
        if (!u || seen[u]) continue;
        seen[u] = true;
        images.push(u);
      }

      if (!images.length) {
        throw new Error("漫客栈：该话暂无可读图片（可能为 VIP / 付费章节，或章节已下架）");
      }

      return { images: images };
    },

    /**
     * 正文图片请求头。
     * 实测 oss.mkzcdn.com 不校验 Referer（带/不带均 200），
     * 仍统一补上，保持与缩略图一致，并为将来收紧留余量。
     */
    onImageLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": MKZ_UA,
        Referer: MKZ_BASE + "/"
      }
    }),

    /** 封面缩略图：oss.mkzcdn.com 同样不校验，配置保持一致 */
    onThumbnailLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": MKZ_UA,
        Referer: MKZ_BASE + "/"
      }
    }),

    /**
     * 标签点击：
     *  - 题材 → 分类页（theme_id）
     *  - 状态 → 分类页（finish）
     *  - 作者 / 其它 → 搜索
     */
    onClickTag: (namespace, tag) => {
      const t = this._clean(tag);
      if (!t) return null;
      const ns = this._s(namespace);

      if (ns === "题材" || ns === "分类") {
        for (let i = 0; i < MKZ_THEMES.length; i++) {
          if (MKZ_THEMES[i][0] === t) {
            return {
              page: "category",
              attributes: { category: t, param: "theme_id=" + MKZ_THEMES[i][1] }
            };
          }
        }
      }

      if (ns === "状态") {
        for (let i = 0; i < MKZ_PROGRESS.length; i++) {
          if (MKZ_PROGRESS[i][0] === t) {
            return {
              page: "category",
              attributes: { category: t, param: "finish=" + MKZ_PROGRESS[i][1] }
            };
          }
        }
      }

      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /**
   * 构建章节列表。
   * - 站点整份渲染在 .chapter__list-box 里，顺序为倒序（新 → 旧），反转成「旧 → 新」；
   * - 纯数字 key 会被 JS 按数值升序重排，故加 "c_" 前缀锁定插入顺序；
   * - 章节名混入 iconfont 私有区字形，已在 _clean 中剥离。
   */
  _buildChapters(doc) {
    const nodes = doc.querySelectorAll(".chapter__list-box li.j-chapter-item a.j-chapter-link");
    if (!nodes || typeof nodes.length !== "number" || nodes.length === 0) return null;

    const items = [];
    const seen = {};
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const id = this._chapterId(this._attr(a, "data-chapterid")) || this._chapterId(this._attr(a, "data-hreflink"));
      if (!id) continue;
      if (seen[id]) continue;
      seen[id] = true;
      const name = this._clean(this._text(a)) || "第" + id + "话";
      items.push({ id: id, name: name });
    }

    if (!items.length) return null;

    const chapters = {};
    for (let i = items.length - 1; i >= 0; i--) {
      chapters["c_" + items[i].id] = items[i].name;
    }
    return chapters;
  }

  /* ================================================================
   * 账号
   * —— 阅读无需登录，此段仅供收藏 / 阅读记录。
   *    登录：POST https://member.mkzcdn.com/login/account/（表单 account / password）
   *          失败仍 HTTP 200，响应体 code=102 + message。
   *    登出：站内无 /logout/（实测 404），仅清本地 cookie。
   * ================================================================ */

  account = {
    login: async (account, password) => {
      const acc = this._clean(account);
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("请输入账号与密码");

      const body =
        "account=" + encodeURIComponent(acc) + "&password=" + encodeURIComponent(pwd);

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
      try {
        json = JSON.parse(raw);
      } catch (e) {
        json = null;
      }
      if (!json || typeof json !== "object") {
        // 站点异常时会返回 HTML 拦截页
        throw new Error("登录失败：接口返回无法解析（可能需要验证码，请改用网页登录）");
      }

      const code = this._s(json.code).trim();
      const msg = this._clean(json.message);
      if (code !== "200") throw new Error("登录失败：" + (msg || "code=" + (code || "空")));

      return "登录成功";
    },

    logout: async () => {
      // 站内无独立登出接口（/logout/ 实测 404），只清本地 cookie
      try {
        Network.deleteCookies(MKZ_BASE);
      } catch (e) {
        // ignore
      }
      try {
        Network.deleteCookies(MKZ_MEMBER);
      } catch (e) {
        // ignore
      }
      return true;
    },

    /**
     * 网页登录：/login/ 与注册同页（tab 切换）。
     * 待实测确认：登录成功后是否 302 回首页、页面是否仍带「登录」字样。
     */
    loginWithWebview: {
      url: MKZ_BASE + "/login/",
      checkStatus: (url, title) => {
        const u = this._s(url);
        const t = this._s(title);
        if (!u) return false;
        if (u.indexOf("mkzhan.com") < 0) return false;
        if (u.indexOf("/login") >= 0) return false;
        if (t.indexOf("登录") >= 0) return false;
        return true;
      }
    },

    registerWebsite: MKZ_BASE + "/login/"
  };
}
