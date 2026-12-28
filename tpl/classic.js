/**
 * 极氪汽车每日自动签到 · 多客户端通用版
 * 适用：Quantumult X（[task_local]）/ Loon / Stash / Surge / Node.js / 青龙（单账号）
 * 零依赖：SHA1、base64 全部用纯 JS 实现，不依赖 crypto / Buffer / fetch
 *
 * ── 用法 ──────────────────────────────────────────────────────────────
 * 1) 本地脚本：把 Token 填进下面的 ZEEKR_DEFAULT_CONFIG
 * 2) 远程脚本（推荐，Token 不进公网）：Token 走客户端参数
 *      QX    : script 的 # 参数（# 后面不会发到服务器）
 *      Loon  : argument="ZEEKR_TOKEN=*** xxx,ZEEKR_TAG=凌晨场"
 *      Stash : argument: '{"ZEEKR_TOKEN":"Bearer xxx","ZEEKR_TAG":"凌晨场"}'
 *      Surge : argument=%ZEEKR_TOKEN%;%ZEEKR_TAG% 或 argument="ZEEKR_TOKEN=*** xxx"
 * 2b) 或者完全不填 Token —— 配一条抓取规则（见 configs/），打开极氪 App 点一下：
 *      手机端自动把 Authorization 存进客户端持久化存储（键名 zeekr_val），
 *      并弹一条通知；通知里带完整 Token，**青龙没法自动抓，复制那行过去即可**。
 *      不想在通知里显示 Token：CAPSHOW=0（仍会存起来，定时任务照常用）。
 * 3) 参数：MODE=all|sign|claim  POLL=0|1  WAITS=45,60,75  SETTLE=180  MAX=600
 *          STEPS=10000|off    TAG=凌晨场    LIKE=1    NOTIFY=0    CAPSHOW=0    VERBOSE=1
 *          WALKTHRESHOLD=0（默认不积攒）；设置 2000 可按门槛积攒，跨天有效期待验证。
 *          前缀 ZEEKR_ 可有可无，大小写不敏感
 *
 * ── 为什么默认「只查一轮」────────────────────────────────────────────
 * 极氪的碎片/能量球是异步入账的（任务做完后 1~3 分钟才可领）。
 * 各客户端对脚本执行时长有限制，所以这里默认快跑（约 10~20 秒）：
 *   cron A：MODE=all    （签到 + 步数 + 任务 + 领一轮）
 *   cron B：MODE=claim  （10 分钟后只领取，收掉延迟入账的部分）
 * 客户端超时足够宽（Loon/Stash/Egern/青龙 可设 300~600 秒）时，
 * 也可以只留一条 cron，用 POLL=1 让脚本自己轮询到领完。
 */

/* ── 也可以直接把参数写在这里（本地脚本用法；远程脚本千万别写 Token！） ── */
var ZEEKR_DEFAULT_CONFIG = {
  // ZEEKR_TOKEN: "Bearer eyJhbGciOi...",
  // ZEEKR_MODE: "all",
  // ZEEKR_TAG: "凌晨场",
  // ZEEKR_POLL: "0",
  // ZEEKR_STEPS: "10000",   // 或 "off"
};

/* ================= 以下为逻辑，一般不需要修改 ================= */

/*__CORE__*/

/* ================= 运行时适配（QX / Loon / Stash / Surge / Node） ============ */

(function () {
  var isNode =
    typeof process !== "undefined" &&
    process.versions &&
    !!process.versions.node;
  var hasTask =
    typeof $task !== "undefined" && $task && typeof $task.fetch === "function";
  var hasHttpClient =
    typeof $httpClient !== "undefined" && $httpClient !== null;
  var platform = "Node";
  if (hasTask) platform = "Quantumult X";
  else if (hasHttpClient) {
    if (
      typeof $environment !== "undefined" &&
      $environment &&
      ($environment["stash-build"] || $environment["stash-version"])
    )
      platform = "Stash";
    else if (typeof $loon !== "undefined") platform = "Loon";
    else platform = "Loon/Stash/Surge";
  } else if (!isNode) platform = "未知客户端";

  function merge(target, obj) {
    if (!obj || typeof obj !== "object") return target;
    for (var k in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
      var val = obj[k];
      if (val === undefined || val === null || val === "") continue;
      target[k] = val;
    }
    return target;
  }

  function parseArgString(str) {
    var out = {};
    str = String(str).trim();
    if (!str) return out;
    if (str.charAt(0) === "{") {
      try {
        var o = JSON.parse(str);
        if (o && typeof o === "object") return o;
      } catch (e) {}
    }
    var parts = str.split(/[&\n\r]+/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (!p) continue;
      var idx = p.indexOf("=");
      var key = idx < 0 ? p : p.slice(0, idx).trim();
      var val = idx < 0 ? "1" : p.slice(idx + 1).trim();
      try {
        val = decodeURIComponent(val);
      } catch (e2) {}
      if (key) out[key] = val;
    }
    return out;
  }

  var env = {};
  merge(env, ZEEKR_DEFAULT_CONFIG);

  // Node / 青龙：环境变量
  if (isNode && process.env) {
    for (var pe in process.env) {
      if (!Object.prototype.hasOwnProperty.call(process.env, pe)) continue;
      if (/^ZEEKR/i.test(pe)) env[pe] = process.env[pe];
    }
  }

  // Loon / Stash / Surge：$argument
  try {
    if (typeof $argument !== "undefined" && $argument) {
      if (typeof $argument === "object") merge(env, $argument);
      else merge(env, parseArgString($argument));
    }
  } catch (e3) {}

  // Loon：$environment.params
  try {
    if (
      typeof $environment !== "undefined" &&
      $environment &&
      $environment.params
    ) {
      if (typeof $environment.params === "object")
        merge(env, $environment.params);
      else merge(env, parseArgString($environment.params));
    }
  } catch (e4) {}

  // Quantumult X：URL # 参数（不会发到服务器）
  try {
    if (
      typeof $environment !== "undefined" &&
      $environment &&
      $environment.variables
    ) {
      for (var vk in $environment.variables) {
        if (!Object.prototype.hasOwnProperty.call($environment.variables, vk))
          continue;
        var vv = $environment.variables[vk];
        if (typeof vv === "string") {
          try {
            vv = decodeURIComponent(vv);
          } catch (e5) {}
        }
        env[vk] = vv;
      }
    }
  } catch (e6) {}

  function http(o) {
    return new Promise(function (resolve, reject) {
      if (hasTask) {
        var qxReq = { url: o.url, method: o.method, headers: o.headers };
        if (o.body !== null && o.body !== undefined) qxReq.body = o.body;
        if (o.method === "GET") delete qxReq.body;
        qxReq.opts = {
          redirection: true,
          "skip-cert-verify": false,
          "auto-cookie": false,
        };
        $task.fetch(qxReq).then(
          function (r) {
            resolve({ status: r.statusCode, headers: r.headers, body: r.body });
          },
          function (e) {
            reject(
              new Error("请求失败: " + ((e && (e.error || e.message)) || e))
            );
          }
        );
        return;
      }
      if (hasHttpClient) {
        var req = { url: o.url, method: o.method, headers: o.headers };
        if (o.body !== null && o.body !== undefined) req.body = o.body;
        if (o.timeoutMs) {
          // Loon 的 $httpClient.timeout 单位是毫秒（默认 5000）。
          // Surge / Stash 沿用秒。传成 20 时 Loon 会在 20 毫秒就报 Request timeout。
          req.timeout =
            platform === "Loon"
              ? Math.max(1, Math.round(o.timeoutMs))
              : Math.max(1, Math.round(o.timeoutMs / 1000));
        }
        var fn =
          String(o.method || "GET").toUpperCase() === "GET"
            ? $httpClient.get
            : $httpClient.post;
        if (typeof fn !== "function") {
          reject(new Error("当前客户端不支持该请求方法"));
          return;
        }
        fn(req, function (err, resp, data) {
          if (err) {
            reject(new Error("请求失败: " + err));
            return;
          }
          resolve({
            status: (resp && resp.status) || 0,
            headers: (resp && resp.headers) || {},
            body: data,
          });
        });
        return;
      }
      if (isNode && typeof fetch === "function") {
        var ctrl =
          typeof AbortController === "function" ? new AbortController() : null;
        var timer = null;
        if (ctrl && o.timeoutMs)
          timer = setTimeout(function () {
            ctrl.abort();
          }, o.timeoutMs);
        fetch(o.url, {
          method: o.method || "GET",
          headers: o.headers,
          body:
            o.body === null || o.body === undefined ? undefined : o.body,
          signal: ctrl ? ctrl.signal : undefined,
        })
          .then(function (r) {
            return r.text().then(function (txt) {
              if (timer) clearTimeout(timer);
              resolve({ status: r.status, headers: {}, body: txt });
            });
          })
          .catch(function (e) {
            if (timer) clearTimeout(timer);
            reject(e);
          });
        return;
      }
      reject(new Error("当前运行环境没有可用的 HTTP 客户端"));
    });
  }

  /* ── Node / GitHub Actions / 青龙 的通知：Bark 与 WxPusher（微信） ────────
   * 手机客户端有 $notify，Node 环境什么都没有。这里把通知先入队，
   * 主流程结束前用 https 模块逐条发出去，然后才退出进程。
   * 两个通道可以同时开，也可以只开一个（换手机只用改「收推送的那个 App」）：
   *   Bark      BARK_KEY       Bark App 首页链接里的 key
   *             BARK_SERVER    默认 https://api.day.app
   *             BARK_GROUP     默认「极氪」、BARK_ICON 可选
   *   WxPusher  WXPUSHER_SPT   以 SPT_ 开头，微信关注「WxPusher」服务号即可收到
   * 两个都没配时只把标题写进日志，不报错，方便本机调试。
   * ─────────────────────────────────────────────────────────────────── */
  var ZEEKR_NODE_NOTIFY = [];

  function zeekrEnv(name) {
    try {
      if (typeof process === "undefined" || !process.env) return "";
      return String(process.env[name] || process.env["ZEEKR_" + name] || "").trim();
    } catch (e) {
      return "";
    }
  }

  function zeekrNodeChannels() {
    var out = [];
    var bk = zeekrEnv("BARK_KEY");
    var spt = zeekrEnv("WXPUSHER_SPT");
    if (bk) out.push({ kind: "bark", label: "Bark", key: bk });
    if (spt) out.push({ kind: "wxpusher", label: "WxPusher", spt: spt });
    return out;
  }

  function zeekrNodePostJson(url, payload, cb) {
    var settled = false;
    var finish = function (status, result) {
      if (settled) return;
      settled = true;
      if (cb) cb(status, result);
    };
    try {
      var parsed = new URL(url);
      var mod = parsed.protocol === "http:" ? require("http") : require("https");
      var data = JSON.stringify(payload);
      var req = mod.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === "http:" ? 80 : 443),
          path: (parsed.pathname || "/") + (parsed.search || ""),
          method: "POST",
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": Buffer.byteLength(data),
          },
          timeout: 12000,
        },
        function (res) {
          var chunks = "";
          res.setEncoding("utf8");
          res.on("data", function (c) {
            chunks += c;
          });
          res.on("end", function () {
            var result = null;
            try {
              result = JSON.parse(chunks || "null");
            } catch (e) {}
            finish(res.statusCode, result);
          });
        }
      );
      req.on("timeout", function () {
        log("[极氪签到] ⚠️ 推送请求超时");
        req.destroy();
        finish(0, null);
      });
      req.on("error", function (e) {
        log("[极氪签到] ⚠️ 推送请求失败: " + ((e && e.message) || e));
        finish(0, null);
      });
      req.write(data);
      req.end();
    } catch (e) {
      log("[极氪签到] ⚠️ 推送请求异常: " + ((e && e.message) || e));
      finish(0, null);
    }
  }

  /** 往一个通道发一条，cb 在成功/失败后都会调用，保证队列继续 */
  function zeekrSendVia(ch, m, cb) {
    if (ch.kind === "bark") {
      var server = (zeekrEnv("BARK_SERVER") || "https://api.day.app").replace(/\/+$/, "");
      var payload = {
        device_key: ch.key,
        title: m.title,
        body: m.body,
        group: zeekrEnv("BARK_GROUP") || "极氪",
        ttl: 3600,
      };
      var icon = zeekrEnv("BARK_ICON");
      if (icon) payload.icon = icon;
      zeekrNodePostJson(server + "/push", payload, function (status, res) {
        var code = res && res.code ? res.code : status;
        var okCode = status === 200 && code === 200;
        log("[极氪签到] 📲 Bark 推送" + (okCode ? "成功" : "失败（code " + code + "）"));
        cb();
      });
      return;
    }
    // WxPusher 极简推送：成功码是 1000
    zeekrNodePostJson(
      "https://wxpusher.zjiecode.com/api/send/message/simple-push",
      { spt: ch.spt, summary: m.title, content: m.body, contentType: 1 },
      function (status, res) {
        var code = res && res.code ? res.code : status;
        var okCode = status >= 200 && status < 300 && code === 1000;
        log("[极氪签到] 📲 微信推送" + (okCode ? "成功" : "失败（code " + code + "）"));
        cb();
      }
    );
  }

  function zeekrFlushNodeNotify(cb) {
    cb = cb || function () {};
    if (!isNode || !ZEEKR_NODE_NOTIFY.length) return cb();
    var queue = ZEEKR_NODE_NOTIFY.slice();
    ZEEKR_NODE_NOTIFY.length = 0;
    var channels = zeekrNodeChannels();
    if (!channels.length) {
      for (var i0 = 0; i0 < queue.length; i0++)
        log(
          "[极氪签到] 📣 没有配置 BARK_KEY / WXPUSHER_SPT，这条只留在日志里：\n" +
            queue[i0].title +
            "\n" +
            queue[i0].body
        );
      return cb();
    }
    var qi = 0;
    var ci = 0;
    var step = function () {
      if (qi >= queue.length) return cb();
      if (ci >= channels.length) {
        qi++;
        ci = 0;
        return setTimeout(step, 250);
      }
      var ch = channels[ci++];
      zeekrSendVia(ch, queue[qi], function () {
        setTimeout(step, 200);
      });
    };
    step();
  }

  function notify(title, body) {
    try {
      if (typeof $notify === "function") {
        $notify(title, "", body);
        return true;
      }
    } catch (e) {}
    try {
      if (
        typeof $notification !== "undefined" &&
        $notification &&
        typeof $notification.post === "function"
      ) {
        $notification.post(title, "", body);
        return true;
      }
    } catch (e2) {}
    if (isNode) {
      ZEEKR_NODE_NOTIFY.push({
        title: String(title === undefined || title === null ? "" : title),
        body: String(body === undefined || body === null ? "" : body),
      });
      return true;
    }
    return false;
  }

  function log(msg) {
    try {
      if (typeof console !== "undefined" && console.log) console.log(msg);
    } catch (e) {}
  }

  function finish() {
    try {
      if (typeof $done === "function") $done({});
    } catch (e) {}
  }

  /* ── 持久化存储 + Token 自动抓取 ────────────────────────────────────────
   * rewrite/HTTP 脚本上下文（App 请求经 MITM 时触发）：把请求头里的
   * Authorization 存进客户端持久化存储（键名 zeekr_val，与常见极氪脚本通用），
   * 之后定时任务不填 TOKEN 也能跑。
   * 定时任务上下文：env 里没 Token 就用存储里的兜底。
   * ─────────────────────────────────────────────────────────────────── */
  var ZEEKR_STORE_KEY = "zeekr_val";

  function storeRead() {
    try {
      if (typeof $persistentStore !== "undefined" && $persistentStore && $persistentStore.read)
        return $persistentStore.read(ZEEKR_STORE_KEY);
    } catch (e) {}
    try {
      if (typeof $prefs !== "undefined" && $prefs && $prefs.valueForKey)
        return $prefs.valueForKey(ZEEKR_STORE_KEY);
    } catch (e2) {}
    return null;
  }
  function storeWrite(val) {
    try {
      if (typeof $persistentStore !== "undefined" && $persistentStore && $persistentStore.write) {
        $persistentStore.write(val, ZEEKR_STORE_KEY);
        return true;
      }
    } catch (e) {}
    try {
      if (typeof $prefs !== "undefined" && $prefs && $prefs.setValueForKey) {
        $prefs.setValueForKey(val, ZEEKR_STORE_KEY);
        return true;
      }
    } catch (e2) {}
    return false;
  }
  /** 读一个布尔型参数（大小写不敏感、前缀 ZEEKR_ 可有可无） */
  function envFlag(name, def) {
    for (var k in env) {
      if (!Object.prototype.hasOwnProperty.call(env, k)) continue;
      if (zeekrNormKey(k) !== name) continue;
      var v = String(env[k]).trim().toLowerCase();
      if (v === "" || v === "0" || v === "false" || v === "off" || v === "no") return false;
      // 插件参数没被替换（如 ${CAPDEBUG}）时按默认值处理，别把占位符当成 true
      if (v.charAt(0) === "$" || v.charAt(0) === "<") return def;
      return true;
    }
    return def;
  }

  var scriptType = "";
  try {
    if (typeof $script !== "undefined" && $script && $script.type)
      scriptType = String($script.type);
  } catch (eS) {}
  var inRewrite = /request|response|http/i.test(scriptType)
    ? true
    : !scriptType && typeof $request !== "undefined" && !!$request && !!$request.headers;

  if (inRewrite) {
    // Capture control only: never erase saved credentials or gate scheduled tasks.
    if (!envFlag("CAPTURE", true)) {
      log("[极氪签到] 抓取 Token：关（v3.3.1）；保留已保存凭据与签到定时");
      finish();
      return;
    }
    var rawHeaders = ($request && $request.headers) || {};
    var lower = {};
    for (var hk in rawHeaders) {
      if (!Object.prototype.hasOwnProperty.call(rawHeaders, hk)) continue;
      lower[String(hk).toLowerCase()] = rawHeaders[hk];
    }
    var auth = lower["authorization"] || lower["Authorization"] || "";
    var capDebug = envFlag("CAPDEBUG", false);
    var showTokFlag = envFlag("CAPSHOW", true);
    if (capDebug) {
      var u = String(($request && $request.url) || "");
      notify(
        "🔍 极氪抓取调试（命中一条请求）",
        ($request && $request.method ? $request.method : "?") +
          " " +
          u.replace(/^https?:\/\/[^/]+/, "") +
          "\n" +
          (auth ? "带 Authorization ✓" : "没有 Authorization ✗") +
          "\n（把 CAPDEBUG 关掉就不会再弹）"
      );
    }
    if (auth && /^Bearer\s/i.test(String(auth))) {
      var prev = zeekrTokenFromStore(storeRead());
      var back = prev;
      var capturedDevice = lower["device_id"] == null ? "" : String(lower["device_id"]);
      var oldDevice = zeekrDeviceIdFromStore(storeRead());
      if (prev !== auth || (capturedDevice && capturedDevice !== oldDevice)) {
        storeWrite(
          JSON.stringify({
            authorization: auth,
            device_id: capturedDevice || (prev === auth ? oldDevice : ""),
            ts: Date.now(),
          })
        );
        // 回读一次，确认真的写进去了（有些客户端在 request 脚本里不允许写存储）
        back = zeekrTokenFromStore(storeRead());
      }
      var ti = zeekrParseToken(auth);
      var tip =
        "账号 " +
        (ti.accountId || "未知") +
        "，有效期至 " +
        (ti.exp ? zeekrCSTDate(ti.exp) : "未知") +
        "（剩余 " +
        ti.daysLeft +
        " 天）";
      var stored = back === auth;
      var ruleName = "";
      try {
        if (typeof $script !== "undefined" && $script && $script.name) ruleName = String($script.name);
      } catch (e) {}
      log(
        "[极氪签到] 🔐 已抓取 Token: " +
          tip +
          (stored ? "（已存 ✓）" : "（⚠️ 存储写入失败）") +
          (ruleName ? " 规则:" + ruleName : "")
      );
      var captureNotice = prev !== auth || capDebug;
      // Loon's capture switch must also confirm an already-saved Token.
      // Batch repeated API hits without changing other clients' notification policy.
      var captureNoticeAt = Date.now();
      if (platform === "Loon" && !captureNotice) {
        var previousNoticeAt = 0;
        try {
          previousNoticeAt = Number($persistentStore.read("zeekr_loon_cap_notice_at")) || 0;
        } catch (e) {}
        captureNotice = !previousNoticeAt || captureNoticeAt - previousNoticeAt >= 60000 || captureNoticeAt < previousNoticeAt;
      }
      if (captureNotice) {
        if (platform === "Loon") {
          try {
            $persistentStore.write(String(captureNoticeAt), "zeekr_loon_cap_notice_at");
          } catch (e) {}
        }
        var body =
          tip +
          "\n" +
          (stored ? "已存入客户端持久化存储 ✓，定时任务会自动使用" : "⚠️ 存储写入失败：定时任务无法自动使用，请改用参数手填 TOKEN") +
          (ruleName ? "\n触发规则：" + ruleName : "");
        if (showTokFlag) {
          body +=
            "\n\n青龙等无法自动抓取的平台，把这行复制过去当 Token：\n" + auth;
          // Full credentials stay in configured capture notifications only, never logs.
        }
        notify("✅ 极氪 Token 已自动保存", body);
      }
    } else {
      log("[极氪签到] ⚠️ 这条请求没有 Authorization 头，未抓取");
    }
    finish();
    return;
  }

  var tokenSource = zeekrSelectStoredConfig(env, storeRead());
  if (tokenSource === "missing") log("[极氪签到] ⚠️ 缺少 Token：请显式配置 TOKEN/ZEEKR_TOKEN，或打开极氪 App 抓取");

  var RT = {
    platform: platform,
    tokenHint:
      "❌ 缺少 Token：请在客户端参数的 TOKEN/ZEEKR_TOKEN 里填 Bearer Token（或先打开极氪 App 抓一次）",
    tokenSource: tokenSource,
    env: env,
    http: http,
    notify: notify,
    log: log,
    finish: finish,
  };

  function zeekrExit(code) {
    // 先把排队的 Bark 推送发完，再退出进程（Node 下 process.exit 会截断未完成的请求）
    zeekrFlushNodeNotify(function () {
      RT.finish();
      if (isNode) process.exit(code);
    });
  }

  zeekrMain(RT)
    .then(function (r) {
      zeekrExit(isNode && r && r.ok === false ? 1 : 0);
    })
    .catch(function (err) {
      var msg = "❌ 执行异常: " + ((err && err.message) || String(err));
      log("[极氪签到] " + msg);
      notify("❌ 极氪签到异常", msg);
      zeekrExit(1);
    });
})();
