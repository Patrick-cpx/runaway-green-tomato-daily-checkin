# 暴走绿番茄每日打卡 · Runaway Green Tomato Daily Check-in

极氪 App 每日自动打卡：**签到 → 步数上报 → 阅读文章 → 每周点赞 → 复查领奖**，跑在 **GitHub Actions** 上。
零服务器、零 root、零抓包、零常开设备。

An automated daily check-in for the ZEEKR app, running on GitHub Actions — no server, no root, no traffic capture.

> 本仓库是一条 **手机号 + 短信验证码换 Token → 云端定时执行 → 微信 / Bark 收结果** 的完整方案（下称 V3）。
> 它不是某个上游仓库的镜像，而是把几份开源实现里最实用的部分揉到一起后、真机跑通的版本。
> 各部分的出处见 [为什么是「揉合」的](#为什么是揉合的) 与 [来源与致谢](#来源与致谢)。

---

## 它解决什么问题

| 不想做的事 | 本项目的做法 |
| --- | --- |
| 不想买云服务器 / 不想挂一台常开的机器 | 交给 GitHub Actions（公开仓库的 Actions 分钟数不计费） |
| 不想 root、不想装 CA 证书、不想折腾抓包 | 用手机号 + 短信验证码直接换 Token，全程不碰代理 |
| 不想每天手动点一遍 | 三个时段按概率触发 + 随机延迟，模拟真人作息 |
| 不想不知道成没成 | 微信（WxPusher）或 Bark 推送，安卓 / iOS 都能收 |
| 不想换手机就失效 | 逻辑和凭证都在云端，换机只需重跑一次登录（甚至什么都不用做） |

---

## 每日流程

1. **一次性换 Token**：`run/login.js` 用手机号 + 短信验证码登录，拿到的 Token 签发平台是 `MINI`（微信小程序身份），实测有效期约 **364 天**。
2. **存进 Secret**：把 Token 填进仓库的 `ZEEKR_TOKEN`，不写进任何文件、不写进代码。
3. **三场定时触发**：北京时间 **07:30 / 12:00 / 19:30**（对应 cron `30 23` / `0 4` / `30 11`，UTC）。
4. **过闸门**：每场先抽签（40% / 50% / 100%），命中后随机等 15~1785 秒，再检查当日锁——今天已经成功过就静默退出。
5. **执行打卡**：`dist/zeekr.js` 完成签到、随机步数上报、阅读文章、每周点赞，并多轮复查把延迟入账的碎片 / 能量球 / 极值 / 七日奖励领干净。
6. **推送结果**：成功、失败、未领净都会推一条；当天成功即落锁，失败或未领净不落锁，留给下一场重试。

---

## 特性

- **拟人化调度**：三场概率 40% / 50% / 100%，每场附带随机延迟，晚间场兜底，避免固定时刻的机器人特征。
- **当日锁**：`state/last-success.json` 记录最后一次成功日期，通过 Actions cache 在多次运行之间传递；成功一次后当天不再重复跑。
- **步数随机**：默认每次在 15000~25000 之间取值，可配置。
- **处理「奖励延迟入账」**：碎片 / 能量球是任务完成后延迟到账的，`ZEEKR_POLL=1` 会多轮复查（实测约 4 轮、3 分钟领净）。
- **双推送通道**：WxPusher（微信公众号，安卓 + iOS 通用，推荐）/ Bark（iOS 原生）。
- **凭证不落盘**：Token 只存在 GitHub Secret 里，`.env` 已被 `.gitignore` 忽略，仓库中不含任何账号凭证。
- **登录不顶号**：走小程序身份，与手机 App 并存，不会把你 App 挤下线。

---

## 快速开始

### 1. 换 Token（在任意一台装了 Node.js 的机器上跑一次）

```bash
node run/login.js key                                  # 自检：公钥 / RSA / 签名（不发短信）
node run/login.js send --phone 13800138000             # 发验证码
node run/login.js verify --phone 13800138000 --code 1234 --show-token
```

最后一步会打印 Token，并自动做一次身份自检（查一次用户信息）。**想顺手验证打卡效果**，加 `--run` 参数即可跑一次签到。

### 2. 建仓库并上传

新建一个 **Public** 仓库（公开仓库的 Actions 不计分钟数），把仓库内容全部上传。
注意 `.github` 是隐藏目录，别漏——没有它就没有定时任务。

### 3. 配置 Secret

仓库 → Settings → Secrets and variables → Actions → New repository secret：

| Name | 值 | 必填 |
| --- | --- | --- |
| `ZEEKR_TOKEN` | 上一步打印的 Token（含 `Bearer ` 前缀） | ✅ |
| `WXPUSHER_SPT` | WxPusher 应用里 `SPT_` 开头的简单推送令牌 | 二选一 |
| `BARK_KEY` | Bark App 里的设备 key | 二选一 |

### 4. 手动跑一次验收

Actions → `极氪每日任务` → Run workflow。
日志里出现 `📲 微信推送成功`（或 Bark 成功）、且手机收到推送，就算通了。之后不用再管。

---

## 参数

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `ZEEKR_TOKEN` | — | 必填，小程序身份 Token |
| `WXPUSHER_SPT` | — | WxPusher 简单推送令牌，与 Bark 二选一 |
| `BARK_KEY` / `BARK_SERVER` / `BARK_GROUP` | — / `https://api.day.app` / — | Bark 通道 |
| `ZEEKR_STEPS` | `15000-25000` | 上报步数区间 |
| `ZEEKR_DAILYSTEPS` | `1` | 是否上报步数 |
| `ZEEKR_POLL` | `1` | 是否多轮复查领奖 |
| `ZEEKR_TAG` | 由场次决定 | 推送标题后缀（早间场 / 午间场 / 晚间场 / 手动触发） |
| `SLOT_INDEX` | 由 cron 决定 | 1/2/3 对应三场，0 或空表示立即执行 |
| `SLOT_CHANCE` | `0.4,0.5,1` | 三场各自的中签概率 |
| `MIN_DELAY` / `MAX_DELAY` | `15` / `1785` | 中签后的随机延迟区间（秒） |
| `FORCE` | — | 置 1 绕过当日锁 |
| `DRY` | — | 置 1 只打印闸门决策，不执行 |

---

## 为什么是「揉合」的

这条流水线没有一行是从零发明的，三份开源实现的取舍很清楚：

| 模块 | 出处 |
| --- | --- |
| Bark 推送、GitHub Actions 定时、早中晚三场拟人化时段的思路 | [zfnu/zeekr-daily-checkin](https://github.com/zfnu/zeekr-daily-checkin) |
| 手机号 + 短信验证码登录换 Token、`MINI` 小程序身份、RSA 加密手机号与请求签名、WxPusher 微信推送 | [yixunwl/zeekr-checkin-panel](https://github.com/yixunwl/zeekr-checkin-panel) |
| 签到 / 步数 / 阅读 / 每周点赞 / 奖励领取的底层实现与多客户端 SDK | [m20104600/zeekr-checkin](https://github.com/m20104600/zeekr-checkin) |
| 本项目新增 | Node 侧通知队列（Bark + WxPusher 双通道）、时段闸门 `run/slot.js`、登录工具 `run/login.js`、当日锁与 Actions 工作流、`MINI` 身份自动跟随 |

三者的差别简单说：zfnu 版证明了「云端 + 推送 + 拟人化」这条路可行，但 Token 要自己抓、Actions 里状态文件不落地；yixunwl 面板版解决了「不抓包也能拿 Token」，代价是必须有一台常开的机器跑 Flask。本项目把**前者的运行方式**和**后者的登录方式**拼起来，去掉了两者各自的硬伤。

---

## 来源与致谢

- [**zfnu/zeekr-daily-checkin**](https://github.com/zfnu/zeekr-daily-checkin) — 感谢作者 **zfnu**。本项目沿用了它「Bark 推送 + GitHub Actions + 早中晚三场随机时段」的整体设计，闸门的概率与延迟思路也来自这里。
- [**yixunwl/zeekr-checkin-panel**](https://github.com/yixunwl/zeekr-checkin-panel) — 感谢作者 **yixunwl**。本项目沿用了它的手机号 + 短信验证码登录流程、`MINI` 小程序身份所需的请求头、RSA 加密手机号与 `x_ca_sign` 签名方式，以及 WxPusher 推送接口。
- [**m20104600/zeekr-checkin**](https://github.com/m20104600/zeekr-checkin) — 感谢作者 **m20104600**。签到、步数、任务、领取这些业务逻辑以及多客户端 Mock SDK 都是它的实现，本项目在其基础上加了 Node 通知与时段闸门。

如果原作者不希望自己的实现被这样复用，请开 issue，我会立刻调整或下线相关内容。

---

## 其他运行方式（保留但非主线）

仓库里仍保留上游的多客户端产物，需要时可以照旧用：

- `dist/zeekr.js` — Quantumult X / Loon / Stash / Surge / Node.js
- `dist/zeekr.egern.js` — Egern
- `dist/zeekr.qinglong.js` 与 `qinglong/` — 青龙多账号
- `configs/` — 各客户端配置与 Token 抓取规则
- `README.upstream.md` — 上游原版说明，留档备查

本项目的默认路径只有一条：**GitHub Actions + `dist/zeekr.js`**。

---

## 免责声明

仅供个人学习与自动化研究使用。使用本仓库即表示你自行承担账号、服务条款与数据方面的全部风险；请勿用于商业用途或大规模滥用。Token 等同于账号凭证，请勿提交到任何公开位置。

## License

[MIT](./LICENSE)，沿用上游许可。
