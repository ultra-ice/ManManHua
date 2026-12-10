/**
 * 禁漫天堂 · Venera 漫画源
 * ==================================================================
 * 网页入口：https://18comic.vip/ · https://18comic.org/ · https://jmcomic.me/
 * 发布页（候选域名来源）：https://18mh.net/index/backup · https://18comic.vip/stray/
 * 数据来源：站点 APP 客户端使用的「同域 JSON 接口」（响应体经 AES-ECB 加密）
 *
 * 标识：key = "jmcomic"，脚本 sources/jmcomic.js，类名 JmcomicSource，版本 1.0.0。
 *
 * 【〇、本版的验证状态（先读这段）】
 *  起草时开发机无法直连该站：本地代理对目标域一律返回
 *  `CONNECT tunnel failed, response 502`（18comic.vip / 18comic.org / jmcomic.me /
 *  18mh.net 四个入口全部如此），所以**没有**做「抓真实页面 → 逐节点核对」的端到端实测。
 *  接口路径、请求头、响应加密方式与字段名来自两处公开实现的交叉核对
 *  （venera-app/venera-configs 与 VComic-org/venera-comic-source 的 jm 源，二者均基于
 *  官方 APP 客户端协议，字段与算法完全一致）；候选域名来自官方域名刷新清单与发布页。
 *  → 所有依赖线上真实返回的点，都在函数注释里标了「待实测」，汇总见 §五。
 *  → 站点内容为 R-18：使用者需自行确认年龄与所在地法律规定。
 *
 * 【一、为什么走 JSON 接口，而不是抓 HTML】
 *  1. 网页与 APP 接口同域：同一个 URL（如 /album?id=123）带上
 *     `X-Requested-With: com.example.app` 时返回加密 JSON，不带时返回网页 HTML；
 *  2. 网页阅读页的图片是「切片打乱 + 懒加载」的，还要额外解析页码表；
 *     接口直接给出 images 文件名数组，稳定性明显更好；
 *  3. 因此本源与 pica 一样是「纯 JSON 源」，只有「发布页发现候选域名」这一处用到
 *     HtmlDocument（必然是 try / finally { doc.dispose(); }）。
 *
 * 【二、鉴权：两个 token 头（与账号无关）】
 *  每个请求带：
 *    token            = hex( md5( <秒级时间戳> + "18comicAPPContent" ) )
 *    tokenparam       = "<秒级时间戳>,<APP 版本号>"
 *    X-Requested-With = com.example.app（APP 包名占位，服务端靠它切换 JSON 响应）
 *    Authorization    = "Bearer"（空值；账号态实际由 cookie jar 承载）
 *    Origin/Referer   = https://localhost/（APP webview 的原点）
 *  账号登录：POST /login（username / password），成功后服务端种 cookie，
 *  后续请求由宿主 cookie jar 自动带上；token 头本身与账号无关。
 *
 * 【三、响应加密（AES-256-ECB）】
 *  外层：{"data":"<base64 密文>"}
 *  解密 key = UTF-8 字节( hex( md5( <秒级时间戳> + "185Hcomic3PAPP7R" ) ) )，共 32 字节
 *  明文首尾可能带填充杂字符，取第一个 { / [ 到最后一个 } / ] 之间的子串再 JSON.parse。
 *  → 时间戳必须与请求头里的 time 完全一致，否则解不出来：本源按「每次线路尝试」取一次时间。
 *
 * 【四、图片地址与「切片打乱」】
 *  封面：{图床}/media/albums/{aid}_3x4.jpg
 *  正文：{图床}/media/photos/{epId}/{文件名}（文件名由 /chapter 接口给出）
 *  图床域名：/setting?app_img_shunt=<1..4> 返回的 img_host，测速时顺带取回；
 *            取不到就用内置兜底 cdn-msp.jmapinodeudzn.net，也可在设置里手工指定。
 *  打乱：部分章节把图片纵向切块后逆序拼接，需在 onImageLoad 里用 modifyImage 还原：
 *    epId < 220980  → 不处理（返回空对象，避免无谓开销）
 *    epId < 268850  → 固定 10 块
 *    epId > 421926  → md5(epId + 文件名) 末位 ASCII 码 % 8，块数 = 余数 * 2 + 2
 *    其它           → 同上，但 % 10
 *  注：末位取「ASCII 码」而非「十六进制数值」，与现网 Venera 实现保持一致；
 *      若真机上图序错乱，把 _scrambleNum 里的 charCodeAt 换成 parseInt(x, 16) 再试。
 *
 * 【五、待实测清单（真机首次接入时逐条确认）】
 *  1. 域名连通性：8 个内置候选在 2026-12 实测已全部失效（见 §七），实际可用入口
 *     只能来自「发布页自动发现」或「自定义 apiBase/反代」；发布页发现的域名一律视为
 *     「未核验」，只作补充候选。
 *  2. 网页域（18comic.vip 等）是否与镜像域一样接受 APP 头并返回 JSON —— 本源按「是」实现；
 *     若实际只返回 HTML，会明确报「返回 HTML 网页（该入口没走 JSON 接口）」并自动换线。
 *  3. 包名占位 com.example.app 是否仍被接受（若服务端收紧，换成真实包名）。
 *  4. APP 版本号 2.0.16 与服务端校验是否匹配（tokenparam 第二位）。
 *  5. 图床是否校验 Referer / X-Requested-With：本源默认两者都带，可用开关关掉 Referer。
 *  6. 详情页 web URL 形态：本源按 /album/<id> 拼接，仅影响「用浏览器打开」，不影响解析。
 *  7. 未登录可读范围：部分作品需登录，401 会给出「需要登录」提示，而不是当作线路故障。
 *
 * 【六、HTTP 200 但响应体不是 JSON 时怎么判（v1.0.0 修订新增）】
 *  站点各域名（尤其网页域与被风控的镜像）会用 200 直接回网页，JSON.parse 只会抛
 *  「Unexpected token <」这种看不出问题所在的异常。本源改为「先体检形态，再决定 parse」：
 *   · 摘要以 "<!doctype" / "<html" 开头        → 该域只提供网页，没走 APP 接口
 *   · 摘要含 cloudflare / just a moment /
 *     captcha / 人机验证 / 安全验证            → 命中 CF 盾或风控页
 *   · 响应体长度 0（摘要显示「」）              → 空响应：节点静默吞请求或被反代截断
 *   · 像 JSON 但 parse 失败                    → 半截响应（弱网 / 反代截流）
 *   · 信封能解出 data 但解密抛错              → 域名对、密钥口径不符（包名/版本号被收紧）
 *  诊断串格式：[线路名] GET /path → HTTP 200 · 原因 · 摘要「前 160 字符」
 *  需要核实的端点（都在 APP 同域根路径下）：
 *    GET  /setting?app_img_shunt=1   （测速探针 + 图床）
 *    GET  /categories/filter         （列表 / 榜单 / 分类）
 *    GET  /search                    （搜索）
 *    GET  /album?id=                 （详情）
 *    GET  /chapter?id=               （章节图片）
 *    POST /login                     （登录）
 *  若某域只对其中部分路径返回 JSON，说明它是「网页域 + 部分反代」，不要放进候选线路。
 *
 * 【七、2026-12-10 实测：内置候选为什么全灭，以及怎么自救】
 *  本机（带代理）+ 真机日志对照，逐条实测结果：
 *   host              状态                          结论
 *   www.cdnsha.org    HTTP 200 HTML                 「This domain is for sale」→ 域名待售
 *   www.cdnntr.cc     HTTP 200 HTML                 base64 跳转脚本 → 广告落地页（广告跳转）
 *   www.cdntwice.org  HTTP 404                     服务在，但没有 /setting 路径
 *   www.cdnaspa.cc    HTTP 404                     同上
 *   18comic.vip       HTTP 403 HTML                Cloudflare「Just a moment...」挑战
 *   18comic.org       连接/TLS 失败                域名不再解析
 *   jmcomic.me        TLS 失败                     连接建立不了
 *   jmcomic1.me       TLS 失败                     同上
 *  18mh.net（发布页） 本机代理 502 / 真机可尝试     候选域名的唯一官方来源
 *
 *  → 三类主因与处理（对应「诊断分类」）：
 *   ① 域名不再提供接口（待售页 / 广告跳转页 / HTTP 404）：
 *      这类域**永远不会**返回 JSON，源码里一律判死（权重 -1），不再被选成最优；
 *      救济靠发布页自动发现 + 自定义入口，**不是**靠重试。
 *   ② TLS/证书/连接异常（DNS 失败、握手失败、证书无效、连接重置）：
 *      多为网络出口或中间盒改写 https，属环境问题，换线路无用，报错会直接写类别。
 *   ③ HTTP 200 但回 HTML（网页壳 / CF 盾）：
 *      网页域只给 SPA 壳；CF 盾是出口 IP 过不了验证。前者换镜像，后者换网络。
 *
 *  → 配置入口（都在源设置里，不需要改代码）：
 *    apiBase    自定义入口：可填镜像域，也可填反代地址（保留路径，如 https://h/jm）
 *    apiPrefix  接口路径前缀：反代把接口挂在 /jm 这类子路径时填它（默认空）
 *    apiLine    固定某条内置线路（排查单条线路时用）
 *    imgBase    自定义图床（图床与接口域通常不是同一个）
 *    refreshDomains 全挂时从发布页补候选（默认开；结果缓存 6 小时）
 *
 *  → 网页 HTML 兜底：**评估后决定不实现**（保持 JSON 主流程）。原因：
 *    网页版列表/详情/章节是 Vue 渲染 + 图片切块懒加载，需要页码表与打乱参数；
 *    而当前能拿到的 200-HTML 全是停放页/CF 盾（没有真实网页可核对选择器）。
 *    若将来要加，需先用真机抓包确认：列表卡片的 class/属性、详情页章节表结构、
 *    阅读页页码表与「切片打乱」参数，再在 comic.loadInfo/loadEp 里按 flag 分支。
 *
 * 【八、变更记录】
 *  v1.0.0 首版：多候选域名 + 并发测速选优 + 失败回退 + 自定义入口/图床；
 *         分类 / 搜索 / 详情 / 章节 / 图片全套解析；章节统一「旧 → 新」；
 *         与仓库其余 5 源统一 version 1.0.0、3 栏 explore、「禁漫天堂·」前缀。
 *  v1.0.0 修订（容错加固）：
 *         ① 响应体检：去 BOM/空白 → 形态判定（json / html / wall / empty / text / bad）
 *            → 只有确认是 JSON 才 parse，HTML 与空响应不再抛模糊的解析异常；
 *         ② 诊断日志统一格式（线路 + 方法/路径 + 状态 + 原因 + 160 字压缩摘要），
 *            区分「网页」「拦截页」「空响应」「解密失败」四类；
 *         ③ 测速阶段同样严格校验：200 + HTML 的线路直接判死（旧版给 +800 权重，
 *            会让只回网页的线路混进可用名单并被选为最优）；
 *         ④ 业务请求遇到非 JSON / 解密失败：该线路权重置 -1、清测速缓存、立刻换下一条；
 *            不再停留在同一条失效线路上反复报错；
 *         ⑤ 全挂时汇总逐条原因；同时清空 _lineMs/_lineFails/_lineBest 与测速缓存，
 *            下一次请求强制重新全量测速，不死锁在旧缓存；
 *         ⑥ Accept 改为声明 JSON 预期（application/json, text/plain 加通配兜底），
 *            降低拿到网页的概率。
 *  v1.0.0 修订二（真机日志驱动的归因与自愈）：
 *         ① 失败归因从「网络异常/HTTP 错误」细化到 21 类：证书无效 / TLS 握手失败 /
 *            DNS 解析失败 / 连接被拒绝 / 连接被重置 / 请求超时 / 代理隧道失败 /
 *            HTTP 404 / 410 / 429 / 4xx / 5xx / 3xx / 200-HTML 网页 / 拦截验证页 /
 *            域名停放待售页 / 广告跳转页 / 空响应 / JSON 解析失败 / 缺少 data / 解密失败；
 *         ② 业务请求补 6s 单线超时 + 15s 整轮预算：单条线路 TLS 卡住不再拖死整屏
 *            （这是「流程被单条线路阻塞」的真正原因，之前 _api 没有任何超时）；
 *         ③ 测速口径收紧：404/410、403+盾/网页、200+HTML 全部判死（权重 -1），
 *            避免「唯一还活着的待售页」被选成最优；
 *         ④ 报错改为「归因统计 + 逐条明细 + 主因处置建议」三段式；
 *         ⑤ 全挂时从发布页补候选域名并自动重跑一轮（每次请求最多一次、60s 冷却）；
 *         ⑥ 新增 apiPrefix（接口路径前缀）配置，配合 apiBase 支持反代挂子路径；
 *         ⑦ 内置线路表按实测重排并标注 kind（web / legacy），旧镜像保留但排后；
 *         ⑧ 报告见 §七：cdn* 镜像族已全部失效（待售/广告跳转/404），改为发布页发现为主。
 * ==================================================================
 */

/**
 * 线路池（初始顺序即「测速全失败」时的兜底顺序）。
 *
 * 【2026-12-10 真机 + 本机实测结论（重要）】
 *   1. 镜像族 cdnsha / cdntwice / cdnaspa / cdnntr **全部已失效**：
 *      · www.cdnsha.org     → HTTP 200，返回「This domain is for sale」域名待售页
 *      · www.cdnntr.cc      → HTTP 200，返回 base64 跳转脚本（广告落地页 lakberendzom.com）
 *      · www.cdntwice.org   → HTTP 404（服务在，但没有 /setting 这个路径）
 *      · www.cdnaspa.cc     → HTTP 404
 *      这类返回**都是 200/404 的 HTML**，既不是 JSON 接口，也不是网络故障，
 *      所以诊断必须把它们单独归成「停放/待售页」「广告跳转页」「HTTP 404」，
 *      否则会被笼统说成「接口异常」。
 *   2. 网页主入口：只有 18comic.vip 仍解析，但被 Cloudflare 挑战
 *      （HTTP 403 + <title>Just a moment...</title>）；18comic.org / jmcomic.me /
 *      jmcomic1.me 在本机与真机日志里都是 DNS/TLS 层失败。
 *   3. 因此「内置候选」只作为初始种子，真正的可用入口应当来自
 *      ①发布页自动发现（refreshDomains，默认开）、②用户自定义 apiBase（反代/镜像）。
 *
 *   kind 字段仅用于诊断文案（api = APP 接口域，web = 网页主入口，legacy = 已知失效的旧镜像）。
 *   顺序本身只决定并列/未测出时的先后，真实顺序由测速结果决定。
 */
const JM_LINES = [
  { id: "web_vip", name: "主站·18comic.vip", host: "https://18comic.vip", kind: "web" },
  { id: "web_org", name: "主站·18comic.org", host: "https://18comic.org", kind: "web" },
  { id: "web_me", name: "东南亚·jmcomic.me", host: "https://jmcomic.me", kind: "web" },
  { id: "web_me1", name: "东南亚·jmcomic1.me", host: "https://jmcomic1.me", kind: "web" },
  // ↓ 旧镜像族：2026-12 实测已停放/待售/404，保留只为「镜像恢复时能立刻接上」，
  //   以及让诊断里能明确写出「这条是待售页」而不是含糊的「接口异常」。
  { id: "mirror_sha", name: "旧镜像·cdnsha", host: "https://www.cdnsha.org", kind: "legacy" },
  { id: "mirror_twice", name: "旧镜像·cdntwice", host: "https://www.cdntwice.org", kind: "legacy" },
  { id: "mirror_aspa", name: "旧镜像·cdnaspa", host: "https://www.cdnaspa.cc", kind: "legacy" },
  { id: "mirror_ntr", name: "旧镜像·cdnntr", host: "https://www.cdnntr.cc", kind: "legacy" }
];

/**
 * 补充候选（默认不参与测速）：
 * 如果你从发布页 / 抓包拿到真正提供 APP JSON 接口的域名，直接往这里加，
 * 或更省事：在源设置里填「自定义入口地址」。
 * 形如 { id: "custom_1", name: "自建·xxx", host: "https://xxx", kind: "api" }
 */

/** 发布页（候选域名来源）：用户指定的 18mh 备用页优先，官方 stray 页兜底 */
const JM_BACKUP_PAGE = "https://18mh.net/index/backup";
const JM_BACKUP_PAGE_ALT = "https://18comic.vip/stray/";

/** 发布页解析出的候选域名上限（防止把广告/统计域名也拉进来） */
const JM_BACKUP_MAX = 10;

/** 发布页结果的有效期（毫秒）：6 小时。过期后下次启用时重新抓 */
const JM_BACKUP_KEEP = 6 * 60 * 60 * 1000;

/** 内置兜底图床 */
const JM_DEFAULT_IMG = "https://cdn-msp.jmapinodeudzn.net";

/** 测速探针：/setting 顺带能把图床域名带回来（无需登录、载荷极小） */
const JM_PROBE_PATH = "/setting?app_img_shunt=1&express=";

/** 单条线路测速超时（毫秒）：短超时，避免慢线路拖住首次请求 */
const JM_PROBE_TIMEOUT = 2500;

/** 首条可用线路回来后的「等更快的」窗口（毫秒）：不等最慢的那条 */
const JM_PROBE_GRACE = 180;

/** 测速结果有效期（毫秒）：有效期内不再重复测速 */
const JM_PROBE_KEEP = 10 * 60 * 1000;

/** 测速全失败后的重测冷却（毫秒）：防止无网络时每个请求都重测 */
const JM_PROBE_RETRY = 60 * 1000;

/** 抓发布页的超时（毫秒）：比测速宽松一点，因为它只在前台/手动时跑 */
const JM_HTML_TIMEOUT = 6000;

/** 列表每页条数（站点固定 80，用于 total → maxPage） */
const JM_PAGE_SIZE = 80;

/** APP 客户端协议：token 盐、响应加密盐、版本号、包名占位 */
const JM_APP_TOKEN_SALT = "18comicAPPContent";
const JM_AES_SALT = "185Hcomic3PAPP7R";
const JM_APP_VERSION = "2.0.16";
const JM_APP_PKG = "com.example.app";

/** 图片打乱的起始 epId（小于它不处理） */
const JM_SCRAMBLE_ID = 220980;

/** 章节 key 前缀：纯数字 key 在 JS 对象里会被按数值升序枚举，加前缀锁住「旧 → 新」 */
const JM_EP_PREFIX = "c_";

/** 排序白名单（服务端只认这几个值） */
const JM_ORDERS = ["mr", "mv", "mv_m", "mv_w", "mv_t", "mp", "tf"];

/** UA：对齐 APP webview（Android System WebView） */
const JM_UA =
  "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36";

/**
 * 诊断摘要长度（可见字符）：120~200 之间足够分辨「网页 / 拦截页 / 空响应」，
 * 又不至于把错误弹窗刷爆。
 */
const JM_SNIPPET_LEN = 160;

/** HTML 特征（小写匹配）：命中即判定「这条线路给的是网页，不是接口 JSON」 */
const JM_HTML_MARKS = [
  "<!doctype",
  "<html",
  "<head",
  "<body",
  "<meta ",
  "<script",
  "<title",
  "<div",
  "<a href"
];

/**
 * 拦截 / 验证页特征（小写匹配）：Cloudflare 盾、人机验证、跳转提示页、维护页。
 * 这些页面常见「HTTP 200 + 完整 HTML」，最容易把死线路误判成可用线路。
 */
const JM_WALL_MARKS = [
  "cloudflare",
  "cf-chl",
  "cf_chl",
  "challenge-platform",
  "just a moment",
  "attention required",
  "cf-error",
  "captcha",
  "recaptcha",
  "verify you are human",
  "checking your browser",
  "access denied",
  "人机验证",
  "安全验证",
  "访问验证",
  "请稍候",
  "请开启javascript",
  "拒绝访问",
  "访问受限",
  "网站维护",
  "enable javascript and cookies"
];

/**
 * 域名停放 / 待售页特征（小写匹配）。
 * 实测 www.cdnsha.org 这类「旧镜像」已被抢注/停放，返回 HTTP 200 的
 * 「This domain is for sale」页面 —— 与风控页、正常网页都不同，要单独归类。
 */
const JM_PARK_MARKS = [
  "domain is for sale",
  "buy this domain",
  "domain for sale",
  "this domain may be for sale",
  "inquire about this domain",
  "域名出售",
  "域名转让",
  "该域名正在出售",
  "此域名可出售"
];

/**
 * 广告 / 跳转页特征：实测 www.cdnntr.cc 返回一段混淆脚本，
 * 内嵌 base64（明文 https 的 base64 一定以 aHR0c 开头）后 window.location 跳去广告站。
 */
const JM_AD_MARKS = ["ahr0ch", "ahr0cd"];

/** 业务请求超时（毫秒）：单条线路卡住（TLS 握手不返回）时不能拖死整轮 */
const JM_API_TIMEOUT = 6000;

/** 单次接口调用的总耗时预算（毫秒）：超了就停手，把「其余线路未尝试」写进报错 */
const JM_API_BUDGET = 15000;

/** 最优线路的进程内副本（存线路 id，跨实例复用） */
let JM_LINE_MEM = "";

class JmcomicSource extends ComicSource {
  /* ================================================================
   * 元信息
   * ================================================================ */

  name = "禁漫天堂";

  key = "jmcomic";

  version = "1.0.0";

  minAppVersion = "1.16.0";

  url = "https://raw.githubusercontent.com/ultra-ice/ManManHua/main/sources/jmcomic.js";

  /* ================================================================
   * 源设置
   * ================================================================ */

  settings = {
    /** 自定义入口：留空 = 内置候选 + 自动测速选优 */
    apiBase: {
      title: "自定义入口地址（留空自动选择）",
      type: "input",
      validator: null,
      default: ""
    },
    /**
     * 接口路径前缀：反代把接口挂在子路径下时用（如 https://my.host/jm 的 "/jm"）。
     * 留在根路径就留空。只作用于 /setting /categories /search /album /chapter /login，
     * 不作用于图床地址。
     */
    apiPrefix: {
      title: "接口路径前缀（留空=根路径，如 /jm）",
      type: "input",
      validator: null,
      default: ""
    },
    /** 内置线路偏好：默认 auto，交给测速决定 */
    apiLine: {
      title: "线路偏好",
      type: "select",
      options: [
        { value: "auto", text: "自动测速（推荐）" },
        { value: "web_vip", text: "主站 · 18comic.vip（常被 CF 挑战）" },
        { value: "web_org", text: "主站 · 18comic.org" },
        { value: "web_me", text: "东南亚 · jmcomic.me" },
        { value: "web_me1", text: "东南亚 · jmcomic1.me" },
        { value: "mirror_sha", text: "旧镜像 · cdnsha（已待售）" },
        { value: "mirror_twice", text: "旧镜像 · cdntwice（已 404）" },
        { value: "mirror_aspa", text: "旧镜像 · cdnaspa（已 404）" },
        { value: "mirror_ntr", text: "旧镜像 · cdnntr（已跳广告）" }
      ],
      default: "auto"
    },
    /** 自定义图床：留空 = 用 /setting 返回的 img_host（取不到用内置兜底） */
    imgBase: {
      title: "自定义图床地址（留空自动获取）",
      type: "input",
      validator: null,
      default: ""
    },
    /** 图床防盗链兼容：默认带 Referer（与 APP webview 一致） */
    imgReferer: {
      title: "图片请求附带 Referer",
      type: "switch",
      default: true
    },
    /**
     * 发布页发现候选域名：默认开。内置候选大面积失效时，这是唯一能自愈的途径
     * （只在「整轮全挂」或用户手动测速时抓一次，结果缓存 6 小时，不会每屏都跑）。
     */
    refreshDomains: {
      title: "全挂时从发布页补充候选域名",
      type: "switch",
      default: true
    },
    /** 手动重测线路 */
    probeNow: {
      title: "重新测速选线",
      type: "callback",
      buttonText: "立即测速",
      callback: () => this.refreshLines()
    }
  };

  /* ================================================================
   * 运行期状态
   * ================================================================ */

  /** 测速得出的最优线路下标（-1 = 尚未测出） */
  _lineBest = -1;

  /** 各线路测速权重（小者优先；-1 = 不可用） */
  _lineMs = [];

  /** 各线路连续硬失败计数（首选线路连挂 2 次即作废测速缓存） */
  _lineFails = [];

  /** 各线路本轮不可用的原因（诊断用，随测速 / 请求刷新） */
  _lineWhy = [];

  /** 最近的诊断日志（宿主没有 console 时也能靠报错文案回溯） */
  _diagLog = [];

  /** 测速缓存到期时间戳（0 = 从未测速） */
  _probeUntil = 0;

  /** 进行中的测速 Promise（并发请求共享） */
  _probing = null;

  /** 线路记忆是否已恢复（只恢复一次） */
  _lineRestored = false;

  /** 整轮全部线路失败的连续次数 */
  _failStreak = 0;

  /** 有效线路表缓存 + 构建指纹 */
  _linesCache = null;

  _linesKey = "";

  /** 最近一次成功请求的入口（用于 link / url 回填） */
  _lastHost = "";

  /** 从 /setting 取回的图床域名 */
  _imgCdn = "";

  /** 发布页发现的候选域名（已缓存时非空） */
  _discHosts = null;

  /** 发布页缓存的到期时间戳 */
  _discUntil = 0;

  /* ================================================================
   * 基础安全工具
   * —— 宿主桥接（Dart）回来的可能是 null / 数字 / Map / List，
   *    对它们直接调 .indexOf / .includes 会抛 NoSuchMethodError，
   *    所以所有取值先经 _s() 收口，节点属性一律判空。
   * ================================================================ */

  /** 任意值 → 字符串（null / undefined / 对象 / 数组 → ""） */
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
      if (typeof v.length === "number" && typeof v !== "string") {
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

  /** 安全读取节点文本（元素可能为 null，IPC 可能抛错） */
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

  /** 数组 → 去重后的字符串数组（跳过空值 / 非字符串） */
  _strList(arr) {
    const out = [];
    const list = this._arr(arr);
    for (let i = 0; i < list.length; i++) {
      const v = this._clean(list[i]);
      if (v && out.indexOf(v) < 0) out.push(v);
    }
    return out;
  }

  /** 数组 → "a / b / c" */
  _joinList(arr) {
    const list = this._strList(arr);
    return list.join(" / ");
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

  /** 逐条解析并吞掉单条异常，避免一个坏卡片拖垮整页 */
  _collect(list, parseOne) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      let item = null;
      try {
        item = parseOne(list[i]);
      } catch (e) {
        item = null;
      }
      if (item) out.push(item);
    }
    return out;
  }

  /* ================================================================
   * 源设置读取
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

  /* ================================================================
   * 入口地址规范化
   * ================================================================ */

  /** 用户填写的自定义入口（已规范化；留空返回 ""） */
  _customBase() {
    return this._normBase(this._setting("apiBase", ""));
  }

  /**
   * 接口路径前缀（规范化后形如 "/jm"；留空返回 ""）。
   * 场景：反代把整站挂在子路径（https://my.host/jm/setting?...）。
   *   `/jm`                          → /jm
   *   `jm/`                          → /jm
   *   `https://my.host/jm/`          → /jm（粘贴完整地址时只取路径）
   * 注意：如果 apiBase 里已经带了同样的子路径，这里就留空，避免 /jm/jm。
   */
  _pathPrefix() {
    let s = this._s(this._setting("apiPrefix", "")).trim();
    if (!s) return "";
    s = s.replace(/^https?:\/\/[^/]+/i, ""); // 只取路径部分
    s = s.replace(/\/+$/, "");
    if (!s) return "";
    if (s.charAt(0) !== "/") s = "/" + s;
    return s;
  }

  /**
   * 入口地址规范化（只做基础合法性与斜杠清洗）：
   *   `18comic.vip`                 → https://18comic.vip
   *   `//www.cdnsha.org/`           → https://www.cdnsha.org
   *   `https://18comic.vip/album/123` → https://18comic.vip（具体页面只保留站点根）
   *   `https://18mh.net/index/backup` → https://18mh.net（发布页同理）
   *   `https://myproxy.com/jm/`     → https://myproxy.com/jm（保留反代路径）
   * 无法识别（空 / 无点无端口）时返回 ""，视为未填写，走内置候选。
   */
  _normBase(raw) {
    let s = this._s(raw).trim();
    if (!s) return "";
    // 去掉粘贴时带上的引号 / 尖括号 / 包裹空白
    s = s.replace(/^[<"'`\s]+/, "").replace(/[>"'`\s]+$/, "");
    if (!s) return "";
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

    // 域名合法性：至少要有「.」或端口，或就是 localhost
    if (host.indexOf(".") < 0 && host.indexOf(":") < 0 && host !== "localhost") return "";
    if (!/^[a-z0-9._\-:\[\]]+$/.test(host)) return "";

    // 斜杠清洗：折叠重复斜杠 + 去尾斜杠
    tail = this._s(tail).replace(/\/{2,}/g, "/");
    // 粘的是具体页面（专辑 / 搜索 / 阅读 / 发布页 / 接口）→ 只保留站点根，避免拼出双路径
    if (/^\/(index|album|search|chapter|photo|setting|stray|promo|static)/i.test(tail)) tail = "";
    while (tail.length > 0 && tail.charAt(tail.length - 1) === "/") {
      tail = tail.slice(0, -1);
    }

    return scheme + "://" + host + tail;
  }

  /* ================================================================
   * 发布页 → 候选域名（可选、非阻塞、失败不影响主流程）
   * ================================================================ */

  /** 抓一个 HTML 页面（仅发布页使用） */
  async _getHtml(url) {
    const res = await this._raceTimeout(
      Network.get(url, {
        "user-agent": JM_UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9"
      }),
      JM_HTML_TIMEOUT,
      "发布页"
    );
    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status < 200 || status >= 300) throw new Error("发布页请求失败（HTTP " + status + "）");
    const body = this._s(res && res.body);
    if (!body) throw new Error("发布页返回空内容");
    return body;
  }

  /**
   * 从链接或纯文本里提取候选域名。
   * 只收「同名站群」域名，避免把发布页里的社交 / 广告 / 统计链接当成入口。
   */
  _hostOf(v) {
    let s = this._s(v).trim();
    if (!s) return "";
    if (s.indexOf("//") === 0) s = "https:" + s;
    if (!/^https?:\/\//i.test(s)) {
      // 纯文本形态："18comic.org" / "www.18comic.org/x"
      if (!/^[a-z0-9][a-z0-9.\-]*\.[a-z]{2,}(\/|$)/i.test(s)) return "";
      s = "https://" + s;
    }
    let rest = s.replace(/^https?:\/\//i, "");
    const slash = rest.indexOf("/");
    if (slash >= 0) rest = rest.slice(0, slash);
    const at = rest.lastIndexOf("@");
    if (at >= 0) rest = rest.slice(at + 1);
    const colon = rest.indexOf(":");
    if (colon >= 0) rest = rest.slice(0, colon);
    rest = this._s(rest).trim().toLowerCase();
    if (rest.indexOf("www.") === 0) rest = rest.slice(4);
    if (rest.indexOf(".") < 0) return "";
    if (!/^[a-z0-9.\-]+$/.test(rest)) return "";
    // 发布页自身不是入口
    if (rest === "18mh.net") return "";
    // 只认同名站群 / 已验证过的镜像域族
    if (!/(18comic|jmcomic|jm18c|18mh|cdnsha|cdntwice|cdnaspa|cdnntr|jmapinodeudzn)/.test(rest)) {
      return "";
    }
    return rest;
  }

  /** 把 host 推进结果集（去重，跳过内置已有的） */
  _pushHost(out, host) {
    const h = this._s(host).trim();
    if (!h || out.indexOf(h) >= 0) return;
    for (let i = 0; i < JM_LINES.length; i++) {
      const builtin = this._s(JM_LINES[i].host).replace(/^https?:\/\//i, "").replace(/^www\./, "");
      if (builtin === h) return;
    }
    out.push(h);
  }

  /** 解析单个发布页，返回候选域名数组（失败一律返回 []） */
  async _parseBackupPage(url) {
    let html = "";
    try {
      html = await this._getHtml(url);
    } catch (e) {
      return [];
    }
    if (!html) return [];

    let doc = null;
    try {
      doc = new HtmlDocument(html);
      const anchors = doc.querySelectorAll("a");
      const total = anchors && typeof anchors.length === "number" ? anchors.length : 0;
      const out = [];
      for (let i = 0; i < total; i++) {
        if (out.length >= JM_BACKUP_MAX) break;
        this._pushHost(out, this._hostOf(this._attr(anchors[i], "href")));
        if (out.length >= JM_BACKUP_MAX) break;
        this._pushHost(out, this._hostOf(this._text(anchors[i])));
      }
      return out;
    } catch (e) {
      return [];
    } finally {
      // 无论解析成功与否都必须释放，避免宿主侧文档句柄泄漏
      if (doc) doc.dispose();
    }
  }

  /** 读取已缓存的发布页候选域名（同步，零开销） */
  _backupHosts() {
    if (this._discHosts) return this._discHosts;
    let list = [];
    try {
      if (typeof this.loadData === "function") {
        const raw = this._s(this.loadData("jm_backup_hosts"));
        if (raw) {
          const obj = JSON.parse(raw);
          list = this._strList(this._field(obj, "hosts"));
        }
      }
    } catch (e) {
      list = [];
    }
    this._discHosts = list;
    return list;
  }

  /** 落盘发布页候选域名 */
  _saveBackupHosts(hosts) {
    this._discHosts = hosts;
    this._discUntil = new Date().getTime() + JM_BACKUP_KEEP;
    try {
      if (typeof this.saveData === "function") {
        this.saveData(
          "jm_backup_hosts",
          JSON.stringify({ t: this._discUntil, hosts: hosts })
        );
      }
    } catch (e) {
      // 落盘失败不影响本次会话（内存里仍有）
    }
  }

  /**
   * 刷新候选域名：先 18mh 备用页，再官方 stray 页；全部失败就保持内置表。
   * @param {boolean} force 忽略缓存立刻抓（整轮全挂时的自愈用）
   */
  async _refreshBackupHosts(force) {
    const now = new Date().getTime();
    if (!force && this._discUntil > now) return;
    // 先占坑，避免并发请求重复抓
    this._discUntil = now + JM_BACKUP_KEEP;

    const pages = [JM_BACKUP_PAGE, JM_BACKUP_PAGE_ALT];
    for (let i = 0; i < pages.length; i++) {
      const hosts = await this._parseBackupPage(pages[i]);
      if (hosts.length) {
        this._log("发布页补充候选 " + hosts.length + " 个：" + hosts.join(","));
        this._saveBackupHosts(hosts);
        return;
      }
    }
    // 全失败：保留内置表，60 秒后允许重试（避免每个请求都去撞发布页）
    this._log("发布页未取到候选域名，继续使用内置表");
    this._discUntil = now + JM_PROBE_RETRY;
  }

  /* ================================================================
   * 线路表
   * ================================================================ */

  /** 用户选定的内置线路 id（auto = ""） */
  _prefLineId() {
    const v = this._s(this._setting("apiLine", "auto")).trim();
    if (!v || v === "auto") return "";
    for (let i = 0; i < JM_LINES.length; i++) {
      if (JM_LINES[i].id === v) return v;
    }
    return "";
  }

  /** 有效线路表：自定义入口（若有）排最前，再接内置候选，最后接发布页发现的域名 */
  _allLines() {
    const base = this._customBase();
    const pref = this._prefLineId();
    const extra = this._backupHosts();
    const key = base + "|" + pref + "|" + extra.join(",");
    if (this._linesKey === key && this._linesCache) return this._linesCache;

    const list = [];
    if (base) list.push({ id: "custom", name: "自定义入口", host: base });
    for (let i = 0; i < JM_LINES.length; i++) list.push(JM_LINES[i]);
    for (let i = 0; i < extra.length; i++) {
      list.push({
        id: "disc_" + i,
        name: "发布页·" + extra[i],
        host: "https://" + extra[i],
        unverified: true
      });
    }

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
    // 线路表变了：测速结果与记忆线路全部作废（用户改了设置 / 发现了新域名）
    this._lineBest = -1;
    this._lineMs = [];
    this._lineFails = [];
    this._probeUntil = 0;
    return uniq;
  }

  /** 首选线路下标：自定义入口固定第一；否则取线路偏好；都没有 → -1（纯测速） */
  _preferIdx() {
    if (this._customBase()) return 0;
    const pref = this._prefLineId();
    if (!pref) return -1;
    const list = this._allLines();
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === pref) return i;
    }
    return -1;
  }

  /** 当前入口（用于 link 回填 / 浏览器打开） */
  get baseUrl() {
    const h = this._s(this._lastHost).trim();
    if (h) return h;
    const list = this._allLines();
    return list.length ? list[0].host : JM_LINES[0].host;
  }

  /* ================================================================
   * 线路测速选优
   * —— 首次请求 / 缓存过期 / 连续失败时，用最短的等待选出最快线路；
   *    之后所有接口（列表、搜索、详情、章节、看图）都从该线路起跑。
   * ================================================================ */

  /**
   * 给 Promise 套一个超时。
   * 运行环境没有 setTimeout 时直接返回原 Promise（宁可慢一点，也不让测速报错）。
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
          reject(new Error((label || "请求") + " 超时"));
        }, ms);
      } catch (e) {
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

  /* ================================================================
   * 响应体检 / 诊断
   * —— 站点各域名对「不带 APP 头」或「被风控」的请求会直接回网页 HTML，
   *    且状态码通常就是 200。若不做形态校验，JSON.parse 只会抛出
   *    「Unexpected token <」，既看不出问题，也无法区分是网页、拦截页
   *    还是真正的密文解密失败。下面这套工具专门把这三类分开。
   * ================================================================ */

  /** 诊断日志：宿主没有 console 时静默降级（只留在 _diagLog 里，不影响主流程） */
  _log(msg) {
    const s = this._s(msg);
    if (!s) return;
    this._diagLog.push(s);
    if (this._diagLog.length > 24) this._diagLog.shift();
    try {
      if (typeof console === "object" && console && typeof console.log === "function") {
        console.log("[jmcomic] " + s);
      }
    } catch (e) {
      /* 宿主无 console：忽略 */
    }
  }

  /** 轻量预处理：去 BOM / 零宽字符 / 首尾空白（不做任何内容改写） */
  _prep(text) {
    let s = this._s(text);
    let i = 0;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c !== 0xfeff && c !== 0x200b && c !== 0x200c && c !== 0x200d && c !== 0x0000) break;
      i++;
    }
    if (i > 0) s = s.slice(i);
    return s.trim();
  }

  /** 可见摘要：压缩换行 / 连续空白后截断，用于日志与报错 */
  _brief(text, max) {
    const n = this._num(max, 0) > 0 ? this._num(max, 0) : JM_SNIPPET_LEN;
    let s = this._prep(text);
    if (!s) return "";
    // 先截前 3 段再做压缩：几百 KB 的 HTML 不必整体扫描
    if (s.length > n * 3) s = s.slice(0, n * 3);
    s = s.replace(/[\r\n\t\u0000]+/g, " ");
    s = s.replace(/[ ]{2,}/g, " ");
    if (s.charAt(0) === " ") s = s.slice(1);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }

  /**
   * 响应体检：先把「是什么形态」判出来，再决定要不要 JSON.parse。
   * @returns {{ok:boolean, env:object|null, kind:string, why:string}}
   *   kind = json | empty | html | wall | text | json_bad
   */
  _readEnv(text) {
    const body = this._prep(text);
    if (!body) {
      return { ok: false, env: null, kind: "empty", why: "空响应（HTTP 200 但响应体为空）" };
    }

    const first = body.charAt(0);
    // 只看前 8KB：HTML 特征 / CF 盾文案都在页头，没必要把整个 JSON 也小写化一遍
    const head = body.length > 8192 ? body.slice(0, 8192) : body;
    const low = head.toLowerCase();

    // 形态一：HTML（可能是正常网页、Cloudflare 盾、人机验证页、跳转提示页）
    let isHtml = first === "<";
    // 只有「不是 JSON 起始」时才扫 HTML 标记：避免作品简介里自带 <div/<a href 的
    // 合法 JSON 被误判成网页（第一字符是 { 或 [ 就直接进 JSON 分支）
    if (!isHtml && first !== "{" && first !== "[") {
      for (let i = 0; i < JM_HTML_MARKS.length; i++) {
        if (low.indexOf(JM_HTML_MARKS[i]) >= 0) {
          isHtml = true;
          break;
        }
      }
    }
    if (isHtml) {
      for (let i = 0; i < JM_WALL_MARKS.length; i++) {
        if (low.indexOf(JM_WALL_MARKS[i]) >= 0) {
          return {
            ok: false,
            env: null,
            kind: "wall",
            why: "返回拦截/验证页（命中 \"" + JM_WALL_MARKS[i] + "\"）"
          };
        }
      }
      for (let i = 0; i < JM_PARK_MARKS.length; i++) {
        if (low.indexOf(JM_PARK_MARKS[i]) >= 0) {
          return {
            ok: false,
            env: null,
            kind: "park",
            why: "返回域名停放/待售页（命中 \"" + JM_PARK_MARKS[i] + "\"）"
          };
        }
      }
      for (let i = 0; i < JM_AD_MARKS.length; i++) {
        if (low.indexOf(JM_AD_MARKS[i]) >= 0) {
          return {
            ok: false,
            env: null,
            kind: "ad",
            why: "返回广告跳转页（内嵌 base64 落地地址，非本站内容）"
          };
        }
      }
      return { ok: false, env: null, kind: "html", why: "返回 HTML 网页（该入口没走 JSON 接口）" };
    }

    // 形态二：既不是 JSON 也不是网页（纯文本错误页、反代提示等）
    if (first !== "{" && first !== "[") {
      return { ok: false, env: null, kind: "text", why: "返回非 JSON 文本" };
    }

    // 形态三：像 JSON —— 只有到这里才 parse
    let env = null;
    try {
      env = JSON.parse(body);
    } catch (e) {
      env = null;
    }
    if (!env || typeof env !== "object") {
      return { ok: false, env: null, kind: "json_bad", why: "JSON 解析失败（响应可能被截断）" };
    }
    return { ok: true, env: env, kind: "json", why: "" };
  }

  /** 失败类别 → 短标签（汇总统计 / 日志用） */
  _catName(cat) {
    const c = this._s(cat);
    if (c === "cert") return "证书无效";
    if (c === "tls") return "TLS 握手失败";
    if (c === "dns") return "DNS 解析失败";
    if (c === "refused") return "连接被拒绝";
    if (c === "reset") return "连接被重置";
    if (c === "timeout") return "请求超时";
    if (c === "proxy") return "代理/隧道失败";
    if (c === "net") return "网络不可达";
    if (c === "http404") return "HTTP 404";
    if (c === "http410") return "HTTP 410";
    if (c === "http429") return "HTTP 429 限流";
    if (c === "http4xx") return "HTTP 4xx";
    if (c === "http5xx") return "HTTP 5xx";
    if (c === "http3xx") return "HTTP 3xx";
    if (c === "html") return "200-HTML 网页";
    if (c === "wall") return "拦截/验证页";
    if (c === "park") return "域名停放/待售";
    if (c === "ad") return "广告跳转页";
    if (c === "empty") return "空响应";
    if (c === "json_bad") return "JSON 解析失败";
    if (c === "nodata") return "缺少 data 字段";
    if (c === "decrypt") return "解密失败";
    if (c === "budget") return "本轮未尝试";
    return "未知";
  }

  /**
   * 网络层异常归因：把宿主抛回的异常文本（Dart 侧通常是英文）翻成可读类别。
   * 顺序很重要 —— 先 cert（证书错误常同时带 tls 字样），再 tls，再 dns/连接类。
   */
  _netCat(msg) {
    const raw = this._s(msg).trim();
    const m = raw.toLowerCase();
    if (!m) return { cat: "net", why: "网络异常（宿主持久化异常无文案）" };
    if (
      m.indexOf("certificate") >= 0 ||
      m.indexOf("cert_") >= 0 ||
      m.indexOf("x509") >= 0 ||
      m.indexOf("self signed") >= 0 ||
      m.indexOf("self-signed") >= 0 ||
      m.indexOf("invalid cert") >= 0 ||
      m.indexOf("unable to get local issuer") >= 0 ||
      m.indexOf("证书") >= 0
    ) {
      return { cat: "cert", why: "证书无效/不受信任（TLS 证书错误）：" + raw };
    }
    if (
      m.indexOf("handshake") >= 0 ||
      m.indexOf("tls") >= 0 ||
      m.indexOf("ssl") >= 0 ||
      m.indexOf("protocol_version") >= 0 ||
      m.indexOf("wrong version number") >= 0 ||
      m.indexOf("握手") >= 0
    ) {
      return { cat: "tls", why: "TLS 握手失败（可能被代理/中间盒改写）：" + raw };
    }
    if (
      m.indexOf("getaddrinfo") >= 0 ||
      m.indexOf("nodename") >= 0 ||
      m.indexOf("name or service not known") >= 0 ||
      m.indexOf("dns") >= 0 ||
      m.indexOf("域名解析") >= 0
    ) {
      return { cat: "dns", why: "DNS 解析失败（域名可能已失效）：" + raw };
    }
    if (m.indexOf("refused") >= 0 || m.indexOf("econnrefused") >= 0) {
      return { cat: "refused", why: "连接被拒绝（端口/服务不可用）：" + raw };
    }
    if (m.indexOf("reset") >= 0 || m.indexOf("broken pipe") >= 0 || m.indexOf("aborted") >= 0) {
      return { cat: "reset", why: "连接被重置（疑似被中断）：" + raw };
    }
    if (
      m.indexOf("timeout") >= 0 ||
      m.indexOf("timed out") >= 0 ||
      m.indexOf("etimedout") >= 0 ||
      m.indexOf("超时") >= 0
    ) {
      return { cat: "timeout", why: "请求超时（超时上限）：" + raw };
    }
    if (m.indexOf("tunnel") >= 0 || m.indexOf("proxy") >= 0 || m.indexOf("502") >= 0) {
      return { cat: "proxy", why: "代理/隧道失败：" + raw };
    }
    if (m.indexOf("unreachable") >= 0 || m.indexOf("no route") >= 0) {
      return { cat: "net", why: "网络不可达：" + raw };
    }
    return { cat: "net", why: "网络异常：" + raw };
  }

  /** HTTP 状态 → 失败类别 */
  _httpCat(status) {
    const s = this._num(status, 0);
    if (s === 404) return "http404";
    if (s === 410) return "http410";
    if (s === 429) return "http429";
    if (s >= 500) return "http5xx";
    if (s >= 400) return "http4xx";
    if (s >= 300) return "http3xx";
    return "net";
  }

  /** HTTP 状态 → 可读原因（404 特意点明「路径不存在」） */
  _httpWhy(status, cat) {
    const s = this._num(status, 0);
    if (cat === "http404") return "HTTP 404（接口路径不存在：该域只提供网页，或接口路径已变更）";
    if (cat === "http410") return "HTTP 410（接口已下线）";
    if (cat === "http429") return "HTTP 429（请求被限流，稍后重试）";
    if (cat === "http5xx") return "HTTP " + s + "（服务端错误）";
    if (cat === "http3xx") return "HTTP " + s + "（跳转未跟随到内容）";
    return "HTTP " + s;
  }

  /**
   * 生成并记录一条诊断：线路标识 + 请求类型/路径 + HTTP 状态 + 原因 + 响应摘要。
   * 摘要固定压成一行，日志与最终报错都靠它区分「网页」「拦截页」「空响应」「解密失败」。
   */
  _diag(line, method, path, status, text, why) {
    const name = line ? this._s(line.name) || this._s(line.host) : "未知线路";
    const snip = this._brief(text);
    let out = "[" + name + "] " + (method || "GET") + " " + this._s(path) + " → HTTP " + this._num(status, 0);
    out += " · " + (this._s(why) || "未知");
    if (snip) out += " · 摘要「" + snip + "」";
    this._log(out);
    return out;
  }

  /**
   * 把「HTTP 状态 + 响应形态 + 耗时」折算成排序权重（越小越好，-1 = 不可用）。
   *  · 200 + 可解析可解密的接口 JSON → 原始耗时（唯一「真正可用」）
   *  · 200 + HTML / 拦截页 / 停放页 / 广告页 / 空响应 / 解析失败 → -1
   *    （关键修正：以前给「耗时 + 800」会让只回网页的线路混进可用名单）
   *  · 401 / 403 + JSON → 耗时 + 1200（通，但匿名被拒，仍可兜底）
   *  · 401 / 403 + 盾/网页 → -1（永远不会给 JSON，选它等于白跑一趟）
   *  · 404 / 410 → -1（接口路径不存在，重试也不会变好）
   *  · 429 / 其它 4xx → 耗时 + 1500（通，但被限流或口径不符）
   *  · 0（网络异常 / 超时）/ 3xx / 5xx → -1
   */
  _probeWeight(status, kind, ms) {
    const cost = ms >= 0 ? ms : 0;
    if (!status) return -1;
    if (status >= 500) return -1;
    if (status === 200) return kind === "json" ? cost : -1;
    if (status === 401 || status === 403) {
      if (kind === "wall" || kind === "html" || kind === "park" || kind === "ad") return -1;
      return cost + 1200;
    }
    if (status === 404 || status === 410) return -1;
    if (status === 429) return cost + 1500;
    if (status >= 400 && status < 500) return cost + 1500;
    return -1;
  }

  /**
   * 探测单条线路：GET {host}{前缀}/setting?app_img_shunt=1（无需登录）。
   * 严格口径：HTTP 200 还不够，必须「解析出 JSON 信封 + data 能解密 + 是对象」才算可用；
   * 只回 200 HTML（网页 / CF 盾 / 停放待售页 / 广告跳转页）或 404 的线路一律判死，
   * 不再被误选为最优，也不会因为「它是唯一活着的」而被反复推上台。
   * @returns {{idx:number, weight:number}}
   */
  async _probeOne(line, idx) {
    const start = new Date().getTime();
    const time = Math.floor(start / 1000);
    const probePath = this._pathPrefix() + JM_PROBE_PATH;
    this._lineWhy[idx] = "";

    let res = null;
    try {
      res = await this._raceTimeout(
        Network.get(line.host + probePath, this._tokenHeaders(time)),
        JM_PROBE_TIMEOUT,
        line.name
      );
    } catch (e) {
      const info = this._netCat(this._s(e && e.message));
      this._lineWhy[idx] = info.why;
      this._diag(line, "GET", probePath, 0, "", info.why);
      return { idx: idx, weight: -1 };
    }

    const ms = Math.max(0, new Date().getTime() - start);
    const status = res && typeof res.status === "number" ? res.status : 0;
    const text = this._s(res && res.body);

    const seen = this._readEnv(text);
    let kind = seen.kind;
    let why = seen.why;

    // 200 但不是 JSON（HTML / 拦截页 / 空响应）时保持 seen 的判定，直接判死
    if (status === 200 && seen.ok) {
      const raw = this._s(this._field(seen.env, "data"));
      if (!raw) {
        kind = "nodata";
        why = "响应缺少 data 字段（接口口径不符）";
      } else {
        try {
          const setting = this._decrypt(raw, time);
          if (!this._obj(setting)) {
            kind = "decrypt";
            why = "解密结果不是对象";
          } else {
            kind = "json";
            why = "";
            // 顺带把图床域名带回来（只用第一条成功线路的结果）
            const host = this._clean(this._field(setting, "img_host"));
            if (host && !this._imgCdn) this._imgCdn = host.replace(/\/+$/, "");
          }
        } catch (e) {
          kind = "decrypt";
          why = "密文解密失败（" + (this._s(e && e.message) || "未知") + "）";
        }
      }
    } else if (status !== 200) {
      // 非 200 统一按 HTTP 层归因（404 明确写「路径不存在」，403 若带盾则写「被风控」）
      const hcat = this._httpCat(status);
      kind = hcat;
      why = this._httpWhy(status, hcat);
      if (status === 401 || status === 403) {
        if (seen.kind === "wall") why = "HTTP " + status + " + " + seen.why + "（被风控拦截）";
        else if (seen.kind === "html" || seen.kind === "park" || seen.kind === "ad") {
          why = "HTTP " + status + "（" + seen.why + "）";
        } else why = "HTTP " + status + "（匿名被拒，线路本身可达）";
      }
    }

    const weight = this._probeWeight(status, kind, ms);
    if (kind === "json") return { idx: idx, weight: weight };

    this._lineWhy[idx] = why;
    // 只有 200 才把响应体摘要带进日志（404/5xx 的报错页没有诊断价值）
    this._diag(line, "GET", probePath, status, status === 200 ? text : "", why);
    return { idx: idx, weight: weight };
  }

  /**
   * 并发测速所有候选线路（互不阻塞，谁先回谁算谁的）。
   * 关键：不等「最慢的那条」——首条可用线路回来后只再等 JM_PROBE_GRACE 毫秒就收口，
   * 后到的结果仍会补写 _lineMs，供下一次排序使用。
   */
  async _doProbe() {
    const lines = this._allLines();
    const total = lines.length;
    const weights = [];
    // 每轮测速重新记录诊断（上一轮的失败原因不带到下一轮）
    this._lineWhy = [];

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

      // 线路表在测速期间被改动（用户改了设置 / 发现新域名）→ 索引已错位，丢弃这批结果
      if (this._linesCache !== lines) {
        if (open) open();
        return;
      }

      this._lineMs = weights;
      // 成功 10 分钟；全部失败（退回原顺序）60 秒后重测
      this._probeUntil = new Date().getTime() + (best >= 0 ? JM_PROBE_KEEP : JM_PROBE_RETRY);

      if (best >= 0) {
        this._lineBest = best;
        this._lineFails[best] = 0;
        this._lineWhy[best] = "";
        this._saveLine(lines[best].id);
      } else if (total > 0) {
        // 一轮全灭也留痕：便于真机确认是「被墙」「只回网页」还是「密钥口径变了」
        this._log("测速全失败：" + this._whyLines(lines));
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
              graceTimer = setTimeout(publish, JM_PROBE_GRACE);
            } catch (e) {
              graceTimer = null;
            }
          }
        }
      }
      if (settled >= total) publish();
    };

    for (let i = 0; i < total; i++) {
      // _probeOne 内部已 catch 全部异常，这里再挂一个兜底，保证 settled 一定推进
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
   *  · 用户填了自定义入口 / 选了固定线路 → 尊重用户选择，测速只给兜底线路排序；
   *  · 缓存未过期（成功 10 分钟 / 全失败 60 秒）→ 零开销直接返回；
   *  · 已有记忆线路 → 后台测速预热，本次请求立刻用旧线路发出；
   *  · 冷启动（没有任何记忆）→ 等这次测速（内部有 grace 早收口）；
   *  · force = 手动重测 → 等测速结果。
   * @param {boolean} force 强制重测
   */
  async _ensureLine(force) {
    if (!this._lineRestored) {
      this._lineRestored = true;
      this._restoreLine();
    }

    // 注：发布页发现不在热路径上跑。它只在两处触发 ——
    //  ① 用户点「立即测速」（refreshLines）；② 整轮全挂后的自动重跑（_api 内）。
    //  这样既不会每屏多打两次网络请求，也不会和自动重跑抢同一份缓存。

    // 用户显式指定：自定义入口（或固定线路）直接作首选，绝不因测速而改写
    const prefIdx = this._preferIdx();
    if (prefIdx >= 0 && !force) {
      if (this._probeUntil === 0) this._startProbe(); // 静默预热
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

    // 缓存未过期 → 零开销
    if (!force && new Date().getTime() < this._probeUntil) return this._lineBest;

    if (this._probing) {
      // 已有测速在跑：冷启动时共享这次结果，已有记忆线路则不等待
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

  /** 手动触发重新测速 */
  /**
   * 手动触发重新选线（设置页的「立即测速」按钮）。
   * 先按开关补一次发布页候选（内置候选可能已整体失效），再全量测速。
   */
  async refreshLines() {
    if (this._setting("refreshDomains", true)) {
      try {
        await this._refreshBackupHosts(true);
      } catch (e) {
        /* 发布页失败不影响测速 */
      }
    }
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
   * 记录一次线路失败。
   *  · hard = true（网络异常 / 5xx / 返回非 JSON / 解密失败）：
   *      立刻把该线路权重置 -1（排序沉底，后续请求不再先撞它），
   *      若它正是当前最优线路，则同时作废测速缓存 → 下一次请求重新全量测速。
   *  · hard = false（可容忍的偶发错误）：连挂 2 次才作废缓存。
   */
  _noteLineFail(idx, hard) {
    if (idx < 0) return;
    const n = this._num(this._lineFails[idx], 0) + 1;
    this._lineFails[idx] = n;

    if (!hard) {
      if (idx === this._lineBest && n >= 2) {
        this._lineFails[idx] = 0;
        this._probeUntil = 0;
      }
      return;
    }

    this._lineMs[idx] = -1;
    if (idx === this._lineBest) {
      this._lineBest = -1;
      this._probeUntil = 0;
    }
  }

  /** 记忆最优线路（进程内存 + 宿主 KV；都不支持时静默降级） */
  _saveLine(id) {
    const v = this._s(id).trim();
    if (!v) return;
    JM_LINE_MEM = v;
    try {
      if (typeof this.saveData === "function") this.saveData("jm_line_best", v);
    } catch (e) {
      // 落盘失败不影响本次会话
    }
  }

  /** 恢复上次的最优线路：宿主 KV → 进程内存 → 无（0 开销） */
  _restoreLine() {
    let id = "";
    try {
      if (typeof this.loadData === "function") {
        id = this._s(this.loadData("jm_line_best")).trim();
      }
    } catch (e) {
      id = "";
    }
    if (!id) id = this._s(JM_LINE_MEM).trim();
    if (!id) return;

    const lines = this._allLines();
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].id === id) {
        this._lineBest = i;
        return;
      }
    }
  }

  /* ================================================================
   * 加密 / 请求
   * ================================================================ */

  /** 校验宿主是否提供解密所需的 Convert 能力（缺失时给出可读错误） */
  _cryptoCheck() {
    let isObj = false;
    try {
      isObj = typeof Convert === "object" && Convert !== null;
    } catch (e) {
      isObj = false;
    }
    if (!isObj) {
      throw new Error(
        "禁漫天堂：当前 Venera 未提供 Convert（接口响应需 AES 解密），请升级到 1.16.0 及以上"
      );
    }
    const need = ["md5", "hexEncode", "encodeUtf8", "decodeBase64", "decryptAesEcb", "decodeUtf8"];
    for (let i = 0; i < need.length; i++) {
      let has = false;
      try {
        has = typeof Convert[need[i]] === "function";
      } catch (e) {
        has = false;
      }
      if (!has) {
        throw new Error(
          "禁漫天堂：当前 Venera 缺少 Convert." + need[i] + "，无法解析接口响应（需 1.16.0 及以上）"
        );
      }
    }
  }

  /** md5 → 小写 hex 字符串 */
  _md5Hex(s) {
    this._cryptoCheck();
    return this._s(Convert.hexEncode(Convert.md5(Convert.encodeUtf8(this._s(s))))).toLowerCase();
  }

  /**
   * 请求头：APP 协议两个 token 头 + webview 原点。
   * accept 明确声明 JSON 预期（不是 * / *）：部分反代看到纯通配 Accept 会回网页；
   * 但真被风控的节点会无视 Accept 直接吐 CF 验证页，那种只能换域。
   * 注意 X-Requested-With 必须保留 —— 站点靠它切换「加密 JSON / 网页 HTML」。
   */
  _tokenHeaders(time) {
    const token = this._md5Hex(String(time) + JM_APP_TOKEN_SALT);
    return {
      "user-agent": JM_UA,
      accept: "application/json, text/plain, */*",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      origin: "https://localhost",
      referer: "https://localhost/",
      "x-requested-with": JM_APP_PKG,
      authorization: "Bearer",
      token: token,
      tokenparam: String(time) + "," + JM_APP_VERSION
    };
  }

  /**
   * 是否需要换线路：网络异常（status 0）/ 5xx。
   * 3xx 不在这里判死 —— 宿主通常已自动跟随，真返回跳转页时会落到「非 JSON」分支。
   */
  _lineDead(status) {
    if (!status) return true;
    return status >= 500;
  }

  /**
   * 解密 data 段：base64 → AES-256-ECB（key = utf8(hex(md5(time + 盐)))）→ JSON。
   * 明文首尾可能带填充杂字符，取第一个 { / [ 到最后一个 } / ] 的子串。
   */
  _decrypt(raw, time) {
    this._cryptoCheck();
    const keyHex = this._md5Hex(String(time) + JM_AES_SALT);
    const plain = this._s(
      Convert.decodeUtf8(
        Convert.decryptAesEcb(Convert.decodeBase64(this._s(raw)), Convert.encodeUtf8(keyHex))
      )
    );
    if (!plain) throw new Error("解密结果为空");

    let start = 0;
    while (start < plain.length && plain.charAt(start) !== "{" && plain.charAt(start) !== "[") {
      start++;
    }
    let end = plain.length - 1;
    while (end > start && plain.charAt(end) !== "}" && plain.charAt(end) !== "]") {
      end--;
    }
    const body = plain.slice(start, end + 1);
    if (!body) throw new Error("解密结果不是 JSON");
    try {
      return JSON.parse(body);
    } catch (e) {
      // 解出乱码：通常是密钥口径不符（APP 版本号 / 包名被服务端收紧），而非「返回了网页」
      throw new Error("解密后内容不是 JSON（密钥口径可能已变更）");
    }
  }

  /** 各线路本轮失败原因压成一行（测速全灭时写日志用） */
  _whyLines(lines) {
    const list = lines && typeof lines.length === "number" ? lines : [];
    const shown = list.length > 6 ? 6 : list.length;
    const rows = [];
    for (let i = 0; i < shown; i++) {
      rows.push((this._s(list[i].name) || this._s(list[i].host)) + "=" + (this._s(this._lineWhy[i]) || "未知"));
    }
    if (list.length > shown) rows.push("另 " + (list.length - shown) + " 条略");
    return rows.join("；");
  }

  /**
   * 汇总报错：先给「归因统计」，再给「逐条明细」，最后按主因给一条处置建议。
   * 这样「证书无效 / 404 / 200-HTML / 超时 / 解密失败」在同一行里就能数清楚，
   * 不会全部笼统落成「接口异常」。
   */
  _failMsg(path, fails) {
    const list = fails && typeof fails.length === "number" ? fails : [];
    const shown = list.length > 6 ? 6 : list.length;
    const rows = [];
    for (let i = 0; i < shown; i++) {
      const f = list[i] || {};
      const line = f.line || {};
      const name = this._s(line.name) || this._s(line.host) || "线路";
      rows.push(name + "：" + (this._s(f.why) || "未知"));
    }

    // 归因统计：按类别计数（保持首次出现顺序，便于阅读）
    const order = [];
    const count = [];
    for (let i = 0; i < list.length; i++) {
      const cat = this._s((list[i] || {}).cat) || "unknown";
      let hit = -1;
      for (let k = 0; k < order.length; k++) {
        if (order[k] === cat) {
          hit = k;
          break;
        }
      }
      if (hit < 0) {
        order.push(cat);
        count.push(1);
      } else {
        count[hit]++;
      }
    }
    const stats = [];
    let topCat = "";
    let topN = 0;
    for (let i = 0; i < order.length; i++) {
      stats.push(this._catName(order[i]) + " " + count[i] + " 条");
      if (count[i] > topN) {
        topN = count[i];
        topCat = order[i];
      }
    }

    let msg = "禁漫天堂：所有线路均不可用（" + this._s(path) + "，已尝试 " + list.length + " 条）";
    if (stats.length) msg += "。归因：" + stats.join(" / ");
    if (rows.length) msg += "。明细：" + rows.join("；") + (list.length > shown ? "；另 " + (list.length - shown) + " 条略" : "");
    msg += "。";

    const base = this._customBase();
    if (base) {
      msg += "当前在用自定义入口 " + base + "，请确认该地址可访问、是否需要代理或路径前缀；";
    }
    msg += "下次请求会自动重新全量测速选线。";

    // 处置建议按「占比最大的那一类」给，避免全是超时的时候还在提示「换镜像」
    if (topCat === "park" || topCat === "ad" || topCat === "http404") {
      msg +=
        "主因是该域没有 APP 接口（停放页/广告页/404）：内置候选已失效，" +
        "请从发布页更新候选域名，或在设置里把自定义入口指向真正提供 JSON 接口的镜像/反代。";
    } else if (topCat === "cert" || topCat === "tls" || topCat === "proxy") {
      msg +=
        "主因是 TLS/证书/代理层：多见于本机代理或中间盒改写 https，" +
        "可先关闭代理直连，或在设置里固定一条线路再试。";
    } else if (topCat === "wall") {
      msg +=
        "主因是被 Cloudflare / 风控挑战：当前出口 IP 过不了验证，" +
        "需在能通过验证的网络下使用，或配置可用的镜像/反代入口。";
    } else if (topCat === "decrypt") {
      msg +=
        "主因是密文解不开：接口已能连通，但密钥口径变了（APP 包名/版本号被服务端收紧），" +
        "需抓包核对 x-requested-with 与 tokenparam 后再改常量。";
    } else if (topCat === "dns" || topCat === "refused" || topCat === "reset" || topCat === "net" || topCat === "timeout") {
      msg += "主因是网络不可达/超时：请先确认本机网络与代理能否到达该站，必要时更换 DNS 或出口。";
    } else if (topCat === "html" || topCat === "empty") {
      msg += "主因是该域只回网页/空响应：请改用镜像域，或在设置里指定可用入口。";
    }
    return msg;
  }

  /**
   * 统一请求：自带 token 头、线路回退、响应体检、解密、错误码归一。
   *
   * 容错约定：
   *   · 单条线路有 6s 超时 + 整轮 15s 预算：某条线路 TLS 握手卡住时，
   *     不会把整屏数据拖到几十秒（这正是「流程被单条线路阻塞」的根因）；
   *   · HTTP 200 但响应体不是 JSON（网页 / CF 盾 / 停放待售页 / 广告跳转页 / 空响应 /
   *     半截 JSON）→ 记诊断，该线路降权 + 清缓存，立刻换下一条；
   *   · HTTP 404/410 → 直接归为「接口路径不存在」，同轮不再重试该线路；
   *   · 解密失败 → 同样换线（与「返回网页」分开标注，便于判断是域名还是密钥口径问题）；
   *   · 401 / 403 + JSON → 账号态问题，直接抛可读错误，不换线空转；
   *   · 全部线路失败 → 汇总归因，清空线路标记，并在必要时从发布页补充候选后重跑一轮。
   * @param {string} path 接口路径（不含前缀）
   * @param {boolean} retried 是否已是「发布页补充候选后」的重跑，避免递归
   * @returns {Promise<object|Array>} 解密后的 JSON
   */
  async _api(path, retried) {
    const p = this._s(path);
    if (!p) throw new Error("禁漫天堂：接口路径为空");

    // 首次请求 / 缓存过期 / 连续失败后：并发测速选优（命中缓存时零开销）
    await this._ensureLine(false);

    const lines = this._allLines();
    const order = this._lineOrder();
    const req = this._pathPrefix() + p;
    // 本轮各线路的失败原因（最后汇总），不再只留「最后一条」的模糊错误
    const fails = [];
    const startedAt = new Date().getTime();
    let tried = 0;

    for (let n = 0; n < order.length; n++) {
      // 整轮预算：条目多、又都卡在 TLS 上时，宁可提前收手也不要让用户干等
      if (n > 0 && new Date().getTime() - startedAt > JM_API_BUDGET) break;
      tried = n + 1;

      const idx = order[n];
      const line = lines[idx];
      // 时间戳必须与解密 key 完全一致，因此「每次线路尝试」取一次
      const time = Math.floor(new Date().getTime() / 1000);
      // 放在 try 之外：Convert 缺失属于环境问题，应直接抛出而不是当成线路故障
      const headers = this._tokenHeaders(time);

      let res = null;
      try {
        res = await this._raceTimeout(
          Network.get(line.host + req, headers),
          JM_API_TIMEOUT,
          line.name
        );
      } catch (e) {
        const info = this._netCat(this._s(e && e.message));
        fails.push({ line: line, cat: info.cat, why: info.why });
        this._diag(line, "GET", req, 0, "", info.why);
        this._noteLineFail(idx, true);
        continue;
      }

      const status = res && typeof res.status === "number" ? res.status : 0;
      if (this._lineDead(status)) {
        const cat = status ? this._httpCat(status) : "net";
        const why = status ? this._httpWhy(status, cat) : "无 HTTP 状态（连接被拦截/未返回）";
        fails.push({ line: line, cat: cat, why: why });
        this._noteLineFail(idx, true);
        continue;
      }

      const text = this._s(res && res.body);
      // ① 先做轻量预处理 + 形态校验，只有确认是 JSON 才 parse
      const seen = this._readEnv(text);

      // ② 401 / 403：回的是盾/网页/停放页 → 线路问题（换线）；
      //    回的是 JSON 或空体 → 账号态问题，直接抛可读错误，不换线空转
      if (status === 401 || status === 403) {
        if (!seen.ok && seen.kind !== "empty" && seen.kind !== "text") {
          const why = "HTTP " + status + " 且" + seen.why + "（疑似风控拦截）";
          fails.push({ line: line, cat: seen.kind, why: why });
          this._diag(line, "GET", req, status, text, why);
          this._noteLineFail(idx, true);
          continue;
        }
        const env = seen.env;
        const msg =
          this._clean(this._field(env, "errorMsg")) ||
          this._clean(this._field(env, "msg")) ||
          this._clean(this._field(env, "error"));
        let logged = false;
        try {
          logged = !!this.isLogged;
        } catch (e) {
          logged = false;
        }
        if (msg && msg.indexOf("登入") >= 0 && logged) throw new Error("Login expired");
        throw new Error(
          "禁漫天堂：该接口需要登录（HTTP " +
            status +
            (msg ? "，" + msg : "") +
            "）。请在源详情页的「账号」里登录后重试"
        );
      }

      // ③ 其它 4xx（404/410/429 等）：HTTP 层就说清楚了，不必再看响应体
      if (status >= 400 && status < 500) {
        const cat = this._httpCat(status);
        let why = this._httpWhy(status, cat);
        if (!seen.ok && (seen.kind === "html" || seen.kind === "wall" || seen.kind === "park")) {
          why += "，响应体是 HTML 网页";
        }
        fails.push({ line: line, cat: cat, why: why });
        this._diag(line, "GET", req, status, text, why);
        this._noteLineFail(idx, true);
        continue;
      }

      // ④ 200 但给的不是接口 JSON（网页 / 拦截页 / 停放页 / 广告页 / 空响应 / 半截 JSON）
      if (!seen.ok) {
        const why = seen.why;
        fails.push({ line: line, cat: seen.kind, why: why });
        this._diag(line, "GET", req, status, text, why);
        this._noteLineFail(idx, true);
        continue;
      }

      const env = seen.env;
      const raw = this._s(this._field(env, "data"));
      if (!raw) {
        // 信封里若有 errorMsg，说明是业务报错（作品不存在 / 权限不足），不该靠换线解决
        const biz =
          this._clean(this._field(env, "errorMsg")) ||
          this._clean(this._field(env, "msg")) ||
          this._clean(this._field(env, "error"));
        if (biz) throw new Error("禁漫天堂：" + biz);
        const why = "响应缺少 data 字段（接口口径不符）";
        fails.push({ line: line, cat: "nodata", why: why });
        this._diag(line, "GET", req, status, text, why);
        this._noteLineFail(idx, true);
        continue;
      }

      let data = null;
      try {
        data = this._decrypt(raw, time);
      } catch (e) {
        const why = "密文解密失败（" + (this._s(e && e.message) || "未知") + "）";
        fails.push({ line: line, cat: "decrypt", why: why });
        this._diag(line, "GET", req, status, "", why);
        this._noteLineFail(idx, true);
        continue;
      }
      if (data === null || data === undefined) {
        const why = "解密结果为空";
        fails.push({ line: line, cat: "decrypt", why: why });
        this._noteLineFail(idx, true);
        continue;
      }

      this._lastHost = line.host;
      this._lineFails[idx] = 0;
      this._failStreak = 0;
      this._lineWhy[idx] = "";
      // 实测能跑通的线路就是当前最优：晋升为首选并记忆，避免每次都先撞一次墙
      if (idx !== this._lineBest) {
        this._lineBest = idx;
        this._saveLine(line.id);
      }
      return data;
    }

    if (tried < order.length) {
      fails.push({
        line: { name: "其余 " + (order.length - tried) + " 条" },
        cat: "budget",
        why: "本轮耗时预算用尽，未再尝试"
      });
    }

    // 整轮全挂：清空所有线路标记（含失效的权重缓存），下一次请求强制重新全量测速，
    // 不会死锁在「上一次的好线路」上反复撞墙。
    this._failStreak = this._num(this._failStreak, 0) + 1;
    this._probeUntil = 0;
    this._lineMs = [];
    this._lineFails = [];
    this._lineBest = -1;

    // 自愈：内置候选全灭时，从发布页补一轮候选域名再重跑（每次请求最多一次、60 秒冷却）
    if (!retried && this._setting("refreshDomains", true)) {
      const cost = new Date().getTime() - startedAt;
      if (cost < 5000 && new Date().getTime() >= this._discUntil) {
        const before = this._backupHosts().length;
        try {
          await this._refreshBackupHosts(true);
        } catch (e) {
          /* 发布页失败不影响报错 */
        }
        if (this._backupHosts().length > before) return await this._api(p, true);
      }
    }

    throw new Error(this._failMsg(req, fails));
  }

  /** 取对象型响应 */
  async _getObj(path, label) {
    const data = await this._api(path);
    const obj = this._obj(data);
    if (!obj) throw new Error("禁漫天堂：" + label + " 返回结构异常（期望对象）");
    return obj;
  }

  /** POST 表单（仅登录使用）：与 GET 相同的超时、前缀、响应体检与线路降权口径 */
  async _apiPost(path, body) {
    const p = this._s(path);
    if (!p) throw new Error("禁漫天堂：接口路径为空");

    await this._ensureLine(false);
    const lines = this._allLines();
    const order = this._lineOrder();
    const req = this._pathPrefix() + p;
    const fails = [];
    const startedAt = new Date().getTime();

    for (let n = 0; n < order.length; n++) {
      if (n > 0 && new Date().getTime() - startedAt > JM_API_BUDGET) break;

      const idx = order[n];
      const line = lines[idx];
      const time = Math.floor(new Date().getTime() / 1000);
      const headers = this._tokenHeaders(time);
      headers["content-type"] = "application/x-www-form-urlencoded";

      let res = null;
      try {
        res = await this._raceTimeout(
          Network.post(line.host + req, headers, this._s(body)),
          JM_API_TIMEOUT,
          line.name
        );
      } catch (e) {
        const info = this._netCat(this._s(e && e.message));
        fails.push({ line: line, cat: info.cat, why: info.why });
        this._diag(line, "POST", req, 0, "", info.why);
        this._noteLineFail(idx, true);
        continue;
      }

      const status = res && typeof res.status === "number" ? res.status : 0;
      if (this._lineDead(status)) {
        const cat = status ? this._httpCat(status) : "net";
        const why = status ? this._httpWhy(status, cat) : "无 HTTP 状态（连接被拦截/未返回）";
        fails.push({ line: line, cat: cat, why: why });
        this._noteLineFail(idx, true);
        continue;
      }

      const text = this._s(res && res.body);
      const seen = this._readEnv(text);

      // 4xx（404/410/403 等）：HTTP 层定性，不再解析响应体
      if (status >= 400 && status < 500) {
        const cat = this._httpCat(status);
        let why = this._httpWhy(status, cat);
        if (!seen.ok && (seen.kind === "html" || seen.kind === "wall" || seen.kind === "park")) {
          why += "，响应体是 HTML 网页";
        }
        fails.push({ line: line, cat: cat, why: why });
        this._diag(line, "POST", req, status, text, why);
        this._noteLineFail(idx, true);
        continue;
      }

      if (!seen.ok) {
        const why = seen.why;
        fails.push({ line: line, cat: seen.kind, why: why });
        this._diag(line, "POST", req, status, text, why);
        this._noteLineFail(idx, true);
        continue;
      }

      const env = seen.env;
      const raw = this._s(this._field(env, "data"));
      if (!raw) {
        // 登录失败通常没有 data，而是 errorMsg / msg —— 属业务报错，不换线
        const msg =
          this._clean(this._field(env, "errorMsg")) ||
          this._clean(this._field(env, "msg")) ||
          ("HTTP " + status);
        throw new Error("禁漫天堂：登录失败（" + msg + "）");
      }

      try {
        const data = this._decrypt(raw, time);
        this._lastHost = line.host;
        this._lineFails[idx] = 0;
        this._lineWhy[idx] = "";
        return data;
      } catch (e) {
        const why = "密文解密失败（" + (this._s(e && e.message) || "未知") + "）";
        fails.push({ line: line, cat: "decrypt", why: why });
        this._diag(line, "POST", req, status, "", why);
        this._noteLineFail(idx, true);
        continue;
      }
    }

    throw new Error("禁漫天堂：登录请求全部线路失败。" + this._failMsg(req, fails));
  }

  /* ================================================================
   * 数据 → Comic / ComicDetails
   * ================================================================ */

  /** 图床基地址：自定义 > /setting 取回 > 内置兜底 */
  _imgBase() {
    const custom = this._normBase(this._setting("imgBase", ""));
    if (custom) return custom;
    const cdn = this._s(this._imgCdn).trim();
    if (cdn) return cdn.replace(/\/+$/, "");
    return JM_DEFAULT_IMG;
  }

  /** 封面地址（站点固定规则：{图床}/media/albums/{id}_3x4.jpg） */
  _coverUrl(id) {
    return this._imgBase() + "/media/albums/" + this._s(id) + "_3x4.jpg";
  }

  /**
   * 图片请求头：对齐 APP webview。
   * Referer 默认带上（防盗链兼容），可在设置里关掉；Accept 只声明图片类型，
   * 不带接口用的 token / accept —— 图床与接口域可能不是同一套校验。
   */
  _imgHeaders() {
    const h = {
      "user-agent": JM_UA,
      accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8"
    };
    if (this._setting("imgReferer", true)) h.referer = "https://localhost/";
    return h;
  }

  /** 时间戳（秒）→ YYYY-MM-DD */
  _dateOf(sec) {
    const n = this._num(sec, 0);
    if (!n) return "";
    const d = new Date(n * 1000);
    const t = d.getTime();
    if (isNaN(t)) return "";
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return (
      d.getFullYear() +
      "-" +
      (m < 10 ? "0" + m : String(m)) +
      "-" +
      (day < 10 ? "0" + day : String(day))
    );
  }

  /** 作者字段：多为数组，个别接口给字符串 */
  _authorOf(obj) {
    const joined = this._joinList(this._arr(this._field(obj, "author")));
    if (joined) return joined;
    return this._clean(this._field(obj, "author"));
  }

  /** 排序值白名单归一：兼容 "mr" / "mr-最近" / "o=mr" 三种形态 */
  _orderOf(v, def) {
    let s = this._s(v).trim();
    if (!s) return def;
    const eq = s.indexOf("=");
    if (eq >= 0) s = s.slice(eq + 1).trim();
    const dash = s.indexOf("-");
    if (dash > 0) s = s.slice(0, dash).trim();
    for (let i = 0; i < JM_ORDERS.length; i++) {
      if (JM_ORDERS[i] === s) return s;
    }
    return def;
  }

  /** 取选项目的第一段值：options 可能是 null / 字符串 / 数组 / 桥接 List */
  _firstOption(options, def) {
    if (!options) return def;
    if (typeof options === "string") {
      return this._orderOf(options, def);
    }
    const list = this._arr(options);
    for (let i = 0; i < list.length; i++) {
      const s = this._s(list[i]).trim();
      if (!s) continue;
      const v = this._orderOf(s, "");
      if (v) return v;
    }
    return def;
  }

  /** 列表条目 → Comic（分类 / 搜索 / 榜单 / 推荐共用一套） */
  _comicFrom(item) {
    const c = this._obj(item);
    if (!c) return null;
    const id = this._s(this._field(c, "id")).trim();
    if (!id) return null;
    const title = this._clean(this._field(c, "name")) || this._clean(this._field(c, "title"));
    if (!title) return null;

    const tags = [];
    const cat = this._obj(this._field(c, "category"));
    const catSub = this._obj(this._field(c, "category_sub"));
    const t1 = this._clean(this._field(cat, "title"));
    const t2 = this._clean(this._field(catSub, "title"));
    if (t1) tags.push(t1);
    if (t2 && tags.indexOf(t2) < 0) tags.push(t2);

    return new Comic({
      id: id,
      title: title,
      subTitle: this._authorOf(c),
      cover: this._coverUrl(id),
      tags: tags,
      description: this._clean(this._field(c, "description"))
    });
  }

  /**
   * 分类 / 榜单列表：GET /categories/filter?o=<排序>&c=<分类>&page=N
   * c=0 表示不限分类；total 为总条数，每页固定 80 条（待实测）。
   */
  async _filter(order, cat, page) {
    const o = this._orderOf(order, "mr");
    const c = this._s(cat).trim() || "0";
    const p = Math.max(1, this._num(page, 1));
    const data = await this._getObj(
      "/categories/filter?o=" + encodeURIComponent(o) + "&c=" + encodeURIComponent(c) + "&page=" + p,
      "分类列表"
    );

    const comics = this._collect(this._arr(this._field(data, "content")), (e) => this._comicFrom(e));
    const total = this._num(this._field(data, "total"), 0);
    let maxPage = total > 0 ? Math.ceil(total / JM_PAGE_SIZE) : 1;
    if (maxPage < p) maxPage = p;
    return { comics: comics, maxPage: maxPage };
  }

  /* ================================================================
   * 探索页（3 栏，标题统一「禁漫天堂·」前缀）
   * ================================================================ */

  explore = [
    {
      // 最近更新：/categories/filter?o=mr
      title: "禁漫天堂·最近更新",
      type: "multiPageComicList",
      load: async (page) => await this._filter("mr", "0", page)
    },
    {
      // 总排行：/categories/filter?o=mv
      title: "禁漫天堂·总排行",
      type: "multiPageComicList",
      load: async (page) => await this._filter("mv", "0", page)
    },
    {
      // 最多喜欢：/categories/filter?o=tf
      title: "禁漫天堂·最多喜欢",
      type: "multiPageComicList",
      load: async (page) => await this._filter("tf", "0", page)
    }
  ];

  /* ================================================================
   * 分类页
   * —— 只列「作品类型」这一层（站点真正的内容分类），
   *    更细的主题标签走搜索，避免把上百个标签铺成一级分类。
   * ================================================================ */

  category = {
    title: "禁漫天堂",
    enableRankingPage: true,
    parts: [
      {
        name: "类型",
        type: "fixed",
        categories: [
          { label: "全部", target: { page: "category", attributes: { category: "全部", param: "" } } },
          { label: "同人", target: { page: "category", attributes: { category: "同人", param: "doujin" } } },
          { label: "单本", target: { page: "category", attributes: { category: "单本", param: "single" } } },
          { label: "短篇", target: { page: "category", attributes: { category: "短篇", param: "short" } } },
          { label: "韩漫", target: { page: "category", attributes: { category: "韩漫", param: "hanman" } } },
          { label: "美漫", target: { page: "category", attributes: { category: "美漫", param: "meiman" } } },
          { label: "Cosplay", target: { page: "category", attributes: { category: "Cosplay", param: "another_cosplay" } } },
          { label: "3D", target: { page: "category", attributes: { category: "3D", param: "3D" } } },
          { label: "其他类", target: { page: "category", attributes: { category: "其他类", param: "another" } } }
        ]
      }
    ]
  };

  categoryComics = {
    optionList: [
      {
        label: "排序",
        options: [
          "mr-最近更新",
          "mv-总排行",
          "mv_m-月排行",
          "mv_w-周排行",
          "mv_t-日排行",
          "mp-最多图片",
          "tf-最多喜欢"
        ]
      }
    ],

    /**
     * @param {string} category 分类名（本源只用 param）
     * @param {string|null} param 形如 "doujin"，空 = 全部
     * @param {string[]|null} options 排序选中值
     * @param {number} page 1 起
     */
    load: async (category, param, options, page) => {
      const c = this._s(param).trim() || "0";
      const o = this._orderOf(this._firstOption(options, "mr"), "mr");
      return await this._filter(o, c, page);
    },

    ranking: {
      options: ["mv-总排行", "mv_m-月排行", "mv_w-周排行", "mv_t-日排行"],
      load: async (option, page) => {
        const o = this._orderOf(option, "mv");
        return await this._filter(o, "0", page);
      }
    }
  };

  /* ================================================================
   * 搜索：GET /search?search_query=<编码>&o=<排序>[&page=N]
   * ================================================================ */

  search = {
    optionList: [
      {
        label: "排序",
        options: [
          "mr-最近更新",
          "mv-总排行",
          "mv_m-月排行",
          "mv_w-周排行",
          "mv_t-日排行",
          "mp-最多图片",
          "tf-最多喜欢"
        ]
      }
    ],

    load: async (keyword, options, page) => {
      const kw = this._s(keyword).trim();
      if (!kw) return { comics: [], maxPage: 1 };

      const o = this._orderOf(this._firstOption(options, "mr"), "mr");
      const p = Math.max(1, this._num(page, 1));
      // 站点把空格当 "+" 处理，其它字符走 encodeURIComponent
      let url =
        "/search?search_query=" +
        encodeURIComponent(kw).replace(/%20/g, "+") +
        "&o=" +
        encodeURIComponent(o);
      if (p > 1) url += "&page=" + p;

      const data = await this._getObj(url, "搜索结果");
      const comics = this._collect(this._arr(this._field(data, "content")), (e) => this._comicFrom(e));
      const total = this._num(this._field(data, "total"), 0);
      let maxPage = total > 0 ? Math.ceil(total / JM_PAGE_SIZE) : 1;
      if (maxPage < p) maxPage = p;
      return { comics: comics, maxPage: maxPage };
    }
  };

  /* ================================================================
   * 详情 / 章节 / 图片
   * ================================================================ */

  comic = {
    idMatch: "^(\\d+|jm\\d+)$",

    link: {
      domains: [
        "18comic.vip",
        "www.18comic.vip",
        "18comic.org",
        "jmcomic.me",
        "jmcomic1.me",
        "www.cdnsha.org",
        "www.cdntwice.org",
        "www.cdnaspa.cc",
        "www.cdnntr.cc"
      ],

      /** /album/123 · /album?id=123 · 任意带 id= 的详情链接 → 作品 id（章节链接返回 null） */
      linkToId: (url) => {
        const s = this._s(url);
        if (!s) return null;
        if (/\/chapter[/?]/i.test(s) || /[?&]cid=\d+/i.test(s)) return null;
        const m =
          s.match(/\/album\/(\d+)/i) ||
          s.match(/\/comic\/(\d+)/i) ||
          s.match(/[?&](?:id|aid)=(\d+)/i);
        return m && m[1] ? m[1] : null;
      }
    },

    /**
     * 详情：GET /album?id=<aid>
     * 返回字段：name / description / author[] / works[] / actors[] / tags[] /
     *          series[{id,sort,name}] / related_list[] / addtime / likes / total_views
     * 章节：series 按 sort 升序 = 旧 → 新（站点本身不保证顺序，本源显式排序）
     */
    loadInfo: async (id) => {
      let aid = this._s(id).trim();
      if (aid.indexOf("jm") === 0) aid = aid.slice(2);
      if (!/^\d+$/.test(aid)) throw new Error("禁漫天堂：作品 ID 非法：" + this._s(id));

      const data = await this._getObj("/album?id=" + aid, "作品详情");
      const title = this._clean(this._field(data, "name"));
      if (!title) {
        throw new Error("禁漫天堂：详情接口未返回作品名（ID " + aid + "），站点结构可能已变更");
      }

      const author = this._authorOf(data);
      const views = this._clean(this._field(data, "total_views"));

      // ---- 标签分组
      const tags = {};
      const authors = this._strList(this._arr(this._field(data, "author")));
      if (authors.length) tags["作者"] = authors;
      const works = this._strList(this._arr(this._field(data, "works")));
      if (works.length) tags["作品"] = works;
      const actors = this._strList(this._arr(this._field(data, "actors")));
      if (actors.length) tags["角色"] = actors;
      const tagNames = this._strList(this._arr(this._field(data, "tags")));
      if (tagNames.length) tags["标签"] = tagNames;
      if (views) tags["观看"] = [views];

      // ---- 章节：显式按 sort 升序，缺失 sort 时保持接口原顺序
      const series = this._arr(this._field(data, "series"));
      const items = [];
      for (let i = 0; i < series.length; i++) {
        const e = this._obj(series[i]);
        if (!e) continue;
        const eid = this._s(this._field(e, "id")).trim();
        if (!eid) continue;
        const sort = this._num(this._field(e, "sort"), items.length + 1);
        items.push({ id: eid, sort: sort, name: this._clean(this._field(e, "name")) });
      }
      items.sort((a, b) => (a.sort === b.sort ? 0 : a.sort < b.sort ? -1 : 1));

      // 纯数字 key 会被 JS 对象按数值升序枚举，加 "c_" 前缀锁序，loadEp 里再剥掉
      const chapters = {};
      for (let i = 0; i < items.length; i++) {
        const nm = items[i].name || "第" + (i + 1) + "話";
        chapters[JM_EP_PREFIX + items[i].id] = nm;
      }
      // 单话作品：series 为空，用作品 id 当章节 id
      if (!items.length) chapters[JM_EP_PREFIX + aid] = "第1話";

      // ---- 相关推荐
      const recommend = [];
      const related = this._arr(this._field(data, "related_list"));
      for (let i = 0; i < related.length && recommend.length < 12; i++) {
        const c = this._comicFrom(related[i]);
        if (c) recommend.push(c);
      }

      return new ComicDetails({
        title: title,
        subTitle: this._join([author, views ? "观看 " + views : ""], " · "),
        cover: this._coverUrl(aid),
        tags: tags,
        chapters: chapters,
        description: this._clean(this._field(data, "description")),
        updateTime: this._dateOf(this._field(data, "addtime")),
        likesCount: this._num(this._field(data, "likes"), 0),
        recommend: recommend,
        url: this.baseUrl + "/album/" + aid
      });
    },

    /**
     * 章节图片：GET /chapter?id=<epId>
     * 返回 { images: ["00001.webp", ...] }，按数组顺序拼成图床直链。
     */
    loadEp: async (comicId, epId) => {
      let eid = this._s(epId).trim();
      if (eid.indexOf(JM_EP_PREFIX) === 0) eid = eid.slice(JM_EP_PREFIX.length);
      if (!/^\d+$/.test(eid)) return { images: [] };

      const data = await this._getObj("/chapter?id=" + eid, "章节图片");
      const names = this._arr(this._field(data, "images"));
      const base = this._imgBase();
      const images = [];
      for (let i = 0; i < names.length; i++) {
        const n = this._s(names[i]).trim();
        if (!n) continue;
        // 个别镜像会直接给出完整 URL，此时原样使用
        const url = /^https?:\/\//i.test(n) ? n : base + "/media/photos/" + eid + "/" + n;
        if (images.indexOf(url) < 0) images.push(url);
      }
      if (!images.length) {
        throw new Error("禁漫天堂：该章节没有返回图片（epId " + eid + "）");
      }
      return { images: images };
    },

    /**
     * 正文图片：按 epId 判定是否需要「切片还原」。
     * 返回 { url, headers, modifyImage? }，不需要还原时不带 modifyImage。
     */
    onImageLoad: (url, comicId, epId) => {
      const out = { url: url, headers: this._imgHeaders() };
      let eid = this._s(epId).trim();
      if (eid.indexOf(JM_EP_PREFIX) === 0) eid = eid.slice(JM_EP_PREFIX.length);

      const num = this._scrambleNum(eid, this._pictureName(url));
      // gif 为动图，切块还原会破坏动画，直接跳过
      if (num > 1 && !/\.gif(\?|$)/i.test(this._s(url))) {
        out.modifyImage = this._modifyImageCode(num);
      }
      return out;
    },

    /** 封面 / 缩略图：不参与打乱，只补请求头 */
    onThumbnailLoad: (url) => ({
      url: url,
      headers: this._imgHeaders()
    }),

    /** 标签点击统一走站内搜索（同时给 text / keyword 两个键，适配不同版本取值） */
    onClickTag: (namespace, tag) => {
      const t = this._s(tag).trim();
      if (!t) return null;
      return { page: "search", attributes: { text: t, keyword: t } };
    }
  };

  /* ================================================================
   * 图片打乱还原
   * ================================================================ */

  /** 取文件名（不含目录与扩展名），打乱算法以「epId + 文件名」为哈希输入 */
  _pictureName(url) {
    let s = this._s(url);
    const q = s.indexOf("?");
    if (q >= 0) s = s.slice(0, q);
    const f = s.indexOf("#");
    if (f >= 0) s = s.slice(0, f);
    const slash = s.lastIndexOf("/");
    const name = slash >= 0 ? s.slice(slash + 1) : s;
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(0, dot) : name;
  }

  /**
   * 计算切块数（0 / 1 = 不处理）。
   * 阈值与取模均取自现网 Venera 实现，属站点公开协议：
   *   epId < 220980 → 0；< 268850 → 10；> 421926 → %8；其它 → %10。
   */
  _scrambleNum(epId, name) {
    const id = this._num(epId, 0);
    if (!id || id < JM_SCRAMBLE_ID) return 0;
    if (id < 268850) return 10;

    let hash = "";
    try {
      hash = this._md5Hex(String(id) + this._s(name));
    } catch (e) {
      // 没有 Convert.md5 时放弃还原（图片会错位，但不至于整章失败）
      return 0;
    }
    if (!hash) return 0;

    const code = hash.charCodeAt(hash.length - 1);
    const mod = id > 421926 ? 8 : 10;
    return (code % mod) * 2 + 2;
  }

  /** 生成宿主侧执行的切块还原脚本（纵向切 num 块后逆序拼接） */
  _modifyImageCode(num) {
    return [
      "let modifyImage = (image) => {",
      "  const num = " + num + ";",
      "  let blockSize = Math.floor(image.height / num);",
      "  let remainder = image.height % num;",
      "  let blocks = [];",
      "  for (let i = 0; i < num; i++) {",
      "    let start = i * blockSize;",
      "    let end = start + blockSize + (i !== num - 1 ? 0 : remainder);",
      "    blocks.push({ start: start, end: end });",
      "  }",
      "  let res = Image.empty(image.width, image.height);",
      "  let y = 0;",
      "  for (let i = blocks.length - 1; i >= 0; i--) {",
      "    let block = blocks[i];",
      "    let h = block.end - block.start;",
      "    res.fillImageRangeAt(0, y, image, 0, block.start, image.width, h);",
      "    y += h;",
      "  }",
      "  return res;",
      "};"
    ].join("\n");
  }

  /* ================================================================
   * 账号（部分作品需登录；登录态由 cookie jar 承载，token 头与账号无关）
   * 待实测：/login 成功后的 cookie 名称与失效表现。
   * ================================================================ */

  account = {
    login: async (username, password) => {
      const body =
        "username=" +
        encodeURIComponent(this._s(username)) +
        "&password=" +
        encodeURIComponent(this._s(password));

      const data = await this._apiPost("/login", body);
      const uid = this._clean(this._field(data, "uid"));
      if (!uid) {
        throw new Error("禁漫天堂：登录返回里没有 uid，账号或密码可能不正确");
      }
      try {
        if (typeof this.saveData === "function") this.saveData("jm_uid", uid);
      } catch (e) {
        /* 存不下不影响登录态（cookie 已由宿主保存） */
      }
      return "登录成功（uid " + uid + "）";
    },

    logout: async () => {
      const lines = this._allLines();
      for (let i = 0; i < lines.length; i++) {
        try {
          Network.deleteCookies(lines[i].host);
        } catch (e) {
          /* 宿主不支持时忽略 */
        }
      }
      try {
        if (typeof this.saveData === "function") this.saveData("jm_uid", "");
      } catch (e) {
        /* ignore */
      }
    },

    // 站点注册入口为站内弹窗，无独立路由
    registerWebsite: null
  };
}
