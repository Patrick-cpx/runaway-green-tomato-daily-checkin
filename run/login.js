#!/usr/bin/env node
/**
 * 极氪 Token 获取工具 · 手机号 + 短信验证码（免抓包）
 *
 * 走的是极氪「微信小程序」客户端身份（toc_mini_zeekrlife / app_type=mini /
 * platform=MINI），和手机上 App 是并存的两种入口，登录不会把 App 顶下线。
 * 拿到的 Token 有效期约一年；签名与身份校验规则参考 yixunwl/zeekr-checkin-panel。
 *
 * ── 用法（三步）──────────────────────────────────────────────────────
 *   1) 拉公钥自检（不发短信，先确认网络与加密都正常）
 *        node run/login.js key
 *
 *   2) 发验证码（会真的给这个号码发一条短信）
 *        node run/login.js send --phone 13800138000
 *
 *   3) 用短信里的验证码换 Token（自动写进 .env 的 ZEEKR_TOKEN）
 *        node run/login.js verify --phone 13800138000 --code 1234
 *
 *   想直接看到 Token 文本（拿去填 GitHub Secret）：加 --show-token
 *   想顺便跑一次签到验证：加 --run
 *
 * ── 注意 ─────────────────────────────────────────────────────────────
 *   * 发码时手机号是 RSA 密文，登录时是明文，且必须带 businessType /
 *     paramId / channel=1，否则会返回「未授权此应用登录」（不是验证码错）。
 *   * 发码与登录要复用同一个 deviceId 和 paramId，脚本会自动存到
 *     state/pending-login.json，有效期 30 分钟。
 *   * 这个 Token 的签发平台是 MINI，签到时必须用小程序身份头；
 *     dist/zeekr.js 已支持自动跟随（见 parts/core.js 的 zeekrHeaders）。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");

const ROOT = path.resolve(__dirname, "..");
const BASE = "https://api-gw-toc.zeekrlife.com";
const PATHS = {
  key: "/zeekrlife-app-user/v1/user/pub/secretConfig",
  sms: "/zeekrlife-app-user/v1/user/pub/sms/authCode",
  login: "/zeekrlife-app-user/v1/user/pub/login/mobile",
  info: "/zeekrlife-app-user/v1/user/info/query",
};
const SUCCESS = "000000";
// 签名密钥不是 "H5-SIGN-SECRET-KEY" 这个字面量（那只是 x_ca_key 的键名），
// 而是极氪 H5 前端里那段固定的长串。这里直接从构建产物里读，避免手抄出错。
function loadSignSecret() {
  const candidates = [
    path.join(ROOT, "dist", "zeekr.js"),
    path.join(ROOT, "parts", "core.js"),
  ];
  for (const f of candidates) {
    try {
      const m = fs.readFileSync(f, "utf8").match(/var ZEEKR_SECRET = "([^"]+)"/);
      if (m && m[1] && m[1] !== "__ZEEKR_SECRET__") return m[1];
    } catch (e) {}
  }
  console.log("❌ 读不到签名密钥：请确认 dist/zeekr.js 已构建（先跑 python build.py）");
  process.exit(1);
}
const SIGN_SECRET = loadSignSecret();
// 与手机端一致的 nonce 字符集（去掉易混淆的 I/L/O/V/U 等）
const NONCE_CHARS = "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz1234567890";
// secretConfig 拿不到时的兜底公钥（2026-12 抓取，轮换后自动重新拉取）
const FALLBACK_PUBKEY =
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCMYI4F5KAyEvRWo2DXsjKmSQ6a93bMsaXrxjpWlqoM" +
  "49aADDaorEEv26R9JLExfJb9tCYsqRqgRFqBVUcuo2eEVmkHX3fyGWYrXNWv3nBudKhELlCQVWE2igIF0t" +
  "4mSs4wdZevSDmRosQ1YFOLdsjjnuBi7MfGzYkWdwKMSLIYTwIDAQAB";
const HINTS = {
  "300036": "手机号格式不支持，请填 11 位大陆手机号",
  "300038": "手机号加密失败：极氪公钥可能已轮换，重跑一次会自动重新获取",
  "000007": "刚刚已经发过了，请 60 秒后再试",
  "700001": "验证码不对或已过期",
  "700002": "验证码不对或已过期",
  "000005": "参数不完整，请重填手机号与验证码",
};
const PENDING = path.join(ROOT, "state", "pending-login.json");

/* ---------------- 基础工具 ---------------- */
function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
function flag(name) {
  return process.argv.indexOf("--" + name) >= 0;
}
function randStr(n) {
  let s = "";
  const buf = crypto.randomBytes(n);
  for (let i = 0; i < n; i++) s += NONCE_CHARS[buf[i] % NONCE_CHARS.length];
  return s;
}
// 小程序端 device_id 是 20 位数字
function newDeviceId() {
  let s = String(1 + Math.floor(Math.random() * 8));
  for (let i = 0; i < 19; i++) s += String(Math.floor(Math.random() * 10));
  return s;
}
function sign(nonce, ts) {
  return crypto
    .createHash("sha1")
    .update([SIGN_SECRET, nonce, ts].sort().join(""))
    .digest("hex");
}
function headers(deviceId, token) {
  const ts = String(Date.now());
  const nonce = randStr(15);
  return {
    AppId: "ONEX97FB91F061405",
    app_code: "toc_mini_zeekrlife",
    app_type: "mini",
    platform: "MINI",
    WorkspaceId: "prod",
    Version: "2",
    x_ca_key: "H5-SIGN-SECRET-KEY",
    x_ca_nonce: nonce,
    x_ca_timestamp: ts,
    x_ca_sign: sign(nonce, ts),
    riskTimeStamp: ts,
    riskVersion: "1",
    device_id: deviceId,
    "Content-Type": "application/json;charset=UTF-8",
    Accept: "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    Origin: "https://servicewechat.com",
    Referer: "https://servicewechat.com/wxffa33630a050f2e1/648/page-frame.html",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 " +
      "MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI " +
      "MiniProgramEnv/Windows WindowsWechat/WMPF XWEB/26514",
    Authorization: token || "",
  };
}

function request(method, urlPath, head, bodyObj) {
  return new Promise((resolve) => {
    const data = bodyObj ? JSON.stringify(bodyObj) : null;
    const u = new URL(BASE + urlPath);
    const h = Object.assign({}, head);
    if (data) h["Content-Length"] = Buffer.byteLength(data);
    else delete h["Content-Type"];
    const req = https.request(
      {
        hostname: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method,
        headers: h,
        timeout: 15000,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (e) {
            json = { code: String(res.statusCode), msg: text.slice(0, 200) };
          }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("请求超时"));
    });
    req.on("error", (e) => resolve({ status: 0, json: { code: "ERROR", msg: e.message } }));
    if (data) req.write(data);
    req.end();
  });
}

function hint(json) {
  const code = String((json && json.code) || "");
  return HINTS[code] || (json && json.msg) || ("请求失败（" + code + "）");
}

/* ---------------- RSA：手机号加密 ---------------- */
function encryptPhone(phone, pubKeyB64) {
  const key = crypto.createPublicKey({
    key: Buffer.from(pubKeyB64, "base64"),
    format: "der",
    type: "spki",
  });
  return crypto
    .publicEncrypt(
      { key, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(String(phone), "utf8")
    )
    .toString("base64");
}

async function fetchPublicKey() {
  const r = await request("GET", PATHS.key, headers(newDeviceId()), null);
  const key = ((r.json && r.json.data) || {}).publicKey || "";
  if (String(key).startsWith("MIGf")) return key;
  console.log("⚠️ 没能从 secretConfig 取到公钥，改用内置兜底公钥");
  return FALLBACK_PUBKEY;
}

/* ---------------- .env 写入 ---------------- */
function writeEnvToken(token) {
  const file = path.join(ROOT, ".env");
  let text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const line = "ZEEKR_TOKEN=" + token;
  if (/^ZEEKR_TOKEN=.*$/m.test(text)) {
    text = text.replace(/^ZEEKR_TOKEN=.*$/m, line);
  } else {
    text = (text ? text.replace(/\s*$/, "\n") : "") + line + "\n";
  }
  // 顺手补一行提示，方便以后知道自己是怎么拿到这个 Token 的
  if (!/^# 由 run\/login\.js/m.test(text)) {
    text =
      "# 由 run/login.js（手机号+验证码）获取于 " +
      new Date().toISOString().slice(0, 10) +
      "\n" +
      text;
  }
  fs.writeFileSync(file, text, "utf8");
  return file;
}

/* ---------------- 三个动作 ---------------- */
async function cmdKey() {
  const key = await fetchPublicKey();
  console.log("公钥前缀: " + key.slice(0, 24) + "...  长度 " + key.length);
  const enc = encryptPhone("13800138000", key);
  console.log(
    "RSA 加密自检: 密文 " + enc.length + " 字符（1024 位密钥=172、2048 位=344，都对）"
  );
  const h = headers(newDeviceId());
  console.log("签名自检: x_ca_sign=" + h.x_ca_sign.slice(0, 16) + "... nonce=" + h.x_ca_nonce);
  if (enc.length < 160) {
    console.log("❌ 加密结果偏短，公钥可能有问题");
    process.exit(1);
  }
  console.log("✅ 公钥、加密、签名都正常，可以下一步发码");
}

async function cmdSend() {
  const phone = String(arg("phone", "")).replace(/[\s-]/g, "");
  if (!/^1\d{10}$/.test(phone)) {
    console.log("❌ 手机号格式不对，应为 11 位：--phone 13800138000");
    process.exit(1);
  }
  const deviceId = newDeviceId();
  const key = await fetchPublicKey();
  let enc = encryptPhone(phone, key);
  let r = await request("POST", PATHS.sms, headers(deviceId), { mobile: enc });
  if (String(r.json.code) === "300038") {
    console.log("⚠️ 公钥可能已轮换，重新拉取后重试一次");
    enc = encryptPhone(phone, await fetchPublicKey());
    r = await request("POST", PATHS.sms, headers(deviceId), { mobile: enc });
  }
  const code = String(r.json.code || "");
  if (code !== SUCCESS) {
    console.log("❌ 发码失败: " + hint(r.json));
    console.log("   原始返回: " + JSON.stringify(r.json).slice(0, 300));
    process.exit(1);
  }
  const d = r.json.data || {};
  const paramId = String(d.paramId || d.param_id || d.id || "");
  fs.mkdirSync(path.dirname(PENDING), { recursive: true });
  fs.writeFileSync(
    PENDING,
    JSON.stringify({ phone, deviceId, paramId, at: Date.now() }, null, 2),
    "utf8"
  );
  console.log("✅ 验证码已发送到 " + phone.slice(0, 3) + "****" + phone.slice(7));
  console.log("   paramId: " + (paramId || "(返回里没有，登录时留空)"));
  console.log("   下一步: node run/login.js verify --phone " + phone + " --code 短信里的验证码");
}

async function cmdVerify() {
  const phone = String(arg("phone", "")).replace(/[\s-]/g, "");
  const codeInput = String(arg("code", "")).replace(/\s/g, "");
  if (!/^1\d{10}$/.test(phone) || !codeInput) {
    console.log("❌ 需要 --phone 和 --code，例如：--phone 13800138000 --code 1234");
    process.exit(1);
  }
  let pending = {};
  try {
    pending = JSON.parse(fs.readFileSync(PENDING, "utf8"));
  } catch (e) {}
  let deviceId = pending.phone === phone ? pending.deviceId : "";
  let paramId = pending.phone === phone ? pending.paramId : "";
  if (!deviceId) {
    console.log("提示：没找到这次的发码记录，会用新的 device_id 和空 paramId 试一次");
    deviceId = newDeviceId();
  }
  const payload = {
    mobile: phone, // 登录这里是明文，和发码不同
    smsCode: codeInput,
    businessType: "830004",
    paramId: paramId || "",
    regionCode: "+86",
    channel: 1,
    deviceId: deviceId,
    deviceName: "zeekrMini-microsoft",
    ip: "0.0.0.0",
  };
  const r = await request("POST", PATHS.login, headers(deviceId), payload);
  if (String(r.json.code) !== SUCCESS) {
    console.log("❌ 登录失败: " + hint(r.json));
    console.log("   原始返回: " + JSON.stringify(r.json).slice(0, 300));
    if (String(r.json.code) === "000005") {
      console.log("   建议重新执行 send 再拿一次验证码");
    }
    process.exit(1);
  }
  let jwt = String((r.json.data || {}).jwtToken || (r.json.data || {}).token || "");
  if (!jwt) {
    console.log("❌ 登录成功但返回里没有 jwtToken: " + JSON.stringify(r.json).slice(0, 300));
    process.exit(1);
  }
  if (!/^bearer\s/i.test(jwt)) jwt = "Bearer " + jwt;

  // 自检：拿这个 Token 查一次用户信息
  const info = await request("GET", PATHS.info, headers(deviceId, jwt), null);
  const infoOk = String(info.json.code) === SUCCESS;
  const nick = ((info.json.data || {}).nickName || (info.json.data || {}).nickname || "").trim();

  // 解析 JWT 里的关键字段（不上报、只打印给你看）
  let accountId = "";
  let platform = "";
  let expText = "";
  try {
    const sub = JSON.parse(
      Buffer.from(jwt.replace(/^Bearer\s+/i, "").split(".")[1], "base64").toString("utf8")
    );
    const ali = sub.accountLoginInfoDTO || {};
    accountId = String(ali.accountId || ali.accountLoginId || sub.accountId || "");
    platform = String(ali.platform || "");
    if (sub.exp) expText = new Date(sub.exp).toISOString().slice(0, 10);
  } catch (e) {}

  const envFile = writeEnvToken(jwt);
  try {
    fs.unlinkSync(PENDING);
  } catch (e) {}

  console.log("✅ 登录成功");
  console.log("   账号: " + (accountId || "未解析") + (nick ? "（" + nick + "）" : ""));
  console.log("   签发平台: " + (platform || "未解析") + "  ← 必须是 MINI，签到会自动用小程序身份");
  console.log("   有效期至: " + (expText || "未解析"));
  console.log("   身份自检: " + (infoOk ? "Token 可用" : "查询用户信息失败（" + hint(info.json) + "）"));
  console.log("   Token 已写入: " + envFile);
  if (flag("show-token")) {
    console.log("\n下面这串填进 GitHub 的 ZEEKR_TOKEN（不要在公开场合贴）：\n" + jwt);
  } else {
    console.log("   想看到 Token 原文加 --show-token");
  }
  if (flag("run")) {
    console.log("\n开始用这个 Token 跑一次签到…");
    require("child_process").spawn(process.execPath, [path.join(ROOT, "dist", "zeekr.js")], {
      cwd: ROOT,
      stdio: "inherit",
      env: Object.assign({}, process.env, { ZEEKR_TOKEN: jwt }),
    });
  }
}

/* ---------------- 入口 ---------------- */
const cmd = process.argv[2] || "";
const table = { key: cmdKey, send: cmdSend, verify: cmdVerify };
if (!table[cmd]) {
  console.log("用法:");
  console.log("  node run/login.js key    拉公钥并自检加密/签名（不发短信）");
  console.log("  node run/login.js send   --phone 13800138000");
  console.log("  node run/login.js verify --phone 13800138000 --code 1234 [--show-token] [--run]");
  process.exit(1);
}
table[cmd]().catch((e) => {
  console.log("❌ 执行异常: " + ((e && e.message) || e));
  process.exit(1);
});
