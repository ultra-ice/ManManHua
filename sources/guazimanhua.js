class GuaziManhua extends ComicSource {
    // 1. 基本信息配置
    name = "瓜子漫画"
    key = "guazimanhua"
    version = "1.0.0"
    minAppVersion = "1.0.0"
    url = "https://cdn.jsdelivr.net/gh/ultra-ice/ManManHua@main/sources/guazimanhua.js"

    // 网站基础域名（如果域名变更，方便统一修改）
    baseUrl = "https://www.guazimanhua.com"

    // 通用请求头，模拟正常浏览器防止基础反爬
    get headers() {
        return {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Referer": this.baseUrl + "/"
        }
    }

    // 2. 账号登录模块
    account = {
        login: async (account, pwd) => {
            // 需通过 F12 抓包确认实际的登录接口路径和参数名
            let res = await Network.post(
                `${this.baseUrl}/user/login`, 
                {
                    ...this.headers,
                    "Content-Type": "application/x-www-form-urlencoded"
                },
                `username=${encodeURIComponent(account)}&password=${encodeURIComponent(pwd)}`
            )
            if (res.status !== 200) {
                throw `登录请求失败: HTTP ${res.status}`
            }
            // 假设返回 JSON: { code: 1, msg: "登录成功" }，且 Set-Cookie 自动由 Venera 托管
            let data = JSON.parse(res.body)
            if (data.code === 1 || data.status === 200) {
                return "ok"
            }
            throw data.msg || "账号或密码错误"
        },
        logout: () => {
            Network.deleteCookies(this.baseUrl)
        },
        // 可选：检测是否已登录
        registerWebsite: `${this.baseUrl}/user/reg`
    }

    // 辅助函数：解析通用漫画列表项
    parseComicItem(element) {
        // 常见结构：<li><a href="/comic/123"><img data-original="..." alt="标题"></a>...</li>
        let a = element.querySelector("a")
        let img = element.querySelector("img")
        let titleEl = element.querySelector(".title, h3, .comic-title") || a
        let subTitleEl = element.querySelector(".chapter, .latest, span")

        let href = a?.attributes["href"] || ""
        // 提取纯 ID 或保留相对路径作为 Comic ID
        let id = href.replace(this.baseUrl, "")
        
        // 优先取懒加载图片属性
        let cover = img?.attributes["data-original"] || img?.attributes["data-src"] || img?.attributes["src"] || ""
        if (cover.startsWith("//")) cover = "https:" + cover
        else if (cover.startsWith("/")) cover = this.baseUrl + cover

        return {
            id: id,
            title: titleEl?.text?.trim() || img?.attributes["alt"] || "未知标题",
            subTitle: subTitleEl?.text?.trim() || "",
            cover: cover
        }
    }

    // 3. 探索页面（最新更新、排行榜）
    explore = [
        {
            title: "最近更新",
            type: "multiPageComicList",
            load: async (page) => {
                // 需确认实际的分页 URL 规则，常见如 /update/page/1 或 /list?order=time&page=1
                let url = `${this.baseUrl}/update?page=${page}`
                let res = await Network.get(url, this.headers)
                if (res.status !== 200) throw `HTTP ${res.status}`

                let doc = new HtmlDocument(res.body)
                let items = doc.querySelectorAll(".comic-list li, .mh-list li, .list-comic")
                let comics = items.map(el => this.parseComicItem(el))

                // 判断是否有下一页
                let hasNext = doc.querySelector(".pagination .next, a.next") !== null
                return {
                    comics: comics,
                    maxPage: hasNext ? page + 1 : page
                }
            }
        },
        {
            title: "人气排行",
            type: "multiPageComicList",
            load: async (page) => {
                let url = `${this.baseUrl}/rank?page=${page}`
                let res = await Network.get(url, this.headers)
                if (res.status !== 200) throw `HTTP ${res.status}`

                let doc = new HtmlDocument(res.body)
                let items = doc.querySelectorAll(".rank-list li, .mh-list li")
                let comics = items.map(el => this.parseComicItem(el))

                return {
                    comics: comics,
                    maxPage: page < 10 ? page + 1 : page
                }
            }
        }
    ]

    // 4. 分类配置与加载
    category = {
        title: "分类",
        parts: [
            {
                name: "题材",
                type: "fixed",
                categories: ["全部", "热血", "恋爱", "校园", "玄幻", "科幻", "悬疑", "古风", "都市"],
                itemType: "category",
                // 对应网站 URL 中的参数值（需根据实际网页链接调整）
                categoryParams: ["all", "rexue", "lianai", "xiaoyuan", "xuanhuan", "kehuan", "xuanyi", "gufeng", "dushi"]
            },
            {
                name: "状态",
                type: "fixed",
                categories: ["全部", "连载中", "已完结"],
                itemType: "category",
                categoryParams: ["all", "serial", "completed"]
            }
        ],
        enableRankingPage: false
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            // 拼接分类请求 URL，例如 /category/rexue?page=1
            let tag = param || "all"
            let url = `${this.baseUrl}/category/${tag}?page=${page}`
            let res = await Network.get(url, this.headers)
            if (res.status !== 200) throw `HTTP ${res.status}`

            let doc = new HtmlDocument(res.body)
            let items = doc.querySelectorAll(".comic-list li, .mh-list li")
            let comics = items.map(el => this.parseComicItem(el))

            let hasNext = doc.querySelector(".pagination .next, a.next") !== null
            return {
                comics: comics,
                maxPage: hasNext ? page + 1 : page
            }
        }
    }

    // 5. 搜索功能
    search = {
        load: async (keyword, options, page) => {
            let url = `${this.baseUrl}/search?keyword=${encodeURIComponent(keyword)}&page=${page}`
            let res = await Network.get(url, this.headers)
            if (res.status !== 200) throw `HTTP ${res.status}`

            let doc = new HtmlDocument(res.body)
            let items = doc.querySelectorAll(".search-list li, .mh-list li")
            let comics = items.map(el => this.parseComicItem(el))

            let hasNext = doc.querySelector(".pagination .next, a.next") !== null
            return {
                comics: comics,
                maxPage: hasNext ? page + 1 : page
            }
        }
    }

    // 6. 漫画详情与章节列表
    comic = {
        loadInfo: async (id) => {
            let url = id.startsWith("http") ? id : `${this.baseUrl}${id}`
            let res = await Network.get(url, this.headers)
            if (res.status !== 200) throw `HTTP ${res.status}`

            let doc = new HtmlDocument(res.body)
            
            let title = doc.querySelector("h1, .comic-title")?.text?.trim() || "未知"
            let coverEl = doc.querySelector(".comic-cover img, .info-cover img")
            let cover = coverEl?.attributes["data-original"] || coverEl?.attributes["src"] || ""
            if (cover.startsWith("//")) cover = "https:" + cover
            else if (cover.startsWith("/")) cover = this.baseUrl + cover

            let author = doc.querySelector(".author, .comic-author")?.text?.replace(/作者[:：]/, "")?.trim() || "未知"
            let description = doc.querySelector(".intro, .comic-desc, .summary")?.text?.trim() || ""
            
            // 提取标签
            let tagEls = doc.querySelectorAll(".tags a, .comic-tags span")
            let tags = tagEls.map(el => el.text.trim()).filter(t => t.length > 0)

            // 提取章节列表（注意：部分网站章节是倒序排列，Venera 通常期望正序，可根据需要 .reverse()）
            let chapterEls = doc.querySelectorAll("#chapter-list li a, .chapter-list li a")
            let chapters = new Map()
            for (let el of chapterEls) {
                let epHref = el.attributes["href"] || ""
                let epId = epHref.replace(this.baseUrl, "")
                let epTitle = el.text.trim()
                if (epId) {
                    chapters.set(epId, epTitle)
                }
            }

            return {
                title: title,
                cover: cover,
                subtitle: author,
                description: description,
                tags: {
                    "作者": [author],
                    "标签": tags
                },
                chapters: chapters
            }
        },

        // 7. 加载单话漫画图片
        loadEp: async (comicId, epId) => {
            let url = epId.startsWith("http") ? epId : `${this.baseUrl}${epId}`
            let res = await Network.get(url, this.headers)
            if (res.status !== 200) throw `HTTP ${res.status}`

            let doc = new HtmlDocument(res.body)
            let images = []

            // 情况 A：图片直接写在 HTML 的 <img> 标签中
            let imgEls = doc.querySelectorAll(".comic-page img, #cp_img img, .rd-article-wr img")
            for (let img of imgEls) {
                let src = img.attributes["data-original"] || img.attributes["data-src"] || img.attributes["src"]
                if (src && !src.includes("loading.gif")) {
                    if (src.startsWith("//")) src = "https:" + src
                    else if (src.startsWith("/")) src = this.baseUrl + src
                    images.push(src)
                }
            }

            // 情况 B：如果页面图片是通过内联 JS 数组/JSON 渲染的（国内漫画站极常见）
            if (images.length === 0) {
                let html = res.body
                // 示例正则：匹配类似 var img_data = '["https://...","https://..."]' 或 Base64 编码
                let match = html.match(/var\s+(?:chapterImages|img_list|pages)\s*=\s*(\[.*?\]);/)
                if (match && match[1]) {
                    try {
                        images = JSON.parse(match[1])
                    } catch (e) {
                        console.error("解析内联图片数组失败", e)
                    }
                }
            }

            return {
                images: images
            }
        },

        // 可选：为图片请求单独附加 Referer，防止图床防盗链导致裂图（403）
        onImageLoad: (url, comicId, epId) => {
            return {
                headers: {
                    "Referer": this.baseUrl + "/",
                    "User-Agent": this.headers["User-Agent"]
                }
            }
        }
    }
}