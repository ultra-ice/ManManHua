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
 *  拼接规则（两个常见 404 陷阱，已由 _imgHost / _photoUrl 统一收口）：
 *    · img_host 可能是 `//host`、`host`、带尾斜杠、甚至直接给 `.../media` 或 `.../media/photos`；
 *      一律先规范化成「协议 + 主机 + 可选反代路径」，否则会拼出 /media/media/photos → 404；
 *    · /chapter 的 images[] 偶尔直接给完整 URL 或 "media/..." 前缀，也要按情况跳过前缀。
 *  网页线路（jcomic.net）另有一套：页面 src 是**假直链**（img.jcomic.net 全部 404），
 *  真图在 onerror / data-fallback 的 images.jcomic.net **签名地址**里（X-Amz-Expires=60）。
 *  所以网页图片默认走签名地址，并在进章节时探一次首图自动纠正策略（见 §八）。
 *  打乱：部分章节把图片纵向切块后逆序拼接，需在 onImageLoad 里用 modifyImage 还原：
 *    epId < 220980  → 不处理（返回空对象，避免无谓开销）
 *    epId < 268850  → 固定 10 块
 *    epId > 421926  → md5(epId + 文件名) 末位 ASCII 码 % 8，块数 = 余数 * 2 + 2
 *    其它           → 同上，但 % 10
 *  注：末位取「ASCII 码」而非「十六进制数值」，与现网 Venera 实现保持一致；
 *      若真机上图序错乱，把 _scrambleNum 里的 charCodeAt 换成 parseInt(x, 16) 再试。
 *
 * 【五、待实测清单（真机首次接入时逐条确认）】
 *  0. 先选「线路类型」：
 *     · 想在当前网络立刻可用 → 选「只用网页线路」（走 jcomic.net，无需账号、无需 AES）；
 *     · 想两条都试 → 保持「自动」：接口全挂会自动降级网页，并记忆 10 分钟；
 *     · 只排查接口 → 选「只用接口线路」。
 *  1. 接口域连通性：8 个内置候选在 2026-12 实测已全部失效（见 §七），实际可用入口
 *     只能来自「发布页自动发现」或「自定义 apiBase/反代」；发布页发现的域名一律视为
 *     「未核验」，只作补充候选。
 *  2. 网页域（18comic.vip 等）是否与镜像域一样接受 APP 头并返回 JSON —— 本源按「是」实现；
 *     若实际只返回 HTML，会明确报「返回 HTML 网页（该入口没走 JSON 接口）」并自动换线。
 *  3. 包名占位 com.example.app 是否仍被接受（若服务端收紧，换成真实包名）。
 *  4. APP 版本号 2.0.16 与服务端校验是否匹配（tokenparam 第二位）。
 *  5. 图床是否校验 Referer / X-Requested-With：本源默认两者都带，可用开关关掉 Referer。
 *  6. 详情页 web URL 形态：本源按 /album/<id> 拼接，仅影响「用浏览器打开」，不影响解析。
 *  7. 未登录可读范围：部分作品需登录，401 会给出「需要登录」提示，而不是当作线路故障。
 *  8. 网页线路图床（2026-12 复核，已改默认值）：
 *     页面 src 的 `img.jcomic.net/<key>` 实测**全部 S3 NoSuchKey(404)**——桶 jcomic-content
 *     里没有这些 key，站方是靠 onerror 换成 `images.jcomic.net/<key>?X-Amz-Signature=...`
 *     才显示出图。所以**必须用签名地址**，本源默认已切到签名（webImgSigned 默认 true），
 *     并在 loadEp 时探首图自动纠正（imgProbe）。签名有效期只有 60 秒：
 *     长章节读到后面可能 403，此时用「网页图床替换」挂自己的反代最稳。
 *     若你的网络连 images.jcomic.net 都不通（本机代理即如此），只能靠反代。
 *  9. 网页站标题里含 `|`、全角符号、假名时能否用 encodeURIComponent 访问 —— 本源统一编码，
 *     若某部作品报 404，多半是这些特殊字符的服务端解码差异，需看实际 URL。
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
 * 【八、网页 HTML 线路（2026-12-10 第二轮实测后新增）】
 *  上一版判断「网页 HTML 兜底不做」，是因为当时能拿到的 200-HTML 全是停放页/CF 盾。
 *  这一轮换了个思路：**同内容的另一个站群其实一直是通的** ——
 *
 *   jcomic.net（HTML 站点，非 18comic 的接口域）
 *     · 列表   GET /cat/<分类>            分页 /cat/<分类>/<n>，每页 20 条
 *     · 搜索   GET /search/<关键词>       分页 /search/<关键词>/<n>
 *     · 详情   GET /eps/<作品名>          章节 = /page/<作品名>/<话号>
 *     · 阅读   GET /page/<作品名>/<话号>  img.comic-thumb，前 3 张给 src、其余给 data-src
 *     · 图片   src=img.jcomic.net/...（假直链，404），
 *              onerror/data-fallback=images.jcomic.net/...?X-Amz-Signature=...&X-Amz-Expires=60（真图）
 *              需 Referer: https://jcomic.net/
 *     · 无需登录、无需 token 头、无 AES 加密，纯网页解析
 *
 *  所以这一版把它做成**并列的第二条线路族群**（不是替代品）：
 *   · 作品 id 以 `w_` 开头 → 表示「来自网页线路」，与接口线路的数字 id 互不冲突；
 *   · 接口 8 条全挂时按设置自动降级到网页线路（auto），也可强制只用网页（web）；
 *   · 降级结果记忆 10 分钟，期间列表/详情/章节**直接走网页**，
 *     不再每次都先去撞 8 个已失效域名（这是「被失效域名卡住」的真正解法）。
 *
 *  → 注意：jcomic.net 是**第三方聚合站**，不是 18comic 官方镜像：
 *    内容同源但分类口径、排行、作品 id 都不同；可用性由第三方决定，需自行核验。
 *    分类映射见 JM_WEB_CATS，「总排行 / 最多喜欢」在该站不存在（只能退化为最近更新）。
 *
 * 【九、图片 404 的定位手册（v1.0.0 修订三）】
 *  「列表/详情出来了，图全裂」在本源里有四种成因，报错文案与日志能直接分开：
 *   ① 图床域名不对 / 拼错 → 常见于接口线路：`_imgHost` 已统一规范化（补协议、去 /media 尾巴、
 *      折叠重复斜杠、数组取首项）；若仍 404，说明 img_host 指到了不带图的镜像，
 *      loadEp 会探首图并自动退回内置兜底图床（日志写「图床切换：img_host 404 → 内置 …」）。
 *   ② 图床域名已失效 → 网页线路的 img.jcomic.net 属这一类（假直链）。默认已改用签名地址；
 *      探针日志写「[图片] 章节首图·signed → HTTP 404」，随后「策略切换：signed → direct」。
 *   ③ 路径层级多一层 / 少一层 → 会拼出 `/media/media/photos/...` 或丢掉 `/media/photos/`，
 *      `_photoUrl` 已按 name 形态自动补/去前缀；报错里的「示例地址」可直接肉眼核对层级。
 *   ④ 请求头不对（Referer / X-Requested-With） → 图床防盗链，通常是 403 而不是 404。
 *      `_imgHeaders` 对接口图床发 `Referer: https://localhost/`（对齐 APP），
 *      对自填图床发同站 Referer；网页图发站点根 Referer；都可通过开关关掉。
 *  探针只打首图（1 个请求），结果按「主机 + 策略」缓存：成功 10 分钟、失败 60 秒。
 *  两种策略都 404 时不会静默给破图，而是抛错：包含每条地址的 HTTP 状态、示例完整地址
 *  （日志里留全，含签名参数）、当前请求头、以及三条自救建议。
 *
 * 【十、变更记录】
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
 *  v1.0.0 修订三（网页 HTML 线路 + 三类主因定位）：
 *         ① 新增 jcomic.net 网页线路（/cat /search /eps /page），与接口线路并列；
 *            作品 id 用 `w_` 前缀区分，章节 id 用 `w_` 前缀，图片 referer 自动切到该站；
 *         ② 新增 webMode（auto / web / off）与 webBase（自定义网页入口）两个设置；
 *         ③ 接口全挂 → 自动降级网页并记忆 10 分钟，期间直接走网页，不再重复空转 8 条死线；
 *         ④ 广告跳转页判定补「meta refresh / window.location 跳外站」两种形态；
 *         ⑤ HTTP 404 的文案点明「该域只提供网页路径（/cat、/eps），没有 /setting 接口」；
 *         ⑥ 网络层归因补 host lookup / socket / connection closed / unreachable 等文本特征；
 *         ⑦ 全挂报错在「多数线路是 HTML/待售/404」时直接提示改用 webMode=web。
 *  v1.0.0 修订四（图片 404 专项）：
 *         ① 新增 _imgHost：图床地址统一规范化（补协议 / 去引号 / 去 /media 尾巴 /
 *            折叠重复斜杠 / 数组取首项 / 支持反代子路径），修掉「img_host 带 /media
 *            导致拼出 /media/media/photos」这类 404；
 *         ② 新增 _photoUrl：按 /chapter 返回的 name 形态自动补/去 media、photos 前缀，
 *            完整 URL 直接透传，不再无条件拼 base + "/media/photos/…"；
 *         ③ 新增 _absImg：解 HTML 实体（&amp;）、补协议、去掉重复拼接的主机前缀，
 *            签名地址的查询串一字不动（丢了签名就是 403/404）；
 *         ④ 网页图片改「签名优先」：修正旧版只读 data-fallback、漏掉前 3 张图
 *            onerror 里的签名地址的问题（这正是「前 3 张必 404」的直接原因）；
 *            封面（列表 / 详情）同样接入同一套候选逻辑，不再直接用假直链；
 *         ⑤ 新增进章节首图探针（imgProbe，默认开）：签名 404 → 自动切直链，
 *            接口线路 img_host 404 → 自动退回内置图床；结果按主机+策略缓存；
 *         ⑥ 两种策略都被拒绝时抛可定位的报错：逐条 HTTP 状态 + 示例地址（日志留全）
 *            + 当前请求头 + 三条自救建议，不再静默返回整章破图；
 *         ⑦ 新增 webImgHost（网页图床替换，供自建反代）与 imgProbe 两个设置；
 *            webImgSigned 默认改为 true；图片头补 x-requested-with，自定义图床用同站 Referer。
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

/* ================================================================
 * 网页路线（HTML 解析）—— 与上面的 JSON 接口线路并列的另一条通路
 * ----------------------------------------------------------------
 * 2026-12-10 实测：上面 8 条接口线路在本机与真机上全部不可用
 * （待售页 / 广告跳转 / 404 / DNS-TLS 失败 / CF 盾），而 jcomic.net
 * 这个**同内容的第三方 HTML 站**一直是 200 且结构稳定。
 *
 * 所以这里不做「18comic 网页兜底」（它的网页是 Vue 壳 + CF 盾，
 * 拿不到真实选择器），而是把 jcomic.net 做成独立的一条网页线路：
 *   · 纯 HTML，无需 token / AES，HtmlDocument 解析；
 *   · 作品 id = 作品名（URL 编码），本源统一加 `w_` 前缀避免与数字 id 冲突；
 *   · 章节 id = 话号，同样加 `w_` 前缀；
 *   · 图片是绝对地址（img.jcomic.net），必须带 Referer: https://jcomic.net/。
 *
 * 若该站换域名：改这里，或在源设置「网页入口地址」里填新域名（优先）。
 * ================================================================ */
const JM_WEB_LINES = [
  { id: "web_jcomic", name: "网页·jcomic.net", host: "https://jcomic.net" }
];

/** 网页线路作品 / 章节 id 的统一前缀（区分「数字 id = 接口线路」） */
const JM_WEB_PREFIX = "w_";

/** 网页请求超时（毫秒）：HTML 比接口大，给宽一点 */
const JM_WEB_TIMEOUT = 10000;

/** 网页线路降级记忆时长（毫秒）：期间列表/详情/章节直接走网页，不再先撞死线 */
const JM_WEB_KEEP = 10 * 60 * 1000;

/** 网页线路连续失败的冷却（毫秒）：避免网页也挂时每次请求都先试它一遍 */
const JM_WEB_RETRY = 60 * 1000;

/** 网页站 UA：用桌面 Chrome，站点是传统服务端渲染页面 */
const JM_WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * 接口分类码 → 网页站分类名。
 * 两边分类口径不同：接口是内容类型（doujin/single/short/...），
 * 网页站(`/cat/<中文名>`)是主题分区。这里只做**近似映射**，
 * 映射不到的分类退回「最近更新」（网页站没有对应分区）。
 * 需要更精确时：把右侧换成该站真实存在的分区名即可（浏览器打开站点看导航）。
 */
const JM_WEB_CATS = {
  doujin: "同人",
  single: "單行本",
  short: "短篇",
  hanman: "WEBTOON",
  meiman: "歐美",
  another_cosplay: "Cosplay",
  "3D": "CG雜圖",
  another: "長篇",
  "0": "最近更新",
  "": "最近更新"
};

/** 网页线路默认分类（也是「最近更新」的入口，站点上真实存在） */
const JM_WEB_HOME_CAT = "最近更新";

/** 网页列表卡片选择器（实测：一行一个 div.row.col-lg-4.col-md-6.col-xs-12） */
const JM_WEB_CARD_SEL = "div.row.col-lg-4.col-md-6.col-xs-12";

/** 发布页（候选域名来源）：用户指定的 18mh 备用页优先，官方 stray 页兜底 */
const JM_BACKUP_PAGE = "https://18mh.net/index/backup";
const JM_BACKUP_PAGE_ALT = "https://18comic.vip/stray/";

/** 发布页解析出的候选域名上限（防止把广告/统计域名也拉进来） */
const JM_BACKUP_MAX = 10;

/** 发布页结果的有效期（毫秒）：6 小时。过期后下次启用时重新抓 */
const JM_BACKUP_KEEP = 6 * 60 * 60 * 1000;

/** 内置兜底图床（接口线路：{img}/media/albums|photos/...） */
const JM_DEFAULT_IMG = "https://cdn-msp.jmapinodeudzn.net";

/**
 * 网页线路的图床域名（站点页面里写死两个，作用不同）：
 *  · img.jcomic.net    —— 页面 src 里的「直链」。2026-12 实测**全部返回 S3 NoSuchKey(404)**
 *                         （桶 jcomic-content 里没有这些 key），属于站方故意留的「假直链」；
 *  · images.jcomic.net —— 页面 onerror / data-fallback 里的**签名地址**，带
 *                         X-Amz-Signature 与 X-Amz-Expires=60，才是真正能取到图的地址。
 * 所以网页线路默认走签名地址；直链只在「签名也取不到」或用户强制时使用。
 */
const JM_WEB_IMG_DIRECT = "img.jcomic.net";
const JM_WEB_IMG_SIGNED = "images.jcomic.net";

/** 单张图片探测超时（毫秒）：只探首图，失败就换策略，不能拖住进章节 */
const JM_IMG_TIMEOUT = 6000;

/** 图片可用性判定缓存（毫秒）：同一图床 + 同一策略，10 分钟内不重复探 */
const JM_IMG_KEEP = 10 * 60 * 1000;

/** 图片判定「失败」的缓存时长（毫秒）：短一些，避免一次抖动导致长期不用某策略 */
const JM_IMG_KEEP_BAD = 60 * 1000;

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
    /**
     * 线路类型：
     *   auto = 先用 APP JSON 接口（8 条候选测速），全挂时自动降级到网页线路；
     *   web  = 只用网页线路（接口域长期失效时选它，省掉每轮的无效探测）；
     *   off  = 只用接口，不降级（排查接口问题时用）。
     */
    webMode: {
      title: "线路类型（接口 / 网页）",
      type: "select",
      options: [
        { value: "auto", text: "自动（接口优先，全挂转网页）" },
        { value: "web", text: "只用网页线路（推荐，当前接口域已失效）" },
        { value: "off", text: "只用接口线路（不降级）" }
      ],
      default: "auto"
    },
    /**
     * 网页线路入口：留空用内置 jcomic.net；该站换域名时填新域名即可。
     * 只填站点根（如 https://jcomic.net），不要带 /cat、/eps 这类具体路径。
     */
    webBase: {
      title: "网页入口地址（留空=jcomic.net）",
      type: "input",
      validator: null,
      default: ""
    },
    /**
     * 自定义图床（接口线路用）：留空 = 用 /setting 返回的 img_host，取不到再用内置兜底。
     * 只填「站点根」形式，如 https://cdn-msp.jmapinodeudzn.net；
     * 若误粘了 /media 或 /media/photos 结尾，会自动去掉，避免拼成 /media/media/photos。
     * 自建反代也可以填这里（反代需把 /media/... 原样转发到上游图床）。
     */
    imgBase: {
      title: "自定义图床地址（留空自动获取）",
      type: "input",
      validator: null,
      default: ""
    },
    /**
     * 网页线路的图片用「签名地址」还是页面里的「直链」。
     * 背景（2026-12 实测）：页面 src 里的 img.jcomic.net 直链全部 404（S3 NoSuchKey），
     * 真正的图在 onerror / data-fallback 的 images.jcomic.net 签名地址里（有效期 60 秒）。
     * 所以默认开；只有签名地址在你的网络也不可达时，才关掉改用直链（多半仍是 404）。
     */
    webImgSigned: {
      title: "网页图片用签名地址（推荐）",
      type: "switch",
      default: true
    },
    /**
     * 网页图床替换（留空=用页面给的域名）：填了就把图片域换成它，路径与查询原样保留。
     * 用于：图床被墙 / 需要自建反代，例如 https://img.example.com 反代 images.jcomic.net。
     */
    webImgHost: {
      title: "网页图床替换（留空=用页面域名）",
      type: "input",
      validator: null,
      default: ""
    },
    /**
     * 进章节时先用首图探一次（1 个请求），确认当前图床策略真能取到图；
     * 404/403 时自动换另一种策略并记录日志。关掉可省掉这一次请求。
     */
    imgProbe: {
      title: "进章节时探测首图（自动纠正图床）",
      type: "switch",
      default: true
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

  /** 各线路最近一次失败类别（用于判定「永久失效」，见 _lineSkip） */
  _lineCat = [];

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

  /** 是否已降级到网页线路（接口全挂后置 true） */
  _routeWeb = false;

  /** 网页线路降级记忆的到期时间戳（0 = 未降级） */
  _routeUntil = 0;

  /** 网页线路连续失败后的冷却截止时间戳（避免网页也挂时每次都先试一遍） */
  _webDeadUntil = 0;

  /** 网页线路最近一次失败原因（诊断用） */
  _webWhy = "";

  /** 图床可用性判定缓存：{ "web|signed|images.jcomic.net": {ok,status,why,at} } */
  _imgCache = {};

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
    // 粘的是具体页面（专辑 / 搜索 / 阅读 / 文件页 / 发布页 / 接口 / 网页站路径）→ 只保留站点根
    if (
      /^\/(index|album|search|chapter|photo|setting|stray|promo|static|cat|eps|page|author)/i.test(
        tail
      )
    ) {
      tail = "";
    }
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

  /** 取 URL 的 host（诊断标签用；不做站群过滤） */
  _hostName(url) {
    let s = this._s(url).trim();
    if (!s) return "";
    s = s.replace(/^https?:\/\//i, "");
    const cut = s.indexOf("/");
    if (cut >= 0) s = s.slice(0, cut);
    return s.toLowerCase();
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
    this._lineCat = [];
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
      // 另一类广告/停靠页：不嵌 base64，而是 meta refresh 或 window.location 跳到外站
      if (
        low.indexOf("http-equiv=\"refresh\"") >= 0 ||
        low.indexOf("http-equiv='refresh'") >= 0 ||
        low.indexOf("window.location.replace") >= 0 ||
        low.indexOf("window.location.href") >= 0
      ) {
        const ext = this._adTarget(head);
        return {
          ok: false,
          env: null,
          kind: "ad",
          why: ext ? "返回跳转页（会跳到 " + ext + "，非本站内容）" : "返回跳转页（会跳转到其它站点）"
        };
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

  /** 从跳转页里尽力抠出落地域名（仅用于诊断文案，抠不到返回 ""） */
  _adTarget(head) {
    const s = this._s(head);
    if (!s) return "";
    const pats = [
      /url=([^"'\s>]+)/i,
      /location(?:\.href|\.replace)?\s*[=(]\s*["']([^"']+)["']/i,
      /https?:\/\/[a-z0-9.\-]+\.[a-z]{2,}/i
    ];
    for (let i = 0; i < pats.length; i++) {
      const m = s.match(pats[i]);
      if (!m) continue;
      const raw = this._s(m[1] || m[0]);
      const host = this._hostName(raw);
      if (host && /(18comic|jmcomic|jcomic|18mh|cdnsha|cdntwice|cdnaspa|cdnntr)/.test(host) === false) {
        return host;
      }
      if (host) return host;
    }
    return "";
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
    if (c === "skip") return "已知失效（跳过）";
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
    if (m.indexOf("getaddrinfo") >= 0 ||
      m.indexOf("nodename") >= 0 ||
      m.indexOf("name or service not known") >= 0 ||
      m.indexOf("failed host lookup") >= 0 ||
      m.indexOf("host lookup") >= 0 ||
      m.indexOf("dns") >= 0 ||
      m.indexOf("域名解析") >= 0
    ) {
      return { cat: "dns", why: "DNS 解析失败（域名可能已失效）：" + raw };
    }
    if (m.indexOf("refused") >= 0 || m.indexOf("econnrefused") >= 0) {
      return { cat: "refused", why: "连接被拒绝（端口/服务不可用）：" + raw };
    }
    if (
      m.indexOf("reset") >= 0 ||
      m.indexOf("broken pipe") >= 0 ||
      m.indexOf("aborted") >= 0 ||
      m.indexOf("connection closed") >= 0 ||
      m.indexOf("socketexception") >= 0 ||
      m.indexOf("socket closed") >= 0
    ) {
      return { cat: "reset", why: "连接被重置/中断：" + raw };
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
    if (m.indexOf("unreachable") >= 0 || m.indexOf("no route") >= 0 || m.indexOf("enetunreach") >= 0) {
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
    if (cat === "http404")
      return "HTTP 404（该域没有这个接口路径：多数情况是它只提供网页路径如 /cat、/eps，或接口路径已变更）";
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
    this._lineCat[idx] = "";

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
      this._lineCat[idx] = info.cat;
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
            // 必须走 _imgHost 规范化：img_host 可能是 //host、host、带尾斜杠、带 /media 尾巴，
            // 直接拼接会拼出 /media/media/photos → 404。
            const host = this._imgHost(this._field(setting, "img_host"));
            if (host && !this._imgCdn) this._imgCdn = host;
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
    if (kind === "json") {
      this._lineCat[idx] = "";
      return { idx: idx, weight: weight };
    }

    this._lineWhy[idx] = why;
    this._lineCat[idx] = kind;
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
  _noteLineFail(idx, hard, cat) {
    if (idx < 0) return;
    const c = this._s(cat);
    if (c) this._lineCat[idx] = c;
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

  /**
   * 「永久性失效」的线路在本轮直接跳过，不再逐条重试。
   * 判据（实测得来的三类主因）：
   *   park      域名已停放/待售      —— 永远不会有接口
   *   ad        广告跳转页          —— 永远不会有接口
   *   http404   接口路径不存在      —— 重试也不会变好
   *   http410   接口已下线
   * 其余（超时 / TLS / 5xx / 解密）都可能是一时状态，保留重试机会。
   */
  _lineSkip(idx) {
    const c = this._s(this._lineCat[idx]);
    if (!c) return false;
    return c === "park" || c === "ad" || c === "http404" || c === "http410";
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
  _failMsg(path, fails, attempted, skippedCount) {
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

    const att = typeof attempted === "number" ? attempted : list.length;
    const skp = typeof skippedCount === "number" ? skippedCount : 0;
    let msg =
      "禁漫天堂：所有线路均不可用（" +
      this._s(path) +
      "，实际尝试 " +
      att +
      " 条" +
      (skp ? "，跳过 " + skp + " 条已知失效线路" : "") +
      "）";
    if (stats.length) msg += "。归因：" + stats.join(" / ");
    if (rows.length) msg += "。明细：" + rows.join("；") + (list.length > shown ? "；另 " + (list.length - shown) + " 条略" : "");
    msg += "。";

    const base = this._customBase();
    if (base) {
      msg += "当前在用自定义入口 " + base + "，请确认该地址可访问、是否需要代理或路径前缀；";
    }
    msg += "下次请求会自动重新全量测速选线。";

    // 处置建议按「占比最大的那一类」给，避免全是超时的时候还在提示「换镜像」
    const noApi = topCat === "park" || topCat === "ad" || topCat === "http404" || topCat === "html";
    if (noApi) {
      msg +=
        "主因是该域没有 APP 接口（停放页/广告跳转/404/只回网页）：内置候选已失效，" +
        "请从发布页更新候选域名，或在设置里把自定义入口指向真正提供 JSON 接口的镜像/反代。";
      if (this._webMode() === "off") {
        msg += "提示：当前「线路类型」设成了「只用接口」，改成「自动」或「只用网页线路」即可改用 HTML 网页线路。";
      }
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
    const skipped = [];
    const startedAt = new Date().getTime();
    let attempted = 0;

    for (let n = 0; n < order.length; n++) {
      // 整轮预算：条目多、又都卡在 TLS 上时，宁可提前收手也不要让用户干等
      if (n > 0 && new Date().getTime() - startedAt > JM_API_BUDGET) break;

      const idx = order[n];
      const line = lines[idx];

      // 已知永久失效（停放页 / 广告跳转页 / 404）的线路直接跳过，不再逐条重试：
      // 这正是「每条请求都被失效域名拖住」的直接原因，跳过不损失任何机会。
      if (this._lineSkip(idx)) {
        const cat = this._s(this._lineCat[idx]);
        const name = this._s(line.name) || this._s(line.host);
        skipped.push(name + "（" + this._catName(cat) + "）");
        // 仍然带上级别进明细：否则汇总统计里会看不到「停放页 / 广告页 / 404」的占比，
        // 用户会以为所有线路都只是网络问题。
        fails.push({
          line: line,
          cat: cat,
          why: "已知永久失效，本轮跳过（" + (this._s(this._lineWhy[idx]) || this._catName(cat)) + "）"
        });
        continue;
      }
      attempted++;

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
        this._noteLineFail(idx, true, info.cat);
        continue;
      }

      const status = res && typeof res.status === "number" ? res.status : 0;
      if (this._lineDead(status)) {
        const cat = status ? this._httpCat(status) : "net";
        const why = status ? this._httpWhy(status, cat) : "无 HTTP 状态（连接被拦截/未返回）";
        fails.push({ line: line, cat: cat, why: why });
        this._noteLineFail(idx, true, cat);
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
          this._noteLineFail(idx, true, seen.kind);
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
        this._noteLineFail(idx, true, cat);
        continue;
      }

      // ④ 200 但给的不是接口 JSON（网页 / 拦截页 / 停放页 / 广告页 / 空响应 / 半截 JSON）
      if (!seen.ok) {
        const why = seen.why;
        fails.push({ line: line, cat: seen.kind, why: why });
        this._diag(line, "GET", req, status, text, why);
        this._noteLineFail(idx, true, seen.kind);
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
        this._noteLineFail(idx, true, "nodata");
        continue;
      }

      let data = null;
      try {
        data = this._decrypt(raw, time);
      } catch (e) {
        const why = "密文解密失败（" + (this._s(e && e.message) || "未知") + "）";
        fails.push({ line: line, cat: "decrypt", why: why });
        this._diag(line, "GET", req, status, "", why);
        this._noteLineFail(idx, true, "decrypt");
        continue;
      }
      if (data === null || data === undefined) {
        const why = "解密结果为空";
        fails.push({ line: line, cat: "decrypt", why: why });
        this._noteLineFail(idx, true, "decrypt");
        continue;
      }

      this._lastHost = line.host;
      this._lineFails[idx] = 0;
      this._failStreak = 0;
      this._lineWhy[idx] = "";
      this._lineCat[idx] = "";
      // 实测能跑通的线路就是当前最优：晋升为首选并记忆，避免每次都先撞一次墙
      if (idx !== this._lineBest) {
        this._lineBest = idx;
        this._saveLine(line.id);
      }
      return data;
    }

    if (skipped.length) {
      fails.push({
        line: { name: "跳过 " + skipped.length + " 条" },
        cat: "skip",
        why: "上次已判定永久失效，本轮未重试：" + skipped.join(" / ")
      });
    }

    if (attempted + skipped.length < order.length) {
      fails.push({
        line: { name: "其余 " + (order.length - attempted - skipped.length) + " 条" },
        cat: "budget",
        why: "本轮耗时预算用尽，未再尝试"
      });
    }

    // 整轮全挂：清空线路权重与测速缓存，下一次请求强制重新全量测速，
    // 不会死锁在「上一次的好线路」上反复撞墙。
    // 注意：_lineCat 保留 —— 停放页 / 广告页 / 404 是域名的客观状态，
    // 保留它才能在下一轮继续快速跳过，不必再逐条撞墙（测速本身有 60s 冷却）。
    this._failStreak = this._num(this._failStreak, 0) + 1;
    this._probeUntil = 0;
    this._lineMs = [];
    this._lineFails = [];
    this._lineBest = -1;

    // 自愈：内置候选全灭时，从发布页补一轮候选域名再重跑（每次请求最多一次、60 秒冷却）。
    // 只在「不降级网页」时做：auto/web 模式下上层会先改走网页线路，
    // 这里再去抓发布页只会白花两次请求；网页也挂时用户可点「立即测速」重抓。
    if (!retried && this._webMode() === "off" && this._setting("refreshDomains", true)) {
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

    // jmNoRoute 标记「整轮线路全挂」：上层 _route 只对这一类降级到网页线路，
    // 业务错误（作品不存在 / 需要登录等）不会被误当成线路故障去换通路。
    const err = new Error(this._failMsg(req, fails, attempted, skipped.length));
    err.jmNoRoute = true;
    throw err;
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
        this._noteLineFail(idx, true, info.cat);
        continue;
      }

      const status = res && typeof res.status === "number" ? res.status : 0;
      if (this._lineDead(status)) {
        const cat = status ? this._httpCat(status) : "net";
        const why = status ? this._httpWhy(status, cat) : "无 HTTP 状态（连接被拦截/未返回）";
        fails.push({ line: line, cat: cat, why: why });
        this._noteLineFail(idx, true, cat);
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
        this._noteLineFail(idx, true, cat);
        continue;
      }

      if (!seen.ok) {
        const why = seen.why;
        fails.push({ line: line, cat: seen.kind, why: why });
        this._diag(line, "POST", req, status, text, why);
        this._noteLineFail(idx, true, seen.kind);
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
        this._noteLineFail(idx, true, "decrypt");
        continue;
      }
    }

    throw new Error("禁漫天堂：登录请求全部线路失败。" + this._failMsg(req, fails));
  }

  /* ================================================================
   * 网页线路（jcomic.net）
   * ----------------------------------------------------------------
   * 为什么单独一条通路：
   *  上面的 APP JSON 接口要求「域名还提供 /setting」，而 2026-12 实测那批域名
   *  已变成待售页 / 广告跳转 / 404；jcomic.net 这类**第三方 HTML 站**则一直可用。
   *  两者协议、id、分类口径完全不同，所以这里不复用 _api：
   *  独立请求（无 token 头、无 AES）、独立解析（HtmlDocument）、独立 id 前缀。
   *
   * 选择策略（_route 统一决定）：
   *  · webMode=web  → 只用网页；
   *  · webMode=auto → 先用接口，接口全挂（err.jmNoRoute）才降级网页，并记忆 10 分钟；
   *  · webMode=off  → 不降级。
   * ================================================================ */

  /** 网页线路入口：自定义优先，留空用内置 jcomic.net */
  _webBase() {
    const custom = this._normBase(this._setting("webBase", ""));
    if (custom) return custom;
    return JM_WEB_LINES[0].host;
  }

  /** 线路类型：auto / web / off（非法值按 auto） */
  _webMode() {
    const v = this._s(this._setting("webMode", "auto")).trim();
    if (v === "web" || v === "off") return v;
    return "auto";
  }

  /** 网页线路当前是否「该先用它」 */
  _webFirst() {
    if (this._webMode() === "off") return false;
    if (this._webMode() === "web") return true;
    if (!this._routeWeb) return false;
    return new Date().getTime() < this._routeUntil;
  }

  /** 记录 / 取消「已降级到网页」 */
  _markWeb(on) {
    if (on) {
      this._routeWeb = true;
      this._routeUntil = new Date().getTime() + JM_WEB_KEEP;
      return;
    }
    this._routeWeb = false;
    this._routeUntil = 0;
  }

  /** 作品 id 是否来自网页线路 */
  _isWebId(id) {
    return this._s(id).indexOf(JM_WEB_PREFIX) === 0;
  }

  /** `w_<标题>` → 标题；非网页 id 返回 "" */
  _webTitleId(id) {
    const s = this._s(id).trim();
    if (s.indexOf(JM_WEB_PREFIX) !== 0) return "";
    return this._clean(s.slice(JM_WEB_PREFIX.length));
  }

  /** 网页线路请求头：声明 HTML 预期 + 同站 Referer（防盗链必需） */
  _webHeaders() {
    return {
      "user-agent": JM_WEB_UA,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      referer: this._webBase() + "/"
    };
  }

  /** 网页图片请求头：Referer 必须是该站，否则 img.jcomic.net 直接 403 */
  _webImageHeaders() {
    return {
      "user-agent": JM_WEB_UA,
      accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      referer: this._webBase() + "/"
    };
  }

  /** 构造网页线路错误（down=true 表示整条线路不可用，不只是这一页的问题） */
  _webErr(msg, down) {
    const err = new Error("禁漫天堂（网页线路）：" + (this._s(msg) || "未知错误"));
    if (down) err.jmWebDown = true;
    return err;
  }

  /** 网页线路整体失败：进冷却，避免网页也挂时每个请求都先试一遍 */
  _noteWebFail(why) {
    this._webWhy = this._s(why);
    this._webDeadUntil = new Date().getTime() + JM_WEB_RETRY;
    if (this._webMode() !== "web") this._markWeb(false);
  }

  /**
   * 网页请求：返回 HTML 文本。
   * 与接口线路相同的「先判形态再看内容」口径：
   *   网络异常 → 归因（证书/TLS/DNS/超时/代理）
   *   非 2xx   → HTTP 归因（404 说明作品已下架或路径变了）
   *   2xx 但是拦截页 / 待售页 / 广告跳转页 → 明确归类，不拿去解析
   */
  async _webFetch(path, label) {
    const base = this._webBase();
    const url = base + path;
    const tag = "网页·" + this._hostName(base);

    let res = null;
    try {
      res = await this._raceTimeout(Network.get(url, this._webHeaders()), JM_WEB_TIMEOUT, label || "网页");
    } catch (e) {
      const info = this._netCat(this._s(e && e.message));
      this._log("[" + tag + "] GET " + path + " → " + info.why);
      this._noteWebFail(info.why);
      throw this._webErr(info.why, true);
    }

    const status = res && typeof res.status === "number" ? res.status : 0;
    if (status < 200 || status >= 300) {
      const cat = status ? this._httpCat(status) : "net";
      const why = status ? this._httpWhy(status, cat) : "无 HTTP 状态（连接被拦截/未返回）";
      this._log("[" + tag + "] GET " + path + " → " + why);
      // 404 只是「这一页没有」，不代表整条网页线路失效；5xx / 429 / 无状态才算线路故障
      const down = !status || status >= 500 || status === 429;
      if (down) this._noteWebFail(why);
      throw this._webErr(why, down);
    }

    const body = this._s(res && res.body);
    const seen = this._readEnv(body);
    if (!body) {
      this._noteWebFail("空响应");
      throw this._webErr("返回空内容（HTTP " + status + "）", true);
    }
    // 网页线路**期望**就是 HTML，所以 kind=html 是正常情况；
    // 只有拦截页 / 待售页 / 广告跳转页 / 空响应才判为线路故障。
    if (seen.kind === "wall" || seen.kind === "park" || seen.kind === "ad") {
      this._log("[" + tag + "] GET " + path + " → HTTP " + status + " · " + seen.why + " · 摘要「" + this._brief(body) + "」");
      this._noteWebFail(seen.why);
      throw this._webErr(seen.why, true);
    }
    if (seen.kind === "text" || seen.kind === "json" || seen.kind === "json_bad") {
      // 网页线路拿到 JSON / 纯文本：多半被反代改写了，不是该站的页面
      const why = "返回的不是网页（" + this._catName(seen.kind) + "），入口可能指向了接口域或反代";
      this._log("[" + tag + "] GET " + path + " → HTTP " + status + " · " + why + " · 摘要「" + this._brief(body) + "」");
      this._noteWebFail(why);
      throw this._webErr(why, true);
    }

    this._webWhy = "";
    this._webDeadUntil = 0;
    this._lastHost = base;
    return body;
  }

  /** 打开 HTML 并解析：**必然** try / finally { doc.dispose(); } */
  async _webParse(path, label, parse) {
    const body = await this._webFetch(path, label);

    let doc = null;
    try {
      doc = new HtmlDocument(body);
    } catch (e) {
      throw new Error(
        "禁漫天堂（网页线路）：HTML 解析失败（" +
          (this._s(e && e.message) || "HtmlDocument 初始化异常") +
          "）"
      );
    }
    try {
      return parse(doc);
    } finally {
      try {
        doc.dispose();
      } catch (e) {
        /* 释放失败不掩盖真实错误 */
      }
    }
  }

  /** 安全 querySelector：任何异常都返回 null */
  _one(root, sel) {
    if (!root) return null;
    try {
      return root.querySelector(sel);
    } catch (e) {
      return null;
    }
  }

  /** 安全 querySelectorAll → 数组（兼容桥接 List 与原生数组） */
  _nodes(root, sel) {
    if (!root) return [];
    let list = null;
    try {
      list = root.querySelectorAll(sel);
    } catch (e) {
      return [];
    }
    if (!list) return [];
    if (typeof list.length === "number") return list;
    try {
      return Array.from(list);
    } catch (e) {
      return [];
    }
  }

  /** 取节点内所有 a 的 href（自己判前缀，不依赖属性选择器的实现差异） */
  _hrefs(root, prefix) {
    const out = [];
    const as = this._nodes(root, "a");
    for (let i = 0; i < as.length; i++) {
      const h = this._attr(as[i], "href");
      if (!h) continue;
      if (prefix && h.indexOf(prefix) !== 0) continue;
      out.push({ href: h, el: as[i] });
    }
    return out;
  }

  /** href → 路径段（去 query / 解码 / 过滤空段） */
  _webSegs(href) {
    let s = this._s(href).split("#")[0].split("?")[0];
    const parts = s.split("/");
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      out.push(this._webDecode(parts[i]));
    }
    return out;
  }

  /** 安全 decodeURIComponent（坏转义时原样返回） */
  _webDecode(s) {
    const v = this._s(s);
    if (!v) return "";
    try {
      return decodeURIComponent(v);
    } catch (e) {
      return v;
    }
  }

  /** 路径段编码（标题里有 | 、全角符号、假名，统一编码交给服务端解码） */
  _webSeg(s) {
    const v = this._s(s);
    if (!v) return "";
    try {
      return encodeURIComponent(v);
    } catch (e) {
      return v;
    }
  }

  /** `/eps/xxx` 或 `/page/xxx` → 作品标题 */
  _webIdOf(href) {
    const parts = this._webSegs(href);
    if (parts.length < 2) return "";
    if (parts[0] !== "eps" && parts[0] !== "page") return "";
    return this._clean(parts[1]);
  }

  /** 标题去掉结尾的「 (35)」总页数标记 */
  _webTitleOf(raw) {
    let s = this._clean(raw);
    if (!s) return "";
    const m = s.match(/\s*\((\d+)\)\s*$/);
    if (m && typeof m.index === "number") s = s.slice(0, m.index);
    return this._clean(s);
  }

  /** 卡片 / 详情标题里的「 (35)」→ 总页数 */
  _webTotalOf(raw) {
    const s = this._clean(raw);
    if (!s) return 0;
    const m = s.match(/\((\d+)\)\s*$/);
    return m ? this._num(m[1], 1) : 1;
  }

  /** 是否为分类哈希（站点把无分类的作品显示成 24 位十六进制串） */
  _webIsHash(s) {
    const v = this._s(s).trim();
    if (v.length < 16) return false;
    return /^[0-9a-f]+$/i.test(v);
  }

  /** 从容器里取作者名列表 */
  _webAuthors(root) {
    const out = [];
    const links = this._hrefs(root, "/author/");
    for (let i = 0; i < links.length; i++) {
      let t = this._text(links[i].el);
      if (!t) t = this._text(this._one(links[i].el, "button"));
      if (!t || out.indexOf(t) >= 0) continue;
      out.push(t);
    }
    return out;
  }

  /** 从容器里取分类标签（过滤掉分类哈希） */
  _webTags(root) {
    const out = [];
    const links = this._hrefs(root, "/cat/");
    for (let i = 0; i < links.length; i++) {
      let t = this._text(links[i].el);
      if (!t) t = this._text(this._one(links[i].el, "button"));
      if (!t || this._webIsHash(t) || out.indexOf(t) >= 0) continue;
      out.push(t);
    }
    return out;
  }

  /** 从容器里取日期（"最後更新: 2026-12-09 13:06" → "2026-12-09"） */
  _webDate(root) {
    const el = this._one(root, "p.comic-date");
    const t = this._text(el);
    const m = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return "";
    const mm = this._num(m[2], 0);
    const dd = this._num(m[3], 0);
    return m[1] + "-" + (mm < 10 ? "0" + mm : String(mm)) + "-" + (dd < 10 ? "0" + dd : String(dd));
  }

  /** 解析一张列表卡片 → Comic（任何异常都返回 null，不拖垮整页） */
  _webCard(card) {
    const link = this._one(card, "a");
    const href = this._attr(link, "href");
    const title = this._webIdOf(href);
    if (!title) return null;

    const titleEl = this._one(card, "p.comic-title");
    const shown = this._webTitleOf(this._text(titleEl)) || title;

    const img = this._one(card, "img.comic-thumb") || this._one(card, "img");
    // 封面同样走「签名优先」：页面 src 是假直链，直接用过会整排 404
    const cover = this._webPickOne(this._webCandOf(img), this._webImgMode());

    return new Comic({
      id: JM_WEB_PREFIX + title,
      title: shown,
      subTitle: this._webAuthors(card).join(" / "),
      cover: cover,
      tags: this._webTags(card),
      description: this._webDate(card)
    });
  }

  /** 解析列表页 → 作品数组 + 最大页 */
  _webListFrom(doc) {
    const cards = this._nodes(doc, JM_WEB_CARD_SEL);
    const comics = this._collect(cards, (c) => this._webCard(c));

    let maxPage = 1;
    const pag = this._one(doc, "ul.pagination");
    if (pag) {
      const as = this._nodes(pag, "a");
      for (let i = 0; i < as.length; i++) {
        const n = this._num(this._text(as[i]), 0);
        if (n > maxPage) maxPage = n;
      }
    }
    return { comics: comics, maxPage: maxPage };
  }

  /** 接口分类码 → 网页站分类名（映射不到就退回「最近更新」） */
  _webCatName(code) {
    const c = this._s(code).trim();
    const mapped = JM_WEB_CATS[c];
    if (this._s(mapped)) return this._s(mapped);
    // 直接给的就是网页站分类名（中文）时原样使用
    if (c && c.indexOf("最近更新") === 0) return JM_WEB_HOME_CAT;
    return JM_WEB_HOME_CAT;
  }

  /** 网页列表：/cat/<分类>[/<page>] */
  async _webList(cat, page) {
    const cn = this._webCatName(cat);
    const p = Math.max(1, this._num(page, 1));
    const path = "/cat/" + this._webSeg(cn) + (p > 1 ? "/" + p : "");
    return await this._webParse(path, "分类列表", (doc) => this._webListFrom(doc));
  }

  /** 网页搜索：/search/<关键词>[/<page>] */
  async _webSearch(keyword, page) {
    const kw = this._s(keyword).trim();
    if (!kw) return { comics: [], maxPage: 1 };
    const p = Math.max(1, this._num(page, 1));
    const path = "/search/" + this._webSeg(kw) + (p > 1 ? "/" + p : "");
    return await this._webParse(path, "搜索结果", (doc) => this._webListFrom(doc));
  }

  /** 网页详情：/eps/<标题>，章节来自 /page/<标题>/<话号> */
  async _webInfo(id) {
    const title = this._webTitleId(id);
    if (!title) throw new Error("禁漫天堂（网页线路）：作品 ID 非法：" + this._s(id));

    const path = "/eps/" + this._webSeg(title);
    return await this._webParse(path, "作品详情", (doc) => {
      // 信息块：第一个含 p.comic-title 的 row
      let block = null;
      const rows = this._nodes(doc, "div.row.col-md-6.col-xs-12");
      for (let i = 0; i < rows.length; i++) {
        if (this._one(rows[i], "p.comic-title")) {
          block = rows[i];
          break;
        }
      }
      if (!block) block = doc;

      const titleEl = this._one(block, "p.comic-title");
      const rawTitle = this._text(titleEl);
      const shown = this._webTitleOf(rawTitle) || title;
      const totalPages = this._webTotalOf(rawTitle);

      const img = this._one(block, "img.comic-thumb") || this._one(block, "img");
      const cover = this._webPickOne(this._webCandOf(img), this._webImgMode());

      const authors = this._webAuthors(block);
      const tags = this._webTags(block);
      const date = this._webDate(block);

      // ---- 章节：全文档里 /page/<当前标题>/<话号>
      const items = [];
      const links = this._hrefs(doc, "/page/");
      for (let i = 0; i < links.length; i++) {
        const parts = this._webSegs(links[i].href);
        if (parts.length < 3) continue;
        if (parts[1] !== title) continue;
        const ep = this._clean(parts[2]);
        if (!ep) continue;
        let name = this._text(links[i].el);
        if (!name) name = this._text(this._one(links[i].el, "button"));
        if (!name) name = "第" + ep + "話";
        if (items.length && items[items.length - 1].id === ep) continue;
        items.push({ id: ep, name: name });
      }

      // 章节 key 加 w_ 前缀：既表明来源，也避免纯数字 key 被按数值重排
      const chapters = {};
      if (!items.length) {
        chapters[JM_WEB_PREFIX + "1"] = "第1話";
      } else {
        for (let i = 0; i < items.length; i++) chapters[JM_WEB_PREFIX + items[i].id] = items[i].name;
      }

      const tagMap = {};
      if (authors.length) tagMap["作者"] = authors;
      if (tags.length) tagMap["分类"] = tags;

      return new ComicDetails({
        title: shown,
        subTitle: authors.join(" / "),
        cover: cover,
        tags: tagMap,
        chapters: chapters,
        description: "",
        updateTime: date,
        maxPage: totalPages > 1 ? totalPages : 1,
        recommend: [],
        url: this._webBase() + path
      });
    });
  }

  /**
   * 从 onerror / 内联脚本里抠出签名地址。
   * 页面形态（实测）：
   *   onerror="this.onerror=null;this.src='https://images.jcomic.net/<key>?X-Amz-...&amp;X-Amz-Signature=...'"
   * 注意 HTML 实体：属性值里是 `&amp;`，解出来必须还原成 `&`，否则签名参数会被当成名叫
   * `amp;X-Amz-Signature` 的无效参数 → 403/404。
   */
  _webSignedOf(text) {
    const s = this._s(text);
    if (!s) return "";
    let m = s.match(/src\s*=\s*['"]([^'"]+)['"]/i);
    if (!m) m = s.match(/(https?:\/\/images\.[^\s'";]+)/i);
    if (!m) m = s.match(/(https?:\/\/[^\s'";]+X-Amz-Signature[^\s'";]+)/i);
    return m && m[1] ? this._absImg(m[1]) : "";
  }

  /** 懒加载占位图 / 骨架图，不是真正的内容图 */
  _webImgPlaceholder(u) {
    const s = this._s(u).toLowerCase();
    if (!s) return true;
    if (s.indexOf("data:") === 0) return true;
    return /(loading|placeholder|lazy|blank|spacer|1x1)/.test(s);
  }

  /**
   * 网页阅读页 / 详情页的图片候选集合。
   * 实测每张图都有两套地址：
   *   · direct —— src / data-src 里的 img.jcomic.net 直链（**已确认全部 404**）；
   *   · signed —— data-fallback 或 onerror 里的 images.jcomic.net 签名地址（真正可用）；
   * 另外少数图把地址藏在 data-locked（"JCOMIC_TRAPS_" + 反转 base64）。
   * 这里只负责「收集候选」，具体用哪套由 _webPickOne 按策略决定，
   * 策略可以被打不开时自动纠正（见 _webImgFix）。
   */
  _webImgCands(doc) {
    let nodes = this._nodes(doc, "img.comic-thumb");
    if (!nodes.length) nodes = this._nodes(doc, "img.jcomic-img");

    const out = [];
    const seen = [];
    for (let i = 0; i < nodes.length; i++) {
      const cand = this._webCandOf(nodes[i]);
      if (!cand) continue;
      // 同一张图可能既在 src 又在 data-src，用「直链 + 签名 + 还原」去重
      const sig = cand.direct + "|" + cand.signed + "|" + cand.locked;
      if (seen.indexOf(sig) >= 0) continue;
      seen.push(sig);
      out.push(cand);
    }
    return out;
  }

  /** 单个 <img> 元素 → 图片候选（列表封面 / 详情封面 / 正文图共用一套规则） */
  _webCandOf(node) {
    if (!node) return null;

    let direct = this._s(this._attr(node, "data-src")) || this._s(this._attr(node, "src"));
    if (direct && this._webImgPlaceholder(direct)) direct = "";
    direct = this._absImg(direct);

    let signed = this._s(this._attr(node, "data-fallback"));
    if (!signed) signed = this._webSignedOf(this._attr(node, "onerror"));
    signed = this._absImg(signed);
    if (signed && this._webImgPlaceholder(signed)) signed = "";

    let locked = "";
    const rawLocked = this._attr(node, "data-locked");
    if (rawLocked) locked = this._absImg(this._webUnlock(rawLocked));

    if (!direct && !signed && !locked) return null;
    return { direct: direct, signed: signed, locked: locked };
  }

  /** 网页图片域名替换（webImgHost）：只换主机，路径与查询串原样保留 */
  _webImgRewrap(url) {
    const base = this._imgHost(this._setting("webImgHost", ""));
    if (!base) return url;
    const u = this._absImg(url);
    if (!u) return "";
    const m = u.match(/^https?:\/\/[^/]+(\/.*)?$/i);
    return base + (m && m[1] ? m[1] : "");
  }

  /** 网页图片策略：signed（默认）/ direct */
  _webImgMode() {
    return this._setting("webImgSigned", true) ? "signed" : "direct";
  }

  /** 按策略从一张图的候选里取地址 */
  _webPickOne(cand, mode) {
    if (!cand) return "";
    let u = "";
    if (mode === "direct") {
      u = cand.direct || cand.locked || cand.signed;
    } else {
      u = cand.signed || cand.locked || cand.direct;
    }
    if (!u) return "";
    return this._webImgRewrap(u);
  }

  /** 按策略批量取地址（保序去重） */
  _webPickAll(cands, mode) {
    const out = [];
    for (let i = 0; i < cands.length; i++) {
      const u = this._webPickOne(cands[i], mode);
      if (!u) continue;
      if (out.indexOf(u) >= 0) continue;
      out.push(u);
    }
    return out;
  }

  /** 兼容旧调用：直接给「当前策略」下的图片列表 */
  _webImages(doc) {
    return this._webPickAll(this._webImgCands(doc), this._webImgMode());
  }

  /**
   * 进章节前的图床自检（只探首图，1 个请求，结果按「主机+策略」缓存）：
   *   当前策略 200 → 直接用；
   *   当前策略 404/403/超时 → 换另一种策略再探一次，成功就整体切换并写日志；
   *   两种都失败 → 返回最后一组地址，由调用方抛带「地址 + 请求头 + 图床来源」的报错。
   * 这正是「列表/详情能出来、图却 404」最省事的定位手段。
   */
  async _webImgFix(cands, mode, label) {
    const preferred = mode === "direct" ? "direct" : "signed";
    const urls = this._webPickAll(cands, preferred);
    if (!cands.length) return { mode: preferred, urls: urls, tried: [] };
    if (!this._setting("imgProbe", true) || !urls.length) {
      return { mode: preferred, urls: urls, tried: [] };
    }

    const headers = this._webImageHeaders();
    const first = this._webPickOne(cands[0], preferred);
    const r1 = await this._checkImg(first, "web|" + preferred + "|" + this._hostOf(first), headers, label + "·" + preferred);
    if (r1.ok) return { mode: preferred, urls: urls, tried: [r1] };

    const altMode = preferred === "signed" ? "direct" : "signed";
    const altFirst = this._webPickOne(cands[0], altMode);
    const tried = [r1];
    if (!altFirst || altFirst === first) {
      return { mode: preferred, urls: urls, tried: tried };
    }

    const r2 = await this._checkImg(altFirst, "web|" + altMode + "|" + this._hostOf(altFirst), headers, label + "·" + altMode);
    tried.push(r2);
    if (r2.ok) {
      this._log(
        "[图片] 策略切换：" + preferred + " 不可用（HTTP " + r1.status + "）→ 改用 " + altMode + "（HTTP 200）"
      );
      return { mode: altMode, urls: this._webPickAll(cands, altMode), tried: tried };
    }
    return { mode: preferred, urls: urls, tried: tried };
  }

  /** 还原 data-locked：去前缀 → 字符串反转 → base64 解码 */
  _webUnlock(locked) {
    let s = this._s(locked).trim();
    if (!s) return "";
    const tag = "JCOMIC_TRAPS_";
    if (s.indexOf(tag) === 0) s = s.slice(tag.length);
    s = s.split("").reverse().join("");
    let bin = "";
    try {
      if (typeof atob !== "function") return "";
      bin = atob(s);
    } catch (e) {
      return "";
    }
    // base64 出来是字节串，UTF-8 需要再解一次
    let enc = "";
    for (let i = 0; i < bin.length; i++) {
      let h = bin.charCodeAt(i).toString(16);
      if (h.length < 2) h = "0" + h;
      enc += "%" + h;
    }
    try {
      return decodeURIComponent(enc);
    } catch (e) {
      return bin;
    }
  }

  /** 网页章节：/page/<标题>/<话号> */
  async _webEp(comicId, epId) {
    const title = this._webTitleId(comicId);
    let ep = this._s(epId).trim();
    if (ep.indexOf(JM_WEB_PREFIX) === 0) ep = ep.slice(JM_WEB_PREFIX.length);
    ep = this._clean(ep);
    if (!title || !ep) return { images: [] };

    const path = "/page/" + this._webSeg(title) + "/" + this._webSeg(ep);
    const cands = await this._webParse(path, "章节图片", (doc) => this._webImgCands(doc));
    if (!cands.length) {
      throw new Error(
        "禁漫天堂（网页线路）：该章节没有解析到图片（" + title + " / " + ep + "），页面结构可能已变更"
      );
    }

    const fixed = await this._webImgFix(cands, this._webImgMode(), "章节首图");
    if (!fixed.urls.length) {
      throw new Error("禁漫天堂（网页线路）：图片地址解析为空（" + title + " / " + ep + "）");
    }

    // 两种策略都被服务器明确拒绝（404/403）才直接报错：
    // 这时就算把地址交给宿主，也只会得到整章破图，不如给一条能定位的文案。
    const last = fixed.tried.length ? fixed.tried[fixed.tried.length - 1] : null;
    if (last && !last.ok && (last.status === 404 || last.status === 403)) {
      throw new Error(this._imgFailMsg(fixed, cands.length));
    }

    return { images: fixed.urls };
  }

  /** 图片全挂时的报错：把地址、图床来源、请求头、可尝试的处理方式一次说清 */
  _imgFailMsg(fixed, count) {
    const tried = fixed && fixed.tried ? fixed.tried : [];
    const rows = [];
    for (let i = 0; i < tried.length; i++) {
      const t = tried[i];
      rows.push(
        (i === 0 ? "首选 " : "备选 ") +
          this._hostOf(t.url) +
          " → HTTP " +
          this._num(t.status, 0) +
          (t.why ? "（" + t.why + "）" : "")
      );
    }

    let msg = "禁漫天堂（网页线路）：图片取不到（共 " + count + " 张）";
    msg += rows.length ? "：" + rows.join("；") : "：";
    const first = tried.length ? tried[0].url : "";
    if (first) {
      msg += "。示例地址：" + this._brief(first, 140);
      // 弹窗里放不下整条签名地址，但日志里要留全的（签名参数往往就是问题所在）
      this._log("[图片] 完整示例地址：" + first);
    }
    const referer = this._setting("imgReferer", true) ? "带 Referer(" + this._webBase() + "/)" : "不带 Referer";
    msg += "。请求头：" + referer + "。";

    msg +=
      "判断顺序：两条都 404 → 直链是站方留的假地址、签名地址也被拒；" +
      "一条 0（DNS/连接失败）+ 一条 404 → 该图床域名在你的网络被污染/不可达；" +
      "两条都 403 → 防盗链，先关「图片请求附带 Referer」再试。可尝试：" +
      "①在设置「网页图床替换」里填自己的反代（把 /<key> 与查询串原样转发到 images.jcomic.net）；" +
      "②关掉「进章节时探测首图」后重进（某些节点只拦探测请求）；" +
      "③把示例地址贴到浏览器，逐段确认是「目录」「文件名」还是「签名参数」不对。";
    this._log("[图片] " + msg);
    return msg;
  }

  /**
   * 统一路由：接口 ←→ 网页。
   * 只有接口「整轮全挂」（err.jmNoRoute）才降级，业务错误（作品不存在等）原样抛出。
   */
  async _route(apiFn, webFn) {
    const mode = this._webMode();
    const allowWeb = mode !== "off";
    const now = new Date().getTime();

    // 强制网页模式 + 网页刚失败过：直接给缓存的原因，不再每次白等 10 秒超时
    if (mode === "web" && this._webDeadUntil > now) {
      const left = Math.ceil((this._webDeadUntil - now) / 1000);
      throw this._webErr(
        "最近一次失败：" + (this._s(this._webWhy) || "未知") + "（约 " + left + " 秒后可重试）",
        true
      );
    }

    if (allowWeb && this._webFirst()) {
      try {
        const r = await webFn();
        this._markWeb(true);
        return r;
      } catch (e) {
        // 强制网页模式：失败就报错，不再偷偷回退
        if (mode === "web") throw e;
        this._markWeb(false);
        if (e && e.jmWebDown) {
          this._log("[网页线路] 不可用，转回接口线路：" + (this._s(e.message) || "未知"));
        }
      }
    }

    try {
      const r = await apiFn();
      if (this._routeWeb) this._markWeb(false);
      return r;
    } catch (e) {
      if (!allowWeb || !(e && e.jmNoRoute)) throw e;
      this._markWeb(true);
      this._log(
        "[接口线路] 全部不可用 → 改用网页线路（" + this._webBase() + "）：" + (this._s(e.message) || "")
      );
      try {
        return await webFn();
      } catch (we) {
        // 两条通路都挂：把接口侧的可读归因保留下来，不要只剩网页线路的一句
        const err = new Error(
          (this._s(e.message) || "接口线路全挂") + "；网页线路同样失败：" + (this._s(we.message) || "未知")
        );
        err.jmNoRoute = true;
        throw err;
      }
    }
  }

  /* ================================================================
   * 数据 → Comic / ComicDetails
   * ================================================================ */

  /**
   * 图床基地址规范化（接口线路用）。
   * 这一步是「图 404」的头号来源：img_host 常见几种脏形态——
   *   · 没有协议（`//cdn.x.com` / `cdn.x.com`） → 拼出来不是绝对地址，必然取不到；
   *   · 结尾多一条 `/`、或直接给了 `.../media`、`.../media/photos` → 再拼 `/media/photos`
   *     就变成 `/media/media/photos/...`，路径多一层 → 404；
   *   · 带引号 / 尖括号 / 反引号（从文档里复制来的）；
   *   · 给的是数组或对象（`img_host` 偶尔是 `["a","b"]`）。
   * 统一收成「协议 + 主机 + 可选反代路径」，且不带 /media 尾巴。
   */
  _imgHost(raw) {
    // 数组 / 桥接 List：取第一个非空项
    const list = this._arr(raw);
    if (list && list.length) {
      for (let i = 0; i < list.length; i++) {
        const one = this._imgHost(list[i]);
        if (one) return one;
      }
      return "";
    }
    if (raw && typeof raw === "object") {
      const f = this._field(raw, "host") || this._field(raw, "url") || this._field(raw, "domain");
      const one = this._imgHost(f);
      return one;
    }

    let s = this._s(raw).trim();
    if (!s) return "";
    // 去引号 / 尖括号 / 反引号 / HTML 实体
    s = s.replace(/^[\s"'`<>]+/, "").replace(/[\s"'`<>]+$/, "");
    s = s.replace(/&amp;/gi, "&");
    if (!s || s === "null" || s === "undefined") return "";

    if (s.indexOf("//") === 0) s = "https:" + s;
    else if (!/^https?:\/\//i.test(s)) s = "https://" + s.replace(/^\/+/, "");

    // 去 user@ 段
    s = s.replace(/^(https?:\/\/)[^/@]+@/i, "$1");
    // 折叠路径里的重复斜杠（`://` 保留）
    s = s.replace(/([^:])\/{2,}/g, "$1/");
    s = s.replace(/\/+$/, "");
    // 去掉误粘的 /media、/media/albums、/media/photos 尾巴
    s = s.replace(/\/(media(\/(albums|photos|users))?)$/i, "");
    // 再去一次尾斜杠（上面可能刚删掉一层）
    s = s.replace(/\/+$/, "");

    if (!/^https?:\/\/[^/]+$/i.test(s) && !/^https?:\/\/[^/]+\/.+/i.test(s)) return "";
    return s;
  }

  /** 图床来源标记（诊断用）：custom / setting / default */
  _imgSource() {
    if (this._imgHost(this._setting("imgBase", ""))) return "custom";
    if (this._imgHost(this._imgCdn)) return "setting";
    return "default";
  }

  /** 图床基地址：自定义 > /setting 取回 > 内置兜底 */
  _imgBase() {
    const custom = this._imgHost(this._setting("imgBase", ""));
    if (custom) return custom;
    const cdn = this._imgHost(this._imgCdn);
    if (cdn) return cdn;
    return JM_DEFAULT_IMG;
  }

  /** 作品 id 归一（`jm123` / `123` / 带空白 → 纯数字） */
  _albumId(id) {
    let s = this._s(id).trim();
    if (/^jm\d+$/i.test(s)) s = s.slice(2);
    return s;
  }

  /** 封面地址（站点固定规则：{图床}/media/albums/{id}_3x4.jpg） */
  _coverUrl(id) {
    const aid = this._albumId(id);
    if (!aid) return "";
    return this._imgBase() + "/media/albums/" + aid + "_3x4.jpg";
  }

  /**
   * 正文图片地址：{图床}/media/photos/{epId}/{name}
   * 兼容三种脏数据：直接给完整 URL；给的是 `//host/...`；name 里已经带了 media 前缀。
   */
  _photoUrl(epId, name) {
    let n = this._s(name).trim();
    if (!n) return "";
    if (/^https?:\/\//i.test(n) || n.indexOf("//") === 0) return this._absImg(n);

    n = n.replace(/&amp;/gi, "&").replace(/^\/+/, "");
    // 少数镜像的 images 数组直接给 "media/photos/<id>/<file>" 或 "photos/<id>/<file>"
    if (/^media\//i.test(n)) return this._imgBase() + "/" + n;
    if (/^photos\//i.test(n)) return this._imgBase() + "/media/" + n;
    return this._imgBase() + "/media/photos/" + this._s(epId).trim() + "/" + n;
  }

  /** 章节 images[] → 图片地址列表（保序去重，跳过空项） */
  _apiPhotos(epId, names) {
    const list = this._arr(names);
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const u = this._photoUrl(epId, list[i]);
      if (!u) continue;
      if (out.indexOf(u) >= 0) continue;
      out.push(u);
    }
    return out;
  }

  /**
   * 接口线路的图床自检：探首图，失败时按图床来源决定下一步
   *   custom（用户自填 imgBase） → 不动设置，只写日志（用户可能就是要用这个域）
   *   setting（/setting 的 img_host） → 退回内置兜底图床重试一次，成功则切换
   *   default → 已经是兜底，直接返回并写日志
   */
  async _apiImgFix(epId, names, images) {
    if (!images.length || !this._setting("imgProbe", true)) return images;

    const headers = this._imgHeaders();
    const first = images[0];
    const r1 = await this._checkImg(first, "api|" + this._hostOf(first), headers, "章节首图");
    if (r1.ok) return images;

    const src = this._imgSource();
    this._log(
      "[图片] 接口图床不可用（来源 " +
        src +
        "，HTTP " +
        r1.status +
        "，referer=" +
        (headers.referer || "无") +
        "）：" +
        this._imgBase() +
        " · 示例 " +
        this._brief(first, 110)
    );

    if (src !== "setting") return images;

    // img_host 不可用：临时清空，退回内置兜底图床再试一次
    const saved = this._imgCdn;
    this._imgCdn = "";
    const alt = this._apiPhotos(epId, names);
    const r2 = await this._checkImg(
      alt.length ? alt[0] : "",
      "api|" + this._hostOf(alt.length ? alt[0] : ""),
      headers,
      "章节首图·兜底"
    );
    if (r2.ok) {
      this._log("[图片] 图床切换：img_host 404 → 内置 " + this._imgBase() + " 可读，本章改用兜底图床");
      return alt;
    }
    this._imgCdn = saved;
    this._log("[图片] 兜底图床同样不可用（HTTP " + r2.status + "），保留原图床地址");
    return images;
  }

  /**
   * 图片地址通用规范化：补协议、解 HTML 实体、去重复拼接、保留查询串（签名参数不能丢）。
   * 返回 "" 表示这地址无效（data: / blob: / 空）。
   */
  _absImg(raw) {
    let s = this._s(raw).trim();
    if (!s) return "";
    s = s.replace(/&amp;/gi, "&");
    if (s.indexOf("data:") === 0 || s.indexOf("blob:") === 0) return "";

    if (s.indexOf("//") === 0) s = "https:" + s;
    else if (!/^https?:\/\//i.test(s)) {
      // 省略协议的 "img.jcomic.net/xxx"
      if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(s)) s = "https://" + s;
      else s = this._webBase() + (s.charAt(0) === "/" ? s : "/" + s);
    }

    // 重复拼接：https://a.com/https://a.com/media/... → 只留后一段（查询串原样保留）
    const qi = s.indexOf("?");
    let head = qi >= 0 ? s.slice(0, qi) : s;
    const tail = qi >= 0 ? s.slice(qi) : "";
    const again = head.indexOf("http", 1);
    if (again > 0) head = head.slice(again);
    // 折叠路径重复斜杠（不动 `://`，不动查询串）
    head = head.replace(/([^:])\/{2,}/g, "$1/");

    return head + tail;
  }

  /** 取 URL 的主机名（诊断 / 缓存 key 用） */
  _hostOf(url) {
    const s = this._s(url);
    const m = s.match(/^https?:\/\/([^/?#]+)/i);
    return m && m[1] ? m[1].toLowerCase() : "";
  }

  /**
   * 图片可用性探测：只关心 HTTP 状态（不解析内容）。
   * 结果按 key 缓存：成功 10 分钟、失败 60 秒，避免每章节都多打一个请求。
   */
  async _checkImg(url, key, headers, label) {
    const u = this._s(url);
    if (!u) return { ok: false, status: 0, why: "图片地址为空", at: new Date().getTime(), url: "" };

    const now = new Date().getTime();
    const ck = this._s(key) || this._hostOf(u);
    const hit = this._imgCache[ck];
    if (hit && now - this._num(hit.at, 0) < (hit.ok ? JM_IMG_KEEP : JM_IMG_KEEP_BAD)) return hit;

    let status = 0;
    let why = "";
    try {
      const res = await this._raceTimeout(Network.get(u, headers), JM_IMG_TIMEOUT, label || "图片");
      status = res && typeof res.status === "number" ? res.status : 0;
      if (!status) why = "无 HTTP 状态（连接被拦截/未返回）";
    } catch (e) {
      const info = this._netCat(this._s(e && e.message));
      status = 0;
      why = info.why;
    }

    const rec = {
      ok: status === 200,
      status: status,
      why: status === 200 ? "" : why || this._httpWhy(status, this._httpCat(status)),
      at: new Date().getTime(),
      url: u
    };
    this._imgCache[ck] = rec;
    // 日志把「哪张图 + 什么状态 + 带了什么 Referer」放在一行，真机一眼能看出是哪段不对
    const ref = headers && headers.referer ? "referer=" + headers.referer : "无 referer";
    this._log(
      "[图片] " +
        (label || "首图") +
        " → HTTP " +
        status +
        (rec.ok ? " · 可读" : " · " + rec.why) +
        " · " +
        ref +
        " · " +
        this._brief(u, 110)
    );
    return rec;
  }

  /** 图片 Referer：自定义图床给同站引用，内置接口图床对齐 APP 的 localhost */
  _imgReferer() {
    if (this._imgHost(this._setting("imgBase", ""))) {
      const base = this._imgHost(this._setting("imgBase", ""));
      if (base) return base + "/";
    }
    return "https://localhost/";
  }

  /**
   * 图片请求头：对齐 APP webview。
   * Referer 默认带上（防盗链兼容），可在设置里关掉；Accept 只声明图片类型，
   * 不带接口用的 token —— 图床与接口域可能不是同一套校验。
   * `x-requested-with` 与现网 APP 图片请求一致，部分节点会校验它。
   */
  _imgHeaders() {
    const h = {
      "user-agent": JM_UA,
      accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8",
      "x-requested-with": JM_APP_PKG
    };
    if (this._setting("imgReferer", true)) h.referer = this._imgReferer();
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

    return await this._route(
      async () => {
        const data = await this._getObj(
          "/categories/filter?o=" + encodeURIComponent(o) + "&c=" + encodeURIComponent(c) + "&page=" + p,
          "分类列表"
        );

        const comics = this._collect(this._arr(this._field(data, "content")), (e) => this._comicFrom(e));
        const total = this._num(this._field(data, "total"), 0);
        let maxPage = total > 0 ? Math.ceil(total / JM_PAGE_SIZE) : 1;
        if (maxPage < p) maxPage = p;
        return { comics: comics, maxPage: maxPage };
      },
      // 网页线路没有排序参数，只按 /cat/<分类> 分页（排序退化为站点默认顺序）
      async () => await this._webList(c, p)
    );
  }

  /* ================================================================
   * 探索页（3 栏，标题统一「禁漫天堂·」前缀）
   * ================================================================ */

  explore = [
    {
      // 最近更新：接口 o=mr · 网页 /cat/最近更新
      title: "禁漫天堂·最近更新",
      type: "multiPageComicList",
      load: async (page) => await this._filter("mr", "0", page)
    },
    {
      // 同人：接口 c=doujin · 网页 /cat/同人
      title: "禁漫天堂·同人",
      type: "multiPageComicList",
      load: async (page) => await this._filter("mr", "doujin", page)
    },
    {
      // 短篇：接口 c=short · 网页 /cat/短篇
      title: "禁漫天堂·短篇",
      type: "multiPageComicList",
      load: async (page) => await this._filter("mr", "short", page)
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
        // 网页站没有排行分区：降级为「最近更新」（_filter 内部会按当前线路切换）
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

      return await this._route(
        async () => {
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
        },
        async () => await this._webSearch(kw, p)
      );
    }
  };

  /* ================================================================
   * 详情 / 章节 / 图片
   * ================================================================ */

  comic = {
    // 数字 / jm 前缀 = 接口线路作品；w_ 前缀 = 网页线路作品（标题即 id）
    idMatch: "^(w_.+|\\d+|jm\\d+)$",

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
        "www.cdnntr.cc",
        "jcomic.net"
      ],

      /**
       * 接口线路：/album/123 · /album?id=123 → "123"
       * 网页线路：/eps/<作品名> · /page/<作品名>/<话号> → "w_<作品名>"
       * 章节链接一律返回 null（由 loadEp 处理）
       */
      linkToId: (url) => {
        const s = this._s(url);
        if (!s) return null;

        // 网页线路
        if (/jcomic\.net/i.test(s)) {
          const m = s.match(/\/(?:eps|page)\/([^/?#]+)/i);
          if (!m || !m[1]) return null;
          const t = this._clean(this._webDecode(m[1]));
          return t ? JM_WEB_PREFIX + t : null;
        }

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
      const raw = this._s(id).trim();

      // 网页线路的作品：id 是作品名（w_ 前缀），直接走 HTML 详情页
      if (this._isWebId(raw)) return await this._webInfo(raw);

      let aid = raw;
      if (aid.indexOf("jm") === 0) aid = aid.slice(2);
      if (!/^\d+$/.test(aid)) throw new Error("禁漫天堂：作品 ID 非法：" + this._s(id));

      // 已经确定走网页线路时，数字 id 无法映射到网页站（那边用作品名做 id）。
      // 与其再去撞 8 条已失效的接口域，不如直接说清楚怎么进来。
      if (this._webFirst()) {
        throw new Error(
          "禁漫天堂：当前走网页线路（jcomic.net），数字作品 ID " +
            aid +
            " 无法定位到该站作品；请从「最近更新 / 搜索」列表重新打开该作品。"
        );
      }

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
      // 网页线路：/page/<作品名>/<话号>
      if (this._isWebId(comicId) || this._isWebId(epId)) {
        return await this._webEp(comicId, epId);
      }

      let eid = this._s(epId).trim();
      if (eid.indexOf(JM_EP_PREFIX) === 0) eid = eid.slice(JM_EP_PREFIX.length);
      if (!/^\d+$/.test(eid)) return { images: [] };

      const data = await this._getObj("/chapter?id=" + eid, "章节图片");
      const names = this._arr(this._field(data, "images"));
      let images = this._apiPhotos(eid, names);
      if (!images.length) {
        throw new Error("禁漫天堂：该章节没有返回图片（epId " + eid + "）");
      }
      // 图床可能不可用（img_host 给错域 / 镜像不带图）：探首图，必要时退回内置图床
      images = await this._apiImgFix(eid, names, images);
      return { images: images };
    },

    /**
     * 正文图片：按 epId 判定是否需要「切片还原」。
     * 返回 { url, headers, modifyImage? }，不需要还原时不带 modifyImage。
     */
    onImageLoad: (url, comicId, epId) => {
      // 统一做一次地址规范化：补协议、解 &amp;、去重复拼接；
      // 查询串（签名 X-Amz-*）必须原样保留，否则一定 403/404。
      const u = this._absImg(url);

      // 网页线路的图（jcomic 图床 / w_ 前缀 id）：只补该站 Referer，
      // 且**不做切块还原** —— 那边给的是正常顺序的原图。
      if (this._isWebId(comicId) || this._isWebId(epId) || u.indexOf("jcomic.") >= 0) {
        // 直链（img.jcomic.net）已被站方做成「假地址」，走到这里说明签名地址也没拿到；
        // 记一条日志，方便真机判断到底是哪一段不对。
        if (u.indexOf(JM_WEB_IMG_DIRECT) >= 0) {
          this._log("[图片] 正文图仍是直链（已确认 404）：" + this._brief(u, 110) + "，建议开启「网页图片用签名地址」");
        }
        return { url: this._webImgRewrap(u), headers: this._webImageHeaders() };
      }

      const out = { url: u, headers: this._imgHeaders() };
      let eid = this._s(epId).trim();
      if (eid.indexOf(JM_EP_PREFIX) === 0) eid = eid.slice(JM_EP_PREFIX.length);

      const num = this._scrambleNum(eid, this._pictureName(u));
      // gif 为动图，切块还原会破坏动画，直接跳过
      if (num > 1 && !/\.gif(\?|$)/i.test(u)) {
        out.modifyImage = this._modifyImageCode(num);
      }
      return out;
    },

    /** 封面 / 缩略图：网页线路与接口线路的图床头不同，按域名切换 Referer */
    onThumbnailLoad: (url) => {
      const u = this._absImg(url);
      if (u.indexOf("jcomic.") >= 0) {
        return { url: this._webImgRewrap(u), headers: this._webImageHeaders() };
      }
      return { url: u, headers: this._imgHeaders() };
    },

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
