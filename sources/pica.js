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
 *   v1.0.4：加入「多候选线路并发测速 + 最快线路缓存」：首次请求 / 缓存过期 / 连续失败时
 *           并发探测各线路 /status.json（2.5s 超时），按「可达 + 响应耗时」加权排序，
 *           首选耗时最短者；最优线路 id 落 cookie(pica_line) + 进程内存，跨会话复用；
 *           测速全部失败时退回原顺序回退，不阻塞任何请求。
 *   v1.0.5：① 新增源设置 `apiBase`（自定义接口地址，留空=自动测速选线）、`apiLine`
 *           （内置线路偏好）、`imgReferer`（图床防盗链兼容）；自定义地址做规范化清洗
 *           （补协议、去尾斜杠、主站/picaapi 前缀纠正、误粘接口路径剔除、去重去重探测）。
 *           ② 图片：`onImageLoad` / `onThumbnailLoad` 共用 `_imgHeaders()`，官方图床
 *           按 no-referrer 只发 UA（避免跨站 Referer 被 403），自定义图床才补 Referer；
 *           `_imgUrl` 统一做协议升级、域名改写与斜杠折叠，杜绝 `//` 与 `/static` 重复。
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
 *  本源实现「测速选优 + 线路池回退」：
 *    · 首次请求 / 缓存过期（10 分钟）/ 连续失败时，**并发**打各线路的 /status.json
 *      （2.5s 短超时），按「可达性 + 耗时」算权重，耗时最短且状态正常者设为首选线路；
 *    · 首选线路 id 写入 cookie（pica_line）+ 进程内存，下次启动直接从此线路起跑；
 *    · 首选线路连续 2 次硬失败 → 立即作废测速缓存，下一次请求重新测速；
 *    · 测速全超时/全失败 → 完全退回原顺序回退机制，请求照常发出，不被测速阻塞。
 *  单次请求内仍逐线路试，首个成功者被记住（成功线路自动晋升为首选），
 *  任一线路网络异常 / 5xx 立即换下一条。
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
 *     在本机网络时通时断（一次 301 一次连接失败），始终没取到真实图片，故防盗链未验证。
 *     v1.0.5 起改为：官方图床只发 UA（对齐前端 no-referrer，避免跨站 Referer 反被 403），
 *     自定义图床才附 Referer；仍可被拒时，在源设置里打开「图床附带 Referer」再试。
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
 * 线路池（初始顺序即「测速全失败」时的兜底顺序）。
 * 优先按测速结果排序，顺序本身只决定并列/未知时的先后。
 * 官方直连放最后：它对匿名访问一律返回 401（比分流线路更严格），
 * 测速时即使可达也会被加权排在后面。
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

/** 测速探针路径（前端口径，返回 {"code":200,"message":"ok"}） */
const PICA_PROBE_PATH = "/status.json";

/** 单条线路测速超时（毫秒）：短超时，避免慢线路拖住首次请求 */
const PICA_PROBE_TIMEOUT = 2500;

/** 首条可用线路回来后的「等更快的」窗口（毫秒）：不等最慢的那条，避免被拖满超时 */
const PICA_PROBE_GRACE = 180;

/** 测速结果有效期（毫秒）：有效期内不再重复测速 */
const PICA_PROBE_KEEP = 10 * 60 * 1000;

/** 测速全失败后的重测冷却（毫秒）：防止无网络时每个请求都重测 */
const PICA_PROBE_RETRY = 60 * 1000;

/** 最快线路落盘用的 cookie 键（值 = 线路 id，如 proxy4_direct） */
const PICA_LINE_COOKIE = "pica_line";

/** 最优线路的进程内副本（存线路 id，跨实例复用，避免每次都读 cookie） */
let PICA_LINE_MEM = "";

/** 主站 / 网页版域名：用户直接粘入口页地址时，自动改写成官方接口域名 */
const PICA_WEB_HOSTS = [
  "bikawebapp.com",
  "www.bikawebapp.com",
  "manhuabika.com",
  "www.manhuabika.com",
  "picacomic.com",
  "www.picacomic.com",
  "m.picacomic.com",
  "api.picacomic.com"
];

/** 分流域名：用户漏填 `picaapi.` 前缀时自动补齐（part26.art / go2778.com …） */
const PICA_PROXY_DOMAINS = [
  "part26.art",
  "part26.click",
  "part26.help",
  "part26.sbs",
  "part26.top",
  "go2778.com"
];

/** 图床兜底域名（旧 bidobido 图床与空 fileServer 都走它） */
const PICA_IMG_FALLBACK = "https://s3.picacomic.com";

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

  version = "1.0.5";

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

  /* ================================================================
   * 源设置（Venera 源详情页「设置」里渲染）
   * ================================================================ */

  settings = {
    /** 自定义接口地址：留空 = 内置候选线路 + 自动测速选优 */
    apiBase: {
      title: "自定义接口地址（留空自动选择）",
      type: "input",
      validator: null,
      default: ""
    },
    /** 内置线路偏好：默认 auto，交给测速决定；选了具体线路则固定优先它 */
    apiLine: {
      title: "线路偏好",
      type: "select",
      options: [
        { value: "auto", text: "自动测速（推荐）" },
        { value: "proxy2_direct", text: "分流2 · part26.art" },
        { value: "proxy3_direct", text: "分流3 · part26.click" },
        { value: "proxy4_direct", text: "分流4 · part26.help" },
        { value: "proxy5_direct", text: "分流5 · part26.sbs" },
        { value: "proxy6_direct", text: "分流6 · part26.top" },
        { value: "proxy1_direct", text: "分流1 · go2778.com" },
        { value: "official_direct", text: "官方直连 · picaapi.picacomic.com" }
      ],
      default: "auto"
    },
    /** 图床防盗链兼容：官方图床默认不带 Referer（对齐前端 no-referrer） */
    imgReferer: {
      title: "图床附带 Referer（自建图床防盗链用）",
      type: "switch",
      default: false
    }
  };

  /* 运行期状态（同一次会话内复用） */
  _tokenCache = "";

  /** 上次成功的线路下标；下次请求从它开始，减少失败重试 */
  _lineIdx = 0;

  /** 测速得出的最优线路下标（-1 = 尚未测出，此时按 _lineMs / 原顺序走） */
  _lineBest = -1;

  /** 各线路测速权重（小者优先；-1 / undefined = 不可用未测出） */
  _lineMs = [];

  /** 各线路连续硬失败计数（用于判定首选线路是否该作废） */
  _lineFails = [];

  /** 最近一次测速时间戳（0 = 从未测速） */
  _probeAt = 0;

  /** 最近一次测速是否至少有一条线路可用 */
  _probeOK = false;

  /** 进行中的测速 Promise（并发请求共享，避免重复测速） */
  _probing = null;

  /** 线路 cookie 是否已恢复过（只恢复一次） */
  _lineRestored = false;

  /** 整次请求全部线路失败（未拿到任何响应）的连续次数 */
  _failStreak = 0;

  /** 有效线路表缓存（自定义地址 / 线路偏好变化时自动重建） */
  _linesCache = null;

  /** 有效线路表的构建指纹（自定义规范化地址 + 线路偏好） */
  _linesKey = "";

  /** 自定义地址规范化结果缓存（原始串 → 规范化串） */
  _normCacheRaw = null;

  _normCacheVal = "";

  /** 用户指定线路的「暂时跳过」截止时间（连挂 2 次后 60s 内不优先它） */
  _prefSkipUntil = 0;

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

  /* ================================================================
   * 源设置 & 接口地址规范化（v1.0.5）
   * ================================================================ */

  /** 读设置项：没有 loadSetting、键不存在或抛错时一律返回默认值 */
  _setting(key, dft) {
    try {
      if (typeof this.loadSetting !== "function") return dft;
      const v = this.loadSetting(key);
      if (v === undefined || v === null) return dft;
      return v;
    } catch (e) {
      return dft;
    }
  }

  /** 用户填写的自定义接口地址（已规范化；留空返回 ""） */
  _customBase() {
    const raw = this._s(this._setting("apiBase", "")).trim();
    if (!raw) {
      this._normCacheRaw = "";
      this._normCacheVal = "";
      return "";
    }
    if (this._normCacheRaw === raw) return this._normCacheVal;
    const v = this._normBase(raw);
    this._normCacheRaw = raw;
    this._normCacheVal = v;
    return v;
  }

  /**
   * 接口地址规范化。容忍用户的常见填法：
   *   `picaapi.part26.art`            → https://picaapi.part26.art
   *   `part26.click`                  → https://picaapi.part26.click（自动补 picaapi. 前缀）
   *   `https://picaapi.part26.art/`   → 去掉末尾斜杠
   *   `https://bikawebapp.com/`       → https://picaapi.picacomic.com（主站域名纠正）
   *   `//picaapi.part26.art`          → https://picaapi.part26.art
   *   `…/comics`、`…/status.json`     → 剔除误粘的接口路径
   * 完全无法识别时返回 ""（视为未填写，走内置线路）。
   */
  _normBase(raw) {
    let s = this._s(raw).trim();
    if (!s) return "";
    // 去掉粘贴时带上的引号 / 尖括号
    s = s.replace(/^[<"'`\s]+/, "").replace(/[>"'`\s]+$/, "");
    if (!s) return "";
    // 协议相对写法
    if (s.indexOf("//") === 0) s = "https:" + s;

    let scheme = "https";
    let rest = s;
    const mm = s.match(/^([a-zA-Z][a-zA-Z0-9+.\-]*):\/\//);
    if (mm) {
      const sch = this._s(mm[1]).toLowerCase();
      scheme = sch === "http" ? "http" : "https";
      rest = s.slice(mm[0].length);
    }
    while (rest.charAt(0) === "/") rest = rest.slice(1);

    let host = rest;
    let tail = "";
    const cut = rest.indexOf("/");
    if (cut >= 0) {
      host = rest.slice(0, cut);
      tail = rest.slice(cut);
    }
    const at = host.lastIndexOf("@");
    if (at >= 0) host = host.slice(at + 1);
    host = this._s(host).trim().toLowerCase();
    if (!host) return "";

    if (PICA_WEB_HOSTS.indexOf(host) >= 0) {
      // 粘的是网页版入口 → 换成官方接口域名，路径一律丢弃
      host = "picaapi.picacomic.com";
      tail = "";
    } else {
      if (host.indexOf("www.") === 0) host = host.slice(4);
      // 漏填 picaapi. 前缀（part26.art / xxx.part26.art / go2778.com）→ 自动补齐
      if (host.indexOf("picaapi.") !== 0) {
        for (let i = 0; i < PICA_PROXY_DOMAINS.length; i++) {
          const d = PICA_PROXY_DOMAINS[i];
          if (host === d || host.slice(-(d.length + 1)) === "." + d) {
            host = "picaapi." + host;
            break;
          }
        }
      }
    }

    // 域名合法性兜底：至少要有「.」或端口，或就是 localhost
    if (host.indexOf(".") < 0 && host.indexOf(":") < 0 && host !== "localhost") return "";
    if (!/^[a-z0-9._\-:\[\]]+$/.test(host)) return "";

    // 路径清洗：折叠多斜杠、去尾斜杠、剔除误粘的接口路径
    tail = this._s(tail).replace(/\/{2,}/g, "/");
    while (tail.length > 1 && tail.charAt(tail.length - 1) === "/") {
      tail = tail.slice(0, -1);
    }
    const drop = ["/status.json", "/comics/leaderboard", "/comics", "/auth/sign-in"];
    let guard = 0;
    let changed = true;
    while (changed && guard < 4) {
      changed = false;
      guard++;
      const lowTail = tail.toLowerCase();
      for (let i = 0; i < drop.length; i++) {
        const d = drop[i];
        if (lowTail.length >= d.length && lowTail.slice(-d.length) === d) {
          tail = tail.slice(0, tail.length - d.length);
          while (tail.length > 0 && tail.charAt(tail.length - 1) === "/") {
            tail = tail.slice(0, -1);
          }
          changed = true;
          break;
        }
      }
    }
    if (tail === "/") tail = "";

    return scheme + "://" + host + tail;
  }

  /** 用户选定的内置线路 id（auto = ""） */
  _prefLineId() {
    const v = this._s(this._setting("apiLine", "auto")).trim();
    if (!v || v === "auto") return "";
    for (let i = 0; i < PICA_LINES.length; i++) {
      if (PICA_LINES[i].id === v) return v;
    }
    return "";
  }

  /** 有效线路表：自定义地址（若有）排最前，再接内置候选，按 host 去重 */
  _allLines() {
    const base = this._customBase();
    const pref = this._prefLineId();
    const key = base + "|" + pref;
    if (this._linesKey === key && this._linesCache) return this._linesCache;

    const list = [];
    if (base) list.push({ id: "custom", name: "自定义接口", host: base });
    for (let i = 0; i < PICA_LINES.length; i++) list.push(PICA_LINES[i]);

    const seen = {};
    const uniq = [];
    for (let i = 0; i < list.length; i++) {
      const h = this._s(list[i].host).toLowerCase().replace(/\/+$/, "");
      if (!h || seen[h]) continue;
      seen[h] = true;
      uniq.push(list[i]);
    }

    this._linesKey = key;
    this._linesCache = uniq;
    // 线路表变了：测速结果与记忆线路全部作废，重新选线（用户改了设置即视为新意图）
    this._lineBest = -1;
    this._lineMs = [];
    this._lineFails = [];
    this._probeAt = 0;
    this._probeOK = false;
    this._prefSkipUntil = 0;
    return uniq;
  }

  /** 首选线路下标：自定义地址固定第一；否则取线路偏好；都没有 → -1（纯测速） */
  _preferIdx() {
    const list = this._allLines();
    let idx = -1;
    if (this._customBase()) {
      idx = 0;
    } else {
      const pref = this._prefLineId();
      if (pref) {
        for (let i = 0; i < list.length; i++) {
          if (list[i].id === pref) {
            idx = i;
            break;
          }
        }
      }
    }
    // 用户指定的线路连续两次硬失败 → 60s 内先不挡在前面，交给候选线路兜底
    if (idx >= 0 && new Date().getTime() < this._num(this._prefSkipUntil, 0)) return -1;
    return idx;
  }

  /* ================================================================
   * 线路测速选优（v1.0.4）
   * —— 目标：首次请求 / 缓存过期 / 连续失败时，用最短的等待选出最快线路，
   *    之后所有接口（列表、搜索、详情、章节、看图分页）都从该线路起跑。
   * ================================================================ */

  /**
   * 给 Promise 套一个超时。
   * 运行环境没有 setTimeout 时（部分 JS 引擎不提供），直接返回原 Promise，
   * 即「不设超时」——宁可慢一点，也不让测速本身报错。
   */
  _raceTimeout(promise, ms, label) {
    let canTimer = false;
    try {
      canTimer = typeof setTimeout === "function";
    } catch (e) {
      canTimer = false;
    }
    if (!canTimer) return promise;

    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      try {
        timer = setTimeout(() => {
          if (done) return;
          done = true;
          reject(new Error((label || "测速") + " 超时"));
        }, ms);
      } catch (e) {
        // 定时器不可用：退化为不设超时
        resolve(promise);
        return;
      }
      promise.then(
        (v) => {
          if (done) return;
          done = true;
          try {
            clearTimeout(timer);
          } catch (e) {
            /* ignore */
          }
          resolve(v);
        },
        (e) => {
          if (done) return;
          done = true;
          try {
            clearTimeout(timer);
          } catch (e2) {
            /* ignore */
          }
          reject(e);
        }
      );
    });
  }

  /**
   * 把「HTTP 状态 + code + 耗时」折算成排序权重（越小越好，-1 = 不可用）。
   *  · 200 + code=200        → 原始耗时（最理想，实测分流域名即此形态）
   *  · 200 但 code 非 200    → 耗时 + 400（通但载荷异常）
   *  · 401/403               → 耗时 + 1200（通但匿名被拒，官方直连常见）
   *  · 其它 4xx              → 耗时 + 1500（通但口径不符，仍可兜底）
   *  · 0（网络异常/超时）/5xx → -1（不可用）
   */
  _probeWeight(status, code, ms) {
    const cost = ms >= 0 ? ms : 0;
    if (!status) return -1;
    if (status >= 500) return -1;
    if (status === 200) return code === 200 ? cost : cost + 400;
    if (status === 401 || status === 403) return cost + 1200;
    if (status >= 400 && status < 500) return cost + 1500;
    return cost + 800;
  }

  /** 探测单条线路：GET {host}/status.json（无需签名、无需登录） */
  async _probeOne(line, idx) {
    const start = new Date().getTime();
    const url = line.host + PICA_PROBE_PATH;
    try {
      const res = await this._raceTimeout(
        Network.get(url, {
          "user-agent": PICA_UA,
          accept: "application/json, text/plain, */*",
          "accept-language": "zh-CN,zh;q=0.9",
          referer: PICA_WEB + "/"
        }),
        PICA_PROBE_TIMEOUT,
        line.name
      );
      const ms = Math.max(0, new Date().getTime() - start);
      const status = res && typeof res.status === "number" ? res.status : 0;

      let code = 0;
      const text = this._s(res && res.body).trim();
      if (text) {
        try {
          code = this._num(this._field(this._obj(JSON.parse(text)), "code"), 0);
        } catch (e) {
          code = 0;
        }
      }
      return { idx: idx, weight: this._probeWeight(status, code, ms), ms: ms, status: status };
    } catch (e) {
      return { idx: idx, weight: -1, ms: -1, status: 0 };
    }
  }

  /**
   * 并发测速所有候选线路（互不阻塞，谁先回谁算谁的）。
   * 结果写入 _lineMs / _probeAt / _probeOK，最优者同步到 _lineBest 并落盘。
   *
   * 关键：不等「最慢的那条」。首条可用线路回来后只再等 PICA_PROBE_GRACE 毫秒就收口，
   * 用已到的结果定案（避免一条慢线路把首次请求拖满超时）；后到的结果仍会补写
   * _lineMs，供下一次排序使用。
   */
  async _doProbe() {
    const lines = this._allLines();
    const total = lines.length;
    const weights = [];

    let best = -1;
    let bestW = 0;
    let settled = 0;
    let done = false;
    let graceTimer = null;
    let open = null;
    const gate = new Promise((res) => {
      open = res;
    });

    const publish = () => {
      if (done) return;
      done = true;
      if (graceTimer) {
        try {
          clearTimeout(graceTimer);
        } catch (e) {
          /* ignore */
        }
        graceTimer = null;
      }

      // 线路表在测速期间被改动（用户改了设置）→ 索引已错位，丢弃这批结果
      if (this._linesCache !== lines) {
        if (open) open();
        return;
      }

      this._lineMs = weights;
      this._probeAt = new Date().getTime();

      if (best >= 0) {
        this._probeOK = true;
        this._lineBest = best;
        this._lineIdx = best;
        this._lineFails[best] = 0;
        this._saveLine(lines[best].id);
      } else {
        // 全部超时 / 全部 5xx：保留记忆线路，请求按原顺序回退，不阻塞
        this._probeOK = false;
      }

      if (open) open();
    };

    const take = (r) => {
      settled++;
      if (r) {
        weights[r.idx] = r.weight >= 0 ? r.weight : -1;
        if (r.weight >= 0) {
          if (best < 0 || r.weight < bestW) {
            best = r.idx;
            bestW = r.weight;
          }
          if (!graceTimer && !done) {
            try {
              graceTimer = setTimeout(publish, PICA_PROBE_GRACE);
            } catch (e) {
              graceTimer = null;
            }
          }
        }
      }
      if (settled >= total) publish();
    };

    for (let i = 0; i < total; i++) {
      // _probeOne 内部已 catch 全部异常，这里再挂一个失败兜底，保证 settled 一定推进
      this._probeOne(lines[i], i).then(take, () => take(null));
    }

    await gate;
    return this._lineBest;
  }

  /** 启动（或复用）一次测速；不阻塞调用方 */
  _startProbe() {
    if (this._probing) return this._probing;
    const p = this._doProbe();
    this._probing = p;
    p.then(
      () => {
        if (this._probing === p) this._probing = null;
      },
      () => {
        if (this._probing === p) this._probing = null;
      }
    );
    return p;
  }

  /**
   * 确保有一条「可用首选线路」。
   *  · 用户填了自定义接口地址 / 选了固定线路 → 尊重用户选择，测速只给兜底线路排序；
   *  · 缓存有效（10 分钟）→ 零开销直接返回；
   *  · 已有记忆线路（cookie / 进程内存）→ 后台测速预热，本次请求立刻用旧线路发出；
   *  · 冷启动（没有任何记忆）→ 等这次测速（内部有 grace 早收口，约「最快线路 + 180ms」）；
   *  · force = 手动刷新线路 → 等测速结果。
   * @param {boolean} force 强制重测
   */
  async _ensureLine(force) {
    if (!this._lineRestored) {
      this._lineRestored = true;
      this._restoreLine();
    }

    // 用户显式指定：自定义地址（或固定线路）直接作首选，绝不因测速而改写
    const prefIdx = this._preferIdx();
    if (prefIdx >= 0 && !force) {
      if (this._probeAt === 0) this._startProbe(); // 静默预热，不阻塞本次请求
      return prefIdx;
    }
    if (prefIdx >= 0 && force) {
      try {
        await this._startProbe();
      } catch (e) {
        /* ignore */
      }
      return prefIdx;
    }

    const now = new Date().getTime();
    if (!force && this._probeAt > 0) {
      const keep = this._probeOK ? PICA_PROBE_KEEP : PICA_PROBE_RETRY;
      if (now - this._probeAt < keep) return this._lineBest;
    }

    if (this._probing) {
      // 已有测速在跑：冷启动（还没有任何可用线路）时共享这次结果，
      // 已有记忆线路则不等待，直接用旧线路发请求。
      if (force || this._lineBest < 0) {
        try {
          await this._probing;
        } catch (e) {
          /* ignore */
        }
      }
      return this._lineBest;
    }

    if (!force && this._lineBest >= 0) {
      // 有线可用 → 后台预热，绝不让测速拖慢当前这屏数据
      this._startProbe();
      return this._lineBest;
    }

    await this._startProbe();
    return this._lineBest;
  }

  /** 手动触发重新测速（连续失败时内部也会走到这里） */
  async refreshLines() {
    return await this._ensureLine(true);
  }

  /** 线路尝试顺序：用户选择 → 测速最优 → 其余按权重升序 → 未测出的按原顺序垫底 */
  _lineOrder() {
    const list = this._allLines();
    const total = list.length;
    const out = [];
    const used = [];
    const push = (i) => {
      if (i >= 0 && i < total && !used[i]) {
        used[i] = true;
        out.push(i);
      }
    };

    push(this._preferIdx());
    push(this._lineBest);

    const rest = [];
    for (let i = 0; i < total; i++) {
      if (used[i]) continue;
      const w = this._lineMs[i];
      rest.push({
        i: i,
        w: typeof w === "number" && w >= 0 ? w : 9007199254740991,
        o: i
      });
    }
    rest.sort((a, b) => (a.w === b.w ? a.o - b.o : a.w - b.w));
    for (let k = 0; k < rest.length; k++) push(rest[k].i);

    return out;
  }

  /**
   * 记录一次线路硬失败。
   *  · 测速首选线路连挂 2 次 → 作废测速缓存，下次请求重测；
   *  · 用户指定线路（自定义地址 / 固定线路）连挂 2 次 → 60s 内先跳过它，避免每次白撞。
   */
  _noteLineFail(idx) {
    if (idx < 0) return;
    const n = this._num(this._lineFails[idx], 0) + 1;
    this._lineFails[idx] = n;
    if (idx === this._preferIdx() && n >= 2) {
      this._lineFails[idx] = 0;
      this._prefSkipUntil = new Date().getTime() + PICA_PROBE_RETRY;
      this._probeAt = 0;
      this._probeOK = false;
      return;
    }
    if (idx === this._lineBest && n >= 2) {
      this._lineFails[idx] = 0;
      this._probeAt = 0;
      this._probeOK = false;
    }
  }

  /** 落盘最优线路（cookie，值 = 线路 id） */
  _saveLine(id) {
    const v = this._s(id).trim();
    if (!v) return;
    PICA_LINE_MEM = v;
    try {
      Network.setCookies(PICA_WEB + "/", [
        { name: PICA_LINE_COOKIE, value: v, domain: "bikawebapp.com" }
      ]);
    } catch (e) {
      // 落盘失败不影响本次会话（进程内存里仍有最优线路）
    }
  }

  /** 恢复上次的最优线路：cookie → 进程内存 → 无（0 开销，读不到就走测速） */
  _restoreLine() {
    let id = "";
    const urls = [PICA_WEB + "/", PICA_WEB];
    for (let u = 0; u < urls.length && !id; u++) {
      try {
        const list = this._arr(Network.getCookies(urls[u]));
        for (let i = 0; i < list.length; i++) {
          if (this._s(this._field(list[i], "name")) === PICA_LINE_COOKIE) {
            id = this._s(this._field(list[i], "value")).trim();
            if (id) break;
          }
        }
      } catch (e) {
        // 读 cookie 失败按「无缓存」处理，交给测速
      }
    }
    if (!id) id = this._s(PICA_LINE_MEM).trim();
    if (!id) return;

    const lines = this._allLines();
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].id === id) {
        this._lineBest = i;
        this._lineIdx = i;
        return;
      }
    }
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

    // 首次请求 / 缓存过期 / 连续失败后：并发测速选优（命中缓存时零开销）。
    // 测速本身不会抛错，全部失败也只是退回原顺序，绝不阻塞正常请求。
    await this._ensureLine(false);

    // 测速结果决定的尝试顺序：首选最快线路 → 其余按耗时升序 → 未测出的按原顺序
    const order = this._lineOrder();
    const total = order.length;

    let lastMsg = "";
    /** 已登录却只拿到 200 + 无 data 的线路（签名/鉴权被降级），不记为可用线路 */
    const emptyLines = [];

    for (let n = 0; n < total; n++) {
      const idx = order[n];
      const line = this._allLines()[idx];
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
        this._noteLineFail(idx);
        continue;
      }

      const status = res && typeof res.status === "number" ? res.status : 0;
      if (this._lineDead(status)) {
        lastMsg = line.name + " HTTP " + status;
        this._noteLineFail(idx);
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
        this._noteLineFail(idx);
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
      this._failStreak = 0;
      this._lineFails[idx] = 0;
      // 用户指定线路恢复正常 → 解除「暂不优先」
      if (line.id === "custom" || line.id === this._prefLineId()) this._prefSkipUntil = 0;
      // 实测能跑通的线路就是当前最优：晋升为首选并落盘，
      // 这样即使测速把某条线路排在前面、实际请求却被它挡下，也不会每次都先撞一次墙。
      if (idx !== this._lineBest) {
        this._lineBest = idx;
        this._saveLine(line.id);
      }
      return { status: status, json: json };
    }

    // 整轮全部线路失败：连续两次即作废测速缓存，下一次请求重新测速选线
    this._failStreak = this._num(this._failStreak, 0) + 1;
    if (this._failStreak >= 2) {
      this._failStreak = 0;
      this._probeAt = 0;
      this._probeOK = false;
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
          "已自动换线路重试仍如此，请重新登录或稍后再试。"
      );
    }

    const base = this._customBase();
    throw new Error(
      "哔咔漫画：所有线路均不可用（最后错误：" +
        (lastMsg || "未知") +
        "）。" +
        (base
          ? "当前在用自定义接口 " +
            base +
            "，请检查该地址是否可访问、是否需要代理或额外路径前缀；"
          : "下次请求会自动重新测速选线；") +
        "并确认当前网络能访问 picaapi 分流域名。"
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
   * 图片地址：fileServer(+ "/static") + "/" + path
   * 兼容要点（v1.0.5）：
   *  · path 可能是完整地址 / 协议相对地址（`//host/x.jpg`）→ 直接升级为 https 后返回；
   *  · fileServer 缺协议 → 补 https；`http://` 的官方图床 → 升级 https（明文请求会被拒）；
   *  · 旧图床（file.bidobido.xyz / storage-b.bidobido.xyz）统一改写为 s3.picacomic.com；
   *  · `[host]` 若已以 /static 结尾不再重复拼，path 里多写的 `static/`、多余斜杠全部折叠，
   *    杜绝 `//static/static//x.jpg` 这类被 CDN 判 404/403 的畸形地址。
   */
  _imgUrl(fileServer, path) {
    let server = this._s(fileServer).trim();
    let rel = this._s(path).trim();
    if (!rel) return "";

    // 1) path 本身是绝对地址 / 协议相对地址
    if (rel.indexOf("//") === 0) rel = "https:" + rel;
    if (/^https?:\/\//i.test(rel)) {
      return this._cleanUrl(this._rewriteImgHost(rel));
    }

    // 2) fileServer 归位
    if (!server) server = PICA_IMG_FALLBACK;
    if (server.indexOf("//") === 0) server = "https:" + server;
    else if (!/^https?:\/\//i.test(server)) server = "https://" + server;
    server = this._rewriteImgHost(server);
    server = server.replace(/\/+$/, "");
    if (!/\/static$/i.test(server)) server += "/static";

    // 3) 相对路径归一
    rel = rel.replace(/\/{2,}/g, "/");
    rel = rel.replace(/^\/+/, "");
    if (/^static\//i.test(rel)) rel = rel.slice(7);
    rel = rel.replace(/^\/+/, "");

    return this._cleanUrl(server + (rel ? "/" + rel : ""));
  }

  /** 图床域名归一：旧 bidobido 图床 → s3.picacomic.com，http 一律升 https */
  _rewriteImgHost(u) {
    let s = this._s(u).trim();
    if (!s) return "";
    const low = s.toLowerCase();
    if (low.indexOf("bidobido") >= 0) return PICA_IMG_FALLBACK;
    return s;
  }

  /** 统一 clean：协议小写、http 升 https、路径段多余斜杠折叠 */
  _cleanUrl(u) {
    let s = this._s(u).trim();
    if (!s) return "";
    if (s.indexOf("//") === 0) s = "https:" + s;
    const m = s.match(/^(https?):\/\//i);
    if (!m) return s;
    s = "https://" + s.slice(m[0].length);
    const cut = s.indexOf("/", 8);
    if (cut < 0) return s;
    const head = s.slice(0, cut);
    const tail = s.slice(cut).replace(/\/{2,}/g, "/");
    return head + tail;
  }

  /**
   * 图片/封面请求头（onImageLoad 与 onThumbnailLoad 共用，保证两者完全一致）。
   *  · 官方图床（picacomic.com / bidobido）：**只带 UA**，对齐前端 `no-referrer`——
   *    带跨站 Referer 反而可能被 CDN 判防盗链 403；
   *  · 自定义 / 自建图床：默认也走 no-referrer，用户可在设置里打开「附带 Referer」再加；
   *  · 绝不带 `accept: application/vnd.picacomic.com.v1+json` 与 authorization（那是接口头，
   *    对图片 CDN 属无效头，部分网关会直接 400）。
   */
  _imgHeaders(url) {
    const u = this._s(url).toLowerCase();
    const official = u.indexOf("picacomic.com") >= 0 || u.indexOf("bidobido") >= 0;
    const withRef = this._setting("imgReferer", false) === true;

    const headers = {
      "user-agent": PICA_UA,
      accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
    };
    if (!official || withRef) headers.referer = PICA_WEB + "/";
    return headers;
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
     * 看图请求头：与 onThumbnailLoad 共用 `_imgHeaders()`，两者必然一致。
     * 图床为 storage*.picacomic.com / s3.picacomic.com / s3.picacomic.com（旧 bidobido 已改写）；
     * 官方图床按前端 no-referrer 只发 UA，避免带错 Referer 被 CDN 判防盗链。
     */
    onImageLoad: (url) => ({
      url: this._s(url) ? this._cleanUrl(this._rewriteImgHost(this._s(url))) : this._s(url),
      headers: this._imgHeaders(url)
    }),

    onThumbnailLoad: (url) => ({
      url: this._s(url) ? this._cleanUrl(this._rewriteImgHost(this._s(url))) : this._s(url),
      headers: this._imgHeaders(url)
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
