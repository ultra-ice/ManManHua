/**
 * 哔咔漫画 · Venera 漫画源
 * ==================================================================
 * 入口：https://bikawebapp.com/ （PicaWeb 网页版）
 *       https://manhuabika.com/  （同名镜像，实测 502 / 不可达，仅作备用）
 * 解析方式：2026-12 线上实测（curl 抓入口 + 反查前端 bundle + 复现签名算法 + 逐接口探测）
 *
 * 标识：key = "pica"，脚本文件 sources/pica.js，类名 PicaSource。
 *   v1.0.1：把原先的 bika 标识（key / 文件名 / 类名 / 常量前缀 / cookie 键）统一为 pica。
 *   v1.0.2：修复签名漏掉 query 导致带参接口（/comics?s=dd、leaderboard、eps 等）
 *           一律被服务端降级为「200 + 无 data」的问题；token 增加进程级内存副本，
 *           跨实例/跨请求稳定注入 authorization；已登录时的空 data 改为换线路重试，
 *           并区分「未登录」与「已登录但受限」两种提示。
 *   v1.0.3：浏览榜 /comics/leaderboard 在部分线路对有效 token 也回 401（同一 token
 *           访问 /comics、详情、章节均正常），改为 soft401 处理：按参数与前端完全一致
 *           （tt/ct，不再带 page）→ 逐线路重试 → 仍被拒则降级为「最多观看」，
 *           不再整栏抛 Login expired。
 *
 * 【一、站点形态：纯 SPA，无 HTML 可解析】
 *  入口页只有 3.7 KB 的挂载壳（<div id="root"> + boot-guardian），
 *  所有内容由 React 前端（rolldown 打包，懒加载 chunk）在浏览器里渲染。
 *  因此本源 **完全不使用 HtmlDocument**，全部数据走官方 JSON 接口，
 *  `/comic/<id>`、`/comic/reader/<id>/<order>` 这类路由只用于 `link` 回填。
 *
 * 【二、分流机制：线路表来自前端 src/domain/hosts/picaSources.ts】
 *  前端内置一份线路清单（原文摘要）：
 *     official_direct   官方直连   picacomic.com   （available: true；首测连接超时，复测可用）
 *     official_enhanced 官方增强   picacomic.com   （available: false）
 *     smart_pool        智能优选   picacomic.com   （available: false）
 *     proxy1_direct     分流1      go2778.com      （backup: true）
 *     proxy2_direct     分流2      part26.art      ← 前端默认线路
 *     proxy3_direct     分流3      part26.click
 *     proxy4_direct     分流4      part26.help
 *     proxy5_direct     分流5      part26.sbs
 *     proxy6_direct     分流6      part26.top
 *  接口 origin = `https://picaapi.` + domain，探针路径统一为 `/status.json`。
 *  实测：`https://picaapi.part26.art/status.json` → `{"code":200,"message":"ok"}`；
 *        `https://picaapi.picacomic.com/status.json` → 首测连接超时，复测返回 400/1001
 *        （该域对 accept 头校验更严，属正常现象）。
 *  本源实现「线路池 + 自动回退」：一次请求内顺序尝试各线路，首个成功者被记住，
 *  后续请求从上次成功的线路开始，任一线路网络异常 / 5xx 立即换下一条。
 *
 * 【三、鉴权：请求签名（header）+ 登录 token（authorization）】
 *  每个请求必须带 8 个签名头（前端 live 协议，顺序无关）：
 *     app-channel: 1        app-uuid: webUUIDv2     app-version: 20251017
 *     app-platform: android time: <秒级时间戳>       nonce: <32 位小写 hex>
 *     image-quality: 1      signature: <HMAC-SHA256>
 *  签名原文（整体转小写）= path + time + nonce + method + 固定后缀
 *      path  = 接口路径，去掉前导 "/"，**必须包含 query 原串**（v1.0.2 修正）
 *      method= 大写 HTTP 方法
 *      后缀  = "C69BAF41DA5ABD1FFEDC6D2FEA56B"
 *  实测证据（同一 URL，只改签名覆盖范围）：
 *     /comics?page=1&s=dd  签「含 query」→ 401 1005（签名通过、只是未登录）
 *                          签「不含 query」→ 200 {"code":200,"message":"success"}（无 data）
 *     /comics/5827/eps?page=1、/comics/leaderboard?tt=H24&ct=VC 表现完全相同。
 *     这正是「登录后 /comics?s=dd 仍报没有返回数据」的根因。
 *  HMAC 密钥为前端内置常量，经其自定义解码（base64 → 按 "PicaWeb2025" 播种的
 *  Fisher-Yates 置乱 → 逐字符 XOR 42 → base64）还原后得到，本源直接内置明文。
 *  实测证据（同一 URL 只改签名）：
 *     签名正确 + 未登录 → 401 {"code":401,"error":"1005","message":"unauthorized"}
 *     签名错误          → 200 {"code":200,"message":"success"}（被签名闸门拦下，静默降级）
 *     accept 头非法     → 400 {"code":400,"error":"1001","message":"the format of accept header is invalid"}
 *  → 说明「能拿到 401 而未拿到 1001/静默 200」即签名已通过。
 *
 *  Accept 必须为 `application/vnd.picacomic.com.v1+json`（用 application/json 会 1001）。
 *
 *  登录：POST `/auth/sign-in`，JSON `{"email":"…","password":"…"}`，
 *  成功后把 `data.token` 原样放进后续请求的 `authorization` 头（**不加 Bearer 前缀**，
 *  前端代码即 `header('authorization', credential.token)`）。
 *
 * 【四、关键实测结论：未登录 = 空数据】
 *  该站所有内容接口都要求登录。未带 token 时：
 *     GET /comics?page=1&s=dd   → 200 且 **只有 {"code":200,"message":"success"}，没有 data**
 *     GET /comics/5827          → 401 1005
 *     GET /categories           → 401 1005
 *     GET /keywords             → 401 1005
 *     GET /comics/random        → 401 1005
 *  即「200 + 无 data」也是一种未登录表现形式。本源对这两种情况分别给出可读提示，
 *  已登录状态遇到 401 会抛 `Login expired` 触发宿主自动重登。
 *
 * 【五、接口清单（路径与参数取自前端路由表，非猜测）】
 *   GET  /comics?page=N&s=<dd|da|ld|vd>[&c=分类][&t=标签][&a=作者][&ct=汉化][&ca=作者ID]
 *   GET  /comics/{comicId}
 *   GET  /comics/{comicId}/eps?page=N
 *   GET  /comics/{comicId}/order/{order}/pages?page=N
 *   GET  /comics/leaderboard?tt=<H24|D7|D30>&ct=VC
 *   GET  /comics/random
 *   GET  /categories        （登录后可用，返回 {_id,title,thumb}）
 *   GET  /keywords
 *   POST /comics/advanced-search?page=N&s=<sort>   body {"keyword":"…","sort":"…"}
 *   POST /auth/sign-in
 *  排序语义：dd=新到旧（最近更新）、da=旧到新、ld=喜欢最多、vd=观看最多。
 *  前端对 sort 做了白名单校验，只接受上述 4 个值，本源同样收口。
 *
 * 【六、响应结构（取自前端解析器契约）】
 *  列表 / 搜索：data.comics = { docs:[Comic], total, limit, page, pages }（**对象，不是数组**）
 *  榜单 / 随机：data.comics = [Comic]（**数组**）
 *  详情：       data.comic
 *  Comic 字段： _id, title, author, description, categories[string], likesCount,
 *               viewsCount(或 totalViews), epsCount, pagesCount, finished(bool),
 *               thumb:{fileServer,path,originalName}
 *  章节：       data.eps = { docs:[{_id,title,order,updated_at}], total, limit, page, pages }
 *  看图：       data.pages = { docs:[{_id,media:{fileServer,path}}], total, limit, page, pages }
 *
 * 【七、图片地址拼接（前端 mediaPolicy 实证）】
 *   url = fileServer（去尾斜杠）；若不以 "/static" 结尾则补 "/static"
 *         + "/" + path（去掉前导 "/" 与可能重复的 "static/"）
 *   例：fileServer=https://storage1.picacomic.com + path=comics/x.jpg
 *       → https://storage1.picacomic.com/static/comics/x.jpg
 *   实测 `https://s3.picacomic.com/static/tobs/<uuid>.png` → 301 →
 *        `https://storage-b.picacomic.com/static/<uuid>.png`（证明 /static 为该 CDN 的固定前缀）。
 *   前端还会把 `file.bidobido.xyz` / `storage-b.bidobido.xyz` 这类旧图床文件服务器
 *   强制改写为 `https://s3.picacomic.com/static`，本源照做。
 *
 * 【待实测确认（本机无账号，无法端到端验证）】
 *  1. 登录成功响应体除 data.token 外是否还有 uid / 其它字段 —— 本源只用 token。
 *  2. 各接口 data 的具体字段是否存在偏差：本源按前端解析器契约实现，且对
 *     `comics` 为对象（.docs）或数组两种形态、`thumb` 为对象或字符串均做兼容。
 *  3. 图床是否校验 Referer / UA：`storage*.picacomic.com` / `s3.picacomic.com`
 *     在本机网络时通时断（一次 301 一次连接失败），始终没取到真实图片，故防盗链未验证；
 *     本源对看图与封面统一只补 UA + Referer（前端是 no-referrer 行为），若发现被拒，
 *     把 onImageLoad / onThumbnailLoad 的 Referer 去掉即可。
 *  4. 章节 order 是否从 0 开始：本源允许 0，按 1..N 处理。
 *  5. `/comics/leaderboard` 是否支持 page：本源传 page 但只取第一页（maxPage=1）。
 *  6. 题材分类名：`/categories` 需登录才能取，本源内置一组常见分类名，
 *     登录后 `_assertCategory()` 会用站点真实分类校验，名字不符会直接报出真实列表。
 *  7. 注册入口是站内弹窗（无独立路由），`registerWebsite` 置空。
 * ==================================================================
 */

const PICA_WEB = "https://bikawebapp.com";
/** 备用网页入口（实测 502 / 不可达，仅用于 link 识别，不作接口域） */
const PICA_BACKUP_WEB = "https://manhuabika.com";

/**
 * 线路池（顺序即优先级）。
 * 第一项是前端默认线路 proxy2（实测 6 条分流域名全部可用）；官方直连放最后，
 * 它对匿名访问一律返回 401（比分流线路更严格），网络不通时会被自动跳过。
 */
const PICA_LINES = [
  { id: "proxy2_direct", name: "分流2", host: "https://picaapi.part26.art" },
  { id: "proxy3_direct", name: "分流3", host: "https://picaapi.part26.click" },
  { id: "proxy4_direct", name: "分流4", host: "https://picaapi.part26.help" },
  { id: "proxy5_direct", name: "分流5", host: "https://picaapi.part26.sbs" },
  { id: "proxy6_direct", name: "分流6", host: "https://picaapi.part26.top" },
  { id: "proxy1_direct", name: "分流1", host: "https://picaapi.go2778.com" },
  { id: "official_direct", name: "官方直连", host: "https://picaapi.picacomic.com" }
];

/** 签名常量：由 PicaWeb 前端 live 协议内置材料解码得到（详见文件头第三节） */
const PICA_SIG_KEY =
  "~d}$Q7$eIni=V)9\\RK/P.RM4;9[7|@/CA}b~OW!3?EV`:<>M7pddUBL5n|0/*Cn";
const PICA_SIG_SUFFIX = "C69BAF41DA5ABD1FFEDC6D2FEA56B";

const PICA_APP_CHANNEL = "1";
const PICA_APP_UUID = "webUUIDv2";
const PICA_APP_VERSION = "20251017";
const PICA_APP_PLATFORM = "android";
const PICA_ACCEPT = "application/vnd.picacomic.com.v1+json";

const PICA_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** token 落在入口域 cookie 上（Venera 会按源持久化 cookie jar） */
const PICA_TOKEN_COOKIE = "pica_token";

/**
 * token 的进程内副本。
 * 放在类外，是为了在宿主重建源实例（或同一脚本被重新求值）时仍能读到 token，
 * 避免「登录成功了，但业务请求又变成未登录」这种状态丢失。
 */
let PICA_TOKEN_MEM = "";

/** 列表排序白名单（前端同样只接受这 4 个值） */
const PICA_SORTS = ["dd", "da", "ld", "vd"];
const PICA_SORT_TEXT = {
  dd: "最近更新",
  da: "最早上架",
  ld: "最多喜欢",
  vd: "最多观看"
};

/** 排行榜时间段（前端只接受 H24 / D7 / D30，频道固定 VC） */
const PICA_RANK_TABS = [
  ["H24", "24小时"],
  ["D7", "7天"],
  ["D30", "30天"]
];

/**
 * 常见题材分类名。
 * 来源：站点分类体系的中文标题（`c` 参数即分类标题，前端也是把 categories[].title 直接塞进 c）。
 * 未登录无法拉 /categories 校准，故单独抽出；登录后 `_assertCategory()` 会校验并纠错。
 */
const PICA_CATEGORY_GUESS = [
  "同人",
  "短篇",
  "單本",
  "長篇",
  "全彩",
  "美漫",
  "韓漫",
  "Cosplay",
  "圖片",
  "其他"
];

class PicaSource extends ComicSource {
  /* ================================================================
   * 元信息
   * ================================================================ */

  name = "哔咔漫画";

  key = "pica";

  version = "1.0.3";

  minAppVersion = "1.16.0";

  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/pica.js";

  baseUrl = PICA_WEB;

  /** 站点无 HTML 内容，这里的头只用于 `link` 打开网页与兜底请求 */
  headers = {
    "User-Agent": PICA_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Referer: PICA_WEB + "/"
  };

  /* 运行期状态（同一次会话内复用） */
  _tokenCache = "";

  /** 上次成功的线路下标；下次请求从它开始，减少失败重试 */
  _lineIdx = 0;

  /** nonce 计数器 */
  _seq = 1;

  /** /categories 缓存：null=未取过，[]=取失败（不拦截） */
  _cats = null;

  /** 最近一次成功请求所用的线路名与状态码（用于错误提示定位） */
  _lastLine = "";

  _lastStatus = 0;

  /* ================================================================
   * 安全工具
   * —— 宿主桥接（Dart）返回的可能是 null / 数字 / Map / List，
   *    对它们直接调 .indexOf / .includes 会抛 NoSuchMethodError，
   *    所以所有取值先经 _s() 收口成字符串，对象访问全部判空。
   * ================================================================ */

  /** 任意值 → 字符串（对象 / null / undefined → ""） */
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

  /** 任意值 → 数字，非法时返回 def */
  _num(v, def) {
    if (typeof v === "number") return isFinite(v) ? v : def;
    const s = this._s(v).trim();
    if (!s) return def;
    const n = Number(s);
    return isFinite(n) ? n : def;
  }

  /** 安全读取字段（对象 / Map 双通道） */
  _field(obj, name) {
    if (!obj || typeof obj !== "object") return undefined;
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
    return v;
  }

  /** 安全取子对象（数组不算对象） */
  _obj(v) {
    if (!v || typeof v !== "object") return null;
    try {
      if (Array.isArray(v)) return null;
    } catch (e) {
      return null;
    }
    return v;
  }

  /** 安全取数组（桥接 List / JS array 均可） */
  _arr(v) {
    if (!v) return [];
    try {
      if (typeof v.length === "number") {
        const out = [];
        for (let i = 0; i < v.length; i++) out.push(v[i]);
        return out;
      }
    } catch (e) {
      return [];
    }
    return [];
  }

  /** 清洗文本：去控制字符 / 零宽字符 / 压缩空白 */
  _clean(s) {
    let t = this._s(s);
    if (!t) return "";
    t = t.replace(/[\u0000-\u001F\u007F]/g, "");
    t = t.replace(/[\u200B-\u200F\u2028\u2029\uFEFF]/g, "");
    t = t.replace(/\s+/g, " ");
    return t.trim();
  }

  /** 取字符串字段并清洗 */
  _str(obj, name) {
    return this._clean(this._field(obj, name));
  }

  /* ================================================================
   * 签名 / 线路
   * ================================================================ */

  /**
   * nonce：16–128 位小写字母数字（服务端有正则约束）。
   * 用时间 + 线性同余生成 32 位 hex，无需强随机，只要每次不同。
   */
  _nonce() {
    const hex = "0123456789abcdef";
    let out = "";
    let seed = (new Date().getTime() % 2147483647) ^ (this._seq++ * 2654435761);
    seed = seed % 2147483647;
    if (seed < 0) seed = -seed;
    for (let i = 0; i < 32; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      out += hex.charAt(Math.floor((seed / 2147483648) * 16) % 16);
    }
    return out;
  }

  /**
   * 生成签名头。
   * 签名原文 = (pathWithoutLeadingSlash + time + nonce + METHOD + suffix).toLowerCase()
   * 注意：path 不含 query，method 大写。
   */
  _signHeaders(method, pathWithQuery, token) {
    const m = this._s(method).toUpperCase() || "GET";
    const ts = String(Math.floor(new Date().getTime() / 1000));
    const nonce = this._nonce();

    // 签名原文 = 完整 path + query（去掉前导 "/"），**不能截掉 query**。
    // 实测：同一请求只把 query 从签名里去掉，服务端立刻降级成
    //   200 {"code":200,"message":"success"}（无 data）——带参接口全部读不到数据。
    let p = this._s(pathWithQuery);
    while (p.charAt(0) === "/") p = p.slice(1);

    const raw = (p + ts + nonce + m + PICA_SIG_SUFFIX).toLowerCase();

    let sig = "";
    try {
      sig = this._s(
        Convert.hmacString(
          Convert.encodeUtf8(PICA_SIG_KEY),
          Convert.encodeUtf8(raw),
          "sha256"
        )
      ).toLowerCase();
    } catch (e) {
      throw new Error(
        "哔咔漫画：当前 Venera 缺少 Convert.hmacString，无法生成请求签名（需 1.16.0 及以上）"
      );
    }
    if (!sig) throw new Error("哔咔漫画：签名生成失败");

    const headers = {
      "app-channel": PICA_APP_CHANNEL,
      "app-uuid": PICA_APP_UUID,
      "app-version": PICA_APP_VERSION,
      "app-platform": PICA_APP_PLATFORM,
      time: ts,
      nonce: nonce,
      "image-quality": "1",
      signature: sig,
      accept: PICA_ACCEPT,
      "content-type": "application/json; charset=UTF-8",
      "user-agent": PICA_UA
    };
    if (token) headers.authorization = token;
    return headers;
  }

  /** 是否需要换线路（网络错误 / 5xx / 网关错误） */
  _lineDead(status) {
    if (!status) return true;
    return (
      status === 502 ||
      status === 503 ||
      status === 504 ||
      status === 520 ||
      status === 521 ||
      status === 522 ||
      status === 523 ||
      status === 524 ||
      status >= 500
    );
  }

  /**
   * 统一请求：自带签名、线路回退、错误码归一。
   * @returns {Promise<{status:number, json:object|null}>}
   */
  async _api(method, pathWithQuery, body, opts) {
    const m = this._s(method).toUpperCase() || "GET";
    const p = this._s(pathWithQuery);
    if (!p) throw new Error("哔咔漫画：接口路径为空");
    // soft401：该接口并非全站必需（如浏览榜），401 只当作「这条线路/接口不可用」，
    // 换线路继续；全部 401 时抛带标记的错误，由调用方降级，而不是判成 token 过期。
    const soft401 = !!(opts && opts.soft401);

    const token = this._token();
    const total = PICA_LINES.length;
    const start = ((this._lineIdx % total) + total) % total;

    let lastMsg = "";
    /** 已登录却只拿到 200 + 无 data 的线路（签名/鉴权被降级），不记为可用线路 */
    const emptyLines = [];

    for (let n = 0; n < total; n++) {
      const idx = (start + n) % total;
      const line = PICA_LINES[idx];
      const url = line.host + p;

      let res = null;
      try {
        const hdrs = this._signHeaders(m, p, token);
        if (body === undefined || body === null) {
          res = await Network.get(url, hdrs);
        } else {
          res = await Network.post(url, hdrs, JSON.stringify(body));
        }
      } catch (e) {
        const msg = this._s(e && e.message);
        // 签名/配置类错误不该继续换线路，直接抛出
        if (msg.indexOf("Convert") >= 0 || msg.indexOf("签名") >= 0) throw e;
        lastMsg = line.name + " " + (msg || "网络异常");
        continue;
      }

      const status = res && typeof res.status === "number" ? res.status : 0;
      if (this._lineDead(status)) {
        lastMsg = line.name + " HTTP " + status;
        continue;
      }

      const text = this._s(res && res.body).trim();
      let json = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch (e) {
          json = null;
        }
      }
      if (!json || typeof json !== "object") {
        lastMsg = line.name + " 响应不是 JSON（HTTP " + status + "）";
        continue;
      }

      const code = this._num(this._field(json, "code"), 0);
      if (code === 401) {
        // soft401 接口：不把 401 解释成「登录过期」，换下一条线路再试
        if (soft401) {
          lastMsg = line.name + " 401 未授权";
          continue;
        }
        // 登录态失效由宿主自动重登；未登录则给出可读提示
        if (token) throw new Error("Login expired");
        throw new Error(
          "哔咔漫画：浏览、搜索与详情都需要登录。请在源详情页的「账号」里登录后重试（线路：" +
            line.name +
            "）"
        );
      }

      // 已登录却只拿到 {"code":200,"message":"success"}（没有 data）：
      // 说明这条线路把签名/鉴权降级了，换下一条，且不要把这条记成可用线路。
      const d = this._field(json, "data");
      if (token && (d === undefined || d === null)) {
        emptyLines.push(line.name);
        lastMsg = line.name + " 返回空 data（HTTP " + status + "）";
        continue;
      }

      this._lineIdx = idx;
      this._lastLine = line.name;
      this._lastStatus = status;
      return { status: status, json: json };
    }

    if (soft401) {
      const e = new Error(
        "哔咔漫画：该接口在当前线路上未授权（" + p + "，最后错误：" + (lastMsg || "未知") + "）"
      );
      e.picaSoft401 = true;
      throw e;
    }

    if (emptyLines.length) {
      throw new Error(
        "哔咔漫画：已登录但接口仍返回空数据（" +
          p +
          "）。" +
          emptyLines.join("、") +
          " 均只返回 code=200 而无 data，通常是该线路把签名/鉴权降级、账号权限不足或内容不可见；" +
          "请先在源设置里换一条线路重试。"
      );
    }

    throw new Error(
      "哔咔漫画：所有线路均不可用（最后错误：" +
        (lastMsg || "未知") +
        "）。可在源设置里换线路，或确认当前网络能访问 picaapi 分流域名。"
    );
  }

  /** GET 快捷方法 */
  async _apiGet(pathWithQuery, opts) {
    const r = await this._api("GET", pathWithQuery, null, opts);
    return r.json;
  }

  /** POST 快捷方法（JSON body） */
  async _apiPost(pathWithQuery, body) {
    const r = await this._api("POST", pathWithQuery, body);
    return r.json;
  }

  /**
   * 取 data 段并校验 code。
   * 未登录时服务端会返回 200 + 无 data，这里统一成可读错误。
   */
  _data(json, label) {
    const j = this._obj(json);
    if (!j) throw new Error("哔咔漫画：接口返回无法解析（" + label + "）");

    const code = this._num(this._field(j, "code"), 0);
    if (code !== 200) {
      const msg = this._clean(this._field(j, "message")) || "code=" + (code || "空");
      throw new Error("哔咔漫画：接口返回异常（" + label + " → " + msg + "）");
    }

    const d = this._field(j, "data");
    if (d === undefined || d === null) {
      const token = this._token();
      const line = this._lastLine || "未知";
      const st = this._lastStatus || 0;
      if (!token) {
        throw new Error(
          "哔咔漫画：接口没有返回数据（" +
            label +
            "，线路：" +
            line +
            "）。当前未登录：该站未登录时会把 data 清空，请先在源详情页的「账号」里登录后重试。"
        );
      }
      throw new Error(
        "哔咔漫画：接口没有返回数据（" +
          label +
          "）。已携带 token（长度 " +
          token.length +
          "），线路 " +
          line +
          " 返回 HTTP " +
          st +
          " + code=200 但无 data，说明该线路降级了签名/鉴权、或账号权限不足/内容不可见；请换线路或重新登录。"
      );
    }
    return d;
  }

  /* ================================================================
   * 账号（token 存 cookie + 内存）
   * ================================================================ */

  /**
   * 取 token：内存（实例）→ 进程内存 → cookie（多种 URL 形态，兼容 cookie 落盘差异）。
   * 任一处读到即回填，保证跨请求、跨实例都能带上 authorization。
   */
  _token() {
    if (this._tokenCache) return this._tokenCache;
    if (PICA_TOKEN_MEM) {
      this._tokenCache = PICA_TOKEN_MEM;
      return PICA_TOKEN_MEM;
    }
    const urls = [PICA_WEB + "/", PICA_WEB, PICA_WEB + "/login/"];
    for (let u = 0; u < urls.length; u++) {
      try {
        const list = this._arr(Network.getCookies(urls[u]));
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          if (this._s(this._field(c, "name")) === PICA_TOKEN_COOKIE) {
            const v = this._s(this._field(c, "value"));
            if (v) {
              this._tokenCache = v;
              PICA_TOKEN_MEM = v;
              return v;
            }
          }
        }
      } catch (e) {
        // 读取 cookie 失败按未登录处理
      }
    }
    return "";
  }

  _saveToken(token) {
    const t = this._s(token);
    if (!t) return;
    this._tokenCache = t;
    PICA_TOKEN_MEM = t;
    try {
      Network.setCookies(PICA_WEB + "/", [
        { name: PICA_TOKEN_COOKIE, value: t, domain: "bikawebapp.com" }
      ]);
    } catch (e) {
      // cookie 落盘失败不影响本次会话（内存里仍有 token）
    }
  }

  _clearToken() {
    this._tokenCache = "";
    PICA_TOKEN_MEM = "";
    try {
      Network.deleteCookies(PICA_WEB + "/");
    } catch (e) {
      // ignore
    }
  }

  account = {
    /**
     * POST /auth/sign-in  {"email":"…","password":"…"}
     * 成功：data.token 作为后续请求的 authorization 头
     */
    login: async (account, password) => {
      const acc = this._s(account).trim();
      const pwd = this._s(password);
      if (!acc || !pwd) throw new Error("哔咔漫画：请输入账号与密码");

      const json = await this._apiPost("/auth/sign-in", {
        email: acc,
        password: pwd
      });

      const j = this._obj(json);
      const code = this._num(this._field(j, "code"), 0);
      const data = this._obj(this._field(j, "data"));
      let token = this._s(this._field(data, "token"));
      if (!token) token = this._s(this._field(j, "token"));

      if (code !== 200 || !token) {
        const msg = this._clean(this._field(j, "message")) || "code=" + (code || "空");
        throw new Error("哔咔漫画：登录失败（" + msg + "）");
      }

      this._saveToken(token);
      this._cats = null; // 登录后重新拉分类
      return token;
    },

    logout: () => {
      this._clearToken();
      this._cats = null;
    },

    // 注册是站内弹窗（无独立路由），不提供外链
    registerWebsite: null
  };

  /* ================================================================
   * 图片地址
   * ================================================================ */

  /**
   * 图片/封面：fileServer + "/static" + "/" + path
   * 旧图床（file.bidobido.xyz / storage-b.bidobido.xyz）统一改写为 s3.picacomic.com/static。
   */
  _imgUrl(fileServer, path) {
    let server = this._s(fileServer).trim();
    let rel = this._s(path).trim();
    if (!rel) return "";

    // path 本身可能就是完整地址
    if (rel.indexOf("http://") === 0 || rel.indexOf("https://") === 0) {
      return rel.indexOf("http://") === 0 ? "https://" + rel.slice(7) : rel;
    }

    if (!server) server = "https://s3.picacomic.com";
    server = server.replace(/\/+$/, "");

    if (
      server.indexOf("file.bidobido.xyz") >= 0 ||
      server.indexOf("storage-b.bidobido.xyz") >= 0
    ) {
      server = "https://s3.picacomic.com";
    }

    if (!/\/static$/.test(server)) server += "/static";

    rel = rel.replace(/^\/+/, "");
    if (rel.indexOf("static/") === 0) rel = rel.slice(7);

    let url = server + "/" + rel;
    if (url.indexOf("http://") === 0) url = "https://" + url.slice(7);
    return url;
  }

  /** 从 {fileServer,path} 或字符串取图 */
  _imgOf(v) {
    const o = this._obj(v);
    if (o) {
      return this._imgUrl(this._s(this._field(o, "fileServer")), this._s(this._field(o, "path")));
    }
    const s = this._s(v).trim();
    if (!s) return "";
    return this._imgUrl("", s);
  }

  /* ================================================================
   * ID / 序号
   * ================================================================ */

  /** 漫画 ID：接受裸 ID 或 https://bikawebapp.com/comic/<id> */
  _comicId(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const m = s.match(/\/comic\/([0-9a-zA-Z_-]{2,80})/);
    if (m && m[1]) return m[1];
    if (/^[0-9a-zA-Z_-]{2,80}$/.test(s)) return s;
    return "";
  }

  /** 章节序号：c_12 / 12 / …/order/12/pages → 12；识别失败返回 -1 */
  _epOrder(v) {
    const s = this._s(v).trim();
    if (!s) return -1;
    let m = s.match(/^c_(\d+)/);
    if (!m) m = s.match(/^(\d+)$/);
    if (!m) m = s.match(/\/order\/(\d+)/);
    if (!m) m = s.match(/(\d+)/);
    return m && m[1] !== undefined ? Number(m[1]) : -1;
  }

  /** 章节 key → 排序用序号 */
  _keyOrder(key) {
    const n = this._epOrder(key);
    return n < 0 ? 0 : n;
  }

  /* ================================================================
   * 解析：Comic / 分页
   * ================================================================ */

  _comicFrom(raw) {
    const o = this._obj(raw);
    if (!o) return null;

    let id = this._s(this._field(o, "_id")).trim();
    if (!id) id = this._s(this._field(o, "id")).trim();
    const title = this._str(o, "title");
    if (!id || !title) return null;

    const thumb = this._obj(this._field(o, "thumb"));
    const cover = thumb
      ? this._imgUrl(this._s(this._field(thumb, "fileServer")), this._s(this._field(thumb, "path")))
      : this._imgOf(this._field(o, "thumb"));

    const cats = [];
    const rawCats = this._arr(this._field(o, "categories"));
    for (let i = 0; i < rawCats.length; i++) {
      const c = this._clean(rawCats[i]);
      if (c && cats.indexOf(c) < 0) cats.push(c);
    }

    const author = this._str(o, "author");
    const epsCount = this._num(this._field(o, "epsCount"), 0);
    const finished = this._field(o, "finished");

    const sub = [];
    if (author) sub.push(author);
    if (epsCount > 0) sub.push(epsCount + " 话");
    if (finished === true) sub.push("完结");
    else if (finished === false) sub.push("连载");

    return new Comic({
      id: id,
      title: title,
      subTitle: sub.join(" · "),
      cover: cover,
      tags: cats,
      description: this._str(o, "description")
    });
  }

  _collectComics(docs) {
    const out = [];
    const seen = {};
    for (let i = 0; i < docs.length; i++) {
      const c = this._comicFrom(docs[i]);
      if (!c) continue;
      if (seen[c.id]) continue;
      seen[c.id] = true;
      out.push(c);
    }
    return out;
  }

  /** data.comics{,.docs} / data.eps / data.pages 的分页信息 */
  _pageInfo(box) {
    const o = this._obj(box) || {};
    return {
      page: this._num(this._field(o, "page"), 1),
      pages: this._num(this._field(o, "pages"), 1),
      total: this._num(this._field(o, "total"), 0),
      limit: this._num(this._field(o, "limit"), 0)
    };
  }

  /**
   * data.comics 有两种形态：
   *   - 列表 / 搜索：{ docs:[…], page, pages, total, limit }（对象）
   *   - 榜单 / 随机：[ … ]（数组）
   * 这里统一取出 docs 与分页信息，避免任一形态变更直接崩掉。
   */
  _comicDocs(data) {
    const raw = this._field(data, "comics");
    const box = this._obj(raw);
    if (box) {
      return { docs: this._arr(this._field(box, "docs")), info: this._pageInfo(box) };
    }
    const arr = this._arr(raw);
    if (arr.length) return { docs: arr, info: this._pageInfo(data) };
    return { docs: [], info: this._pageInfo(box || data) };
  }

  /**
   * 通用列表加载。
   * @param base 已带排序/分类参数但**不含 page** 的路径，如 "/comics?s=dd"
   */
  async _loadList(base, page) {
    const p = Math.max(1, this._num(page, 1));
    const sep = base.indexOf("?") >= 0 ? "&" : "?";
    const json = await this._apiGet(base + sep + "page=" + p);
    const data = this._data(json, base);

    const picked = this._comicDocs(data);
    const comics = this._collectComics(picked.docs);

    return {
      comics: comics,
      maxPage: picked.info.pages > 0 ? picked.info.pages : p
    };
  }

  /* ================================================================
   * 发现页（严格 3 栏，标题统一前缀「哔咔漫画·」）
   * ================================================================ */

  explore = [
    {
      /**
       * 最近更新：GET /comics?page=N&s=dd
       * 前端默认线路 + 默认排序，即「最近更新」列表（分页）。
       */
      title: "哔咔漫画·最近更新",
      type: "multiPageComicList",
      load: async (page) => {
        return await this._loadList("/comics?s=dd", page);
      }
    },
    {
      /**
       * 浏览榜：GET /comics/leaderboard?tt=<H24|D7|D30>&ct=VC
       * 前端对该接口只允许 tt / ct 两个参数（不传 page），此处保持一致。
       * 注意：该接口在部分分流域名上会对**有效 token** 也回 401，所以走 soft401：
       *   逐线路重试 → 全部被拒则降级成「最多观看」，不把栏目整块打挂、
       *   也不误报「Login expired」。
       */
      title: "哔咔漫画·浏览榜",
      type: "multiPartPage",
      load: async () => {
        const parts = [];
        let denied = 0;
        for (let i = 0; i < PICA_RANK_TABS.length; i++) {
          const tt = PICA_RANK_TABS[i][0];
          const label = PICA_RANK_TABS[i][1];
          try {
            const json = await this._apiGet(
              "/comics/leaderboard?tt=" + tt + "&ct=VC",
              { soft401: true }
            );
            const data = this._data(json, "/comics/leaderboard");
            const comics = this._collectComics(this._comicDocs(data).docs);
            if (comics.length) {
              parts.push({
                title: label + "榜",
                comics: comics,
                viewMore: null
              });
            }
          } catch (e) {
            if (e && e.picaSoft401) {
              denied++;
              continue;
            }
            throw e;
          }
        }
        if (parts.length) return parts;

        // 三个时间段全被拒：用「最多观看」降级，保证栏目仍可浏览
        let fb = null;
        try {
          fb = await this._loadList("/comics?s=vd", 1);
        } catch (e) {
          // 连降级接口都不可用（例如整站未登录），宁可空栏目也不要弹错
          return [];
        }
        if (fb && fb.comics.length) {
          return [
            {
              title: denied ? "最多观看（榜单接口受限）" : "最多观看",
              comics: fb.comics,
              viewMore: null
            }
          ];
        }
        return [];
      }
    },
    {
      /**
       * 最多喜欢：GET /comics?page=N&s=ld
       * 与「最近更新」互补的高人气入口。
       */
      title: "哔咔漫画·最多喜欢",
      type: "multiPageComicList",
      load: async (page) => {
        return await this._loadList("/comics?s=ld", page);
      }
    }
  ];

  /* ================================================================
   * 分类页
   * —— 「排序」这一维由前端校验过的 4 个 s 值组成（实证），
   *    题材则作为筛选选项（走 c=）。
   * ================================================================ */

  category = {
    title: "哔咔漫画",
    enableRankingPage: true,
    parts: [
      {
        name: "排序",
        type: "fixed",
        itemType: "category",
        categories: [
          PICA_SORT_TEXT.dd,
          PICA_SORT_TEXT.ld,
          PICA_SORT_TEXT.vd,
          PICA_SORT_TEXT.da
        ],
        categoryParams: ["dd", "ld", "vd", "da"]
      }
    ]
  };

  categoryComics = {
    /**
     * 只有「题材」一维；排序由上面分类页的 parts 提供（同为 s 参数，避免两个入口打架）。
     */
    optionList: [
      {
        label: "题材",
        options: ["-全部"].concat(
          PICA_CATEGORY_GUESS.map((x) => x + "-" + x)
        )
      }
    ],

    /**
     * @param category 分类名（本源的 categories 是排序名）
     * @param param    排序值 dd/ld/vd/da
     * @param options  [题材]
     */
    load: async (category, param, options, page) => {
      const p = Math.max(1, this._num(page, 1));
      const opts = this._arr(options);

      const cat = this._clean(this._optValue(opts[0]));

      let sort = this._pickSort(param);
      if (!sort) sort = "dd";

      if (cat) await this._assertCategory(cat);

      let base = "/comics?s=" + sort;
      if (cat) base += "&c=" + encodeURIComponent(cat);

      return await this._loadList(base, p);
    },

    ranking: {
      options: ["H24-24小时", "D7-7天", "D30-30天"],
      /**
       * 浏览榜：GET /comics/leaderboard?tt=…&ct=VC
       * 与发现页同源，maxPage 固定 1。
       */
      load: async (option, page) => {
        const opt = this._optValue(option);
        let tt = "H24";
        for (let i = 0; i < PICA_RANK_TABS.length; i++) {
          if (PICA_RANK_TABS[i][0] === opt) {
            tt = opt;
            break;
          }
        }
        const p = Math.max(1, this._num(page, 1));
        const json = await this._apiGet(
          "/comics/leaderboard?tt=" + tt + "&ct=VC&page=" + p
        );
        const data = this._data(json, "/comics/leaderboard");
        return { comics: this._collectComics(this._comicDocs(data).docs), maxPage: 1 };
      }
    }
  };

  /** "ld-最多喜欢" → "ld"；"-全部" → ""；无 "-" 时原样返回 */
  _optValue(v) {
    const s = this._s(v).trim();
    if (!s) return "";
    const i = s.indexOf("-");
    if (i === 0) return "";
    if (i > 0) return s.slice(0, i).trim();
    return s;
  }

  /** 只接受白名单里的排序值 */
  _pickSort(v) {
    const s = this._s(v).trim();
    for (let i = 0; i < PICA_SORTS.length; i++) {
      if (PICA_SORTS[i] === s) return s;
    }
    return "";
  }

  /** 拉一次站点分类（登录后可用），失败则返回空表 */
  async _knownCategories() {
    if (this._cats !== null) return this._cats;
    try {
      const json = await this._apiGet("/categories");
      const data = this._data(json, "/categories");
      const arr = this._arr(this._field(data, "categories"));
      const out = [];
      for (let i = 0; i < arr.length; i++) {
        const o = this._obj(arr[i]);
        if (!o) continue;
        const title = this._str(o, "title");
        const id = this._s(this._field(o, "_id")).trim();
        if (title) out.push({ id: id, title: title });
      }
      this._cats = out;
    } catch (e) {
      this._cats = [];
    }
    return this._cats;
  }

  /**
   * 分类名纠错：站点没有该分类时，直接把真实分类名报出来，
   * 避免用户对着空列表猜（内置名未经登录校准）。
   */
  async _assertCategory(name) {
    const cats = await this._knownCategories();
    if (!cats.length) return; // 拿不到分类表就不拦截
    for (let i = 0; i < cats.length; i++) {
      if (cats[i].title === name || (cats[i].id && cats[i].id === name)) return;
    }
    const names = [];
    for (let i = 0; i < cats.length; i++) names.push(cats[i].title);
    throw new Error(
      "哔咔漫画：站点没有「" + name + "」这个分类。当前可用分类：" + names.join("、")
    );
  }

  /* ================================================================
   * 搜索
   * —— POST /comics/advanced-search?page=N&s=<sort>
   *    body {"keyword":"…","sort":"…"}
   * ================================================================ */

  search = {
    optionList: [
      {
        label: "排序",
        options: ["dd-最近更新", "ld-最多喜欢", "vd-最多观看"]
      }
    ],

    load: async (keyword, options, page) => {
      const kw = this._clean(keyword);
      if (!kw) return { comics: [], maxPage: 1 };

      const opts = this._arr(options);
      let sort = this._pickSort(this._optValue(opts[0]));
      if (!sort) sort = "dd";

      const p = Math.max(1, this._num(page, 1));
      const json = await this._apiPost(
        "/comics/advanced-search?page=" + p + "&s=" + sort,
        { keyword: kw, sort: sort }
      );
      const data = this._data(json, "/comics/advanced-search");

      const picked = this._comicDocs(data);
      const comics = this._collectComics(picked.docs);

      return {
        comics: comics,
        maxPage: picked.info.pages > 0 ? picked.info.pages : p
      };
    }
  };

  /* ================================================================
   * 漫画详情 / 章节
   * ================================================================ */

  comic = {
    idMatch: "bikawebapp\\.com/comic/([0-9A-Za-z_-]+)",

    link: {
      domains: ["bikawebapp.com", PICA_BACKUP_WEB.replace(/^https:\/\//, "")],
      linkToId: (url) => {
        const id = this._comicId(url);
        return id ? id : null;
      }
    },

    /**
     * 详情：GET /comics/{id} → data.comic
     * 章节：GET /comics/{id}/eps?page=N → data.eps.docs
     */
    loadInfo: async (id) => {
      const cid = this._comicId(id);
      if (!cid) throw new Error("哔咔漫画：缺少作品 ID（" + this._s(id) + "）");

      const json = await this._apiGet("/comics/" + encodeURIComponent(cid));
      const data = this._data(json, "/comics/{id}");
      const raw = this._obj(this._field(data, "comic")) || this._obj(data);
      if (!raw) throw new Error("哔咔漫画：详情接口未返回 comic");

      const title = this._str(raw, "title");
      if (!title) throw new Error("哔咔漫画：详情缺少标题");

      const thumb = this._obj(this._field(raw, "thumb"));
      const cover = thumb
        ? this._imgUrl(
            this._s(this._field(thumb, "fileServer")),
            this._s(this._field(thumb, "path"))
          )
        : this._imgOf(this._field(raw, "thumb"));

      const author = this._str(raw, "author");
      const description = this._str(raw, "description");

      const cats = [];
      const rawCats = this._arr(this._field(raw, "categories"));
      for (let i = 0; i < rawCats.length; i++) {
        const c = this._clean(rawCats[i]);
        if (c && cats.indexOf(c) < 0) cats.push(c);
      }

      const finished = this._field(raw, "finished");
      const tags = {};
      if (cats.length) tags["分类"] = cats;
      if (finished === true) tags["状态"] = ["完结"];
      else if (finished === false) tags["状态"] = ["连载"];

      const epsCount = this._num(this._field(raw, "epsCount"), 0);
      const pagesCount = this._num(this._field(raw, "pagesCount"), 0);
      const likesCount = this._num(
        this._field(raw, "likesCount"),
        this._num(this._field(raw, "totalLikes"), 0)
      );
      const viewsCount = this._num(
        this._field(raw, "viewsCount"),
        this._num(this._field(raw, "totalViews"), 0)
      );

      // updated_at 形如 2024-05-01T12:34:56.000Z
      let updateTime = "";
      const ut = this._s(this._field(raw, "updated_at")).trim();
      const um = ut.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (um) updateTime = um[1] + "-" + um[2] + "-" + um[3];

      const chapters = await this._loadChapters(cid);

      const sub = [];
      if (author) sub.push(author);
      if (epsCount > 0) sub.push(epsCount + " 话");
      if (finished === true) sub.push("完结");
      else if (finished === false) sub.push("连载");

      const detail = {
        title: title,
        subTitle: sub.join(" · "),
        cover: cover,
        description: description,
        tags: tags,
        chapters: chapters,
        isFavorite: null,
        subId: null,
        updateTime: updateTime,
        url: PICA_WEB + "/comic/" + cid,
        likesCount: likesCount,
        maxPage: pagesCount > 0 ? pagesCount : undefined
      };
      return new ComicDetails(detail);
    },

    /**
     * 章节列表。
     * 顺序：接口给的是按 order 的自然序，这里再按 order 升序排一次，
     * 保证「旧 → 新」；key 用 c_<order> 锁序（纯数字 key 会被宿主按数值重排，
     * 加了前缀反而稳定，同时 loadEp 可从中取回 order）。
     */
    loadEp: async (comicId, epId) => {
      const rawComic = this._s(comicId).trim();
      const rawEp = this._s(epId).trim();
      const cid = this._comicId(rawComic);
      const order = this._epOrder(rawEp);

      // 无分章作品：宿主会传空 epId，按规范返回空图集
      if (order < 0 && !rawEp) return { images: [] };

      if (order < 0) {
        throw new Error(
          "哔咔漫画：未识别到章节序号（epId=" +
            (rawEp || "空") +
            "，应为 c_<order> 或纯数字）"
        );
      }
      if (!cid) {
        throw new Error(
          "哔咔漫画：缺少作品 ID（comicId=" + (rawComic || "空") + "），无法请求章节图片"
        );
      }

      const path =
        "/comics/" + encodeURIComponent(cid) + "/order/" + order + "/pages";
      const images = [];
      const seen = {};
      let page = 1;
      let guard = 0;

      while (guard < 40) {
        guard++;
        const json = await this._apiGet(path + "?page=" + page);
        const data = this._data(json, path);
        const box = this._obj(this._field(data, "pages")) || this._obj(data) || {};
        const docs = this._arr(this._field(box, "docs"));
        if (!docs.length) break;

        for (let i = 0; i < docs.length; i++) {
          const d = this._obj(docs[i]);
          if (!d) continue;
          const media = this._obj(this._field(d, "media"));
          const url = media
            ? this._imgUrl(
                this._s(this._field(media, "fileServer")),
                this._s(this._field(media, "path"))
              )
            : this._imgOf(this._field(d, "media"));
          if (!url || seen[url]) continue;
          seen[url] = true;
          images.push(url);
        }

        const info = this._pageInfo(box);
        if (info.pages > 0 && page >= info.pages) break;
        page++;
      }

      if (!images.length) {
        throw new Error(
          "哔咔漫画：该话暂无可读图片（可能是付费 / 权限章节，或该章尚未开放）"
        );
      }
      return { images: images };
    },

    /**
     * 看图请求头。
     * 图床为 storage*.picacomic.com / s3.picacomic.com；
     * 前端取图走 no-referrer，本源仍统一补 UA + Referer（两者配置完全一致），
     * 若将来发现被拒，去掉这两个头即可（详见文件头「待实测确认」第 3 条）。
     */
    onImageLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": PICA_UA,
        Referer: PICA_WEB + "/"
      }
    }),

    onThumbnailLoad: (url) => ({
      url: url,
      headers: {
        "User-Agent": PICA_UA,
        Referer: PICA_WEB + "/"
      }
    })
  };

  /**
   * 章节表：{ "章节": { "c_<order>": "标题" } }
   * 无章节时返回 null（宿主据此传空 epId）。
   */
  async _loadChapters(cid) {
    const map = {};
    const used = {};
    let page = 1;
    let guard = 0;

    while (guard < 60) {
      guard++;
      const json = await this._apiGet(
        "/comics/" + encodeURIComponent(cid) + "/eps?page=" + page
      );
      const data = this._data(json, "/comics/{id}/eps");
      const box = this._obj(this._field(data, "eps")) || this._obj(data) || {};
      const docs = this._arr(this._field(box, "docs"));
      if (!docs.length) break;

      for (let i = 0; i < docs.length; i++) {
        const d = this._obj(docs[i]);
        if (!d) continue;
        const order = this._num(this._field(d, "order"), 0);
        const name =
          this._str(d, "title") || "第" + (order > 0 ? order : i + 1) + "话";

        const base = "c_" + (order > 0 ? order : i + 1);
        let key = base;
        let n = 2;
        while (used[key]) {
          key = base + "_" + n;
          n++;
        }
        used[key] = true;
        map[key] = name;
      }

      const info = this._pageInfo(box);
      if (info.pages > 0 && page >= info.pages) break;
      page++;
    }

    const keys = Object.keys(map);
    if (!keys.length) return null;

    keys.sort((a, b) => this._keyOrder(a) - this._keyOrder(b));
    const sorted = {};
    for (let i = 0; i < keys.length; i++) sorted[keys[i]] = map[keys[i]];

    return { "章节": sorted };
  }
}
