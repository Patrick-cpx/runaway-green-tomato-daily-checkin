#!/usr/bin/env node
/**
 * 极氪签到 · 时段闸门（拟人化调度 + 当日锁）
 *
 * 作用：包在 dist/zeekr.js 外面，决定「这一次唤醒到底跑不跑、几点跑」，
 *      并在当天成功一次之后，让后面的唤醒静默退出。
 *
 * 为什么需要它：GitHub Actions / Windows 计划任务的 cron 是固定时间，
 * 固定分秒打卡是最好认的机器特征。这里把固定时间变成：
 *   1) 三场唤醒（早 07:30 / 午 12:00 / 晚 19:30），每场按概率抽签决定跑不跑；
 *   2) 抽中之后，在 15~1785 秒里随机等一会儿再发包；
 *   3) 当天只要干净地跑成一次，就写状态文件，其余场次毫秒级退出、不推送。
 *
 * 环境变量（都可选）：
 *   SLOT_INDEX   1/2/3 = 第几场；留空或 0 = 立即执行（手动测试用）
 *   SLOT_CHANCE  各场抽中概率，默认 0.4,0.5,1（第三场必跑，兜底）
 *   MIN_DELAY    随机延时下限秒，默认 15
 *   MAX_DELAY    随机延时上限秒，默认 1785
 *   SCRIPT       被调用的脚本，默认 <repo>/dist/zeekr.js
 *   STATE_FILE   状态文件，默认 <repo>/state/last-success.json
 *   FORCE=1      忽略当日锁，强制跑
 *   DRY=1        只打印决策，不睡眠、不执行
 *
 * 配置：仓库根目录建 .env（KEY=VALUE），或直接用环境变量。
 *      必填 ZEEKR_TOKEN、BARK_KEY。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

/* ---------- 读取 .env（本机/服务器用，GitHub Actions 用 Secrets 注入） ---------- */
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
}
loadDotEnv(path.join(ROOT, ".env"));

/* ---------- 北京时间 ---------- */
function cstNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d;
}
function cstDateStr(d) {
  return (
    d.getUTCFullYear() +
    "-" +
    String(d.getUTCMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getUTCDate()).padStart(2, "0")
  );
}
function cstClock(d) {
  return (
    String(d.getUTCHours()).padStart(2, "0") +
    ":" +
    String(d.getUTCMinutes()).padStart(2, "0") +
    ":" +
    String(d.getUTCSeconds()).padStart(2, "0")
  );
}

/* ---------- 状态：只记日期，不存任何凭据 ---------- */
const STATE_FILE = process.env.STATE_FILE || path.join(ROOT, "state", "last-success.json");

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) || {};
  } catch (e) {
    return {};
  }
}
function writeState(obj) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(obj, null, 2), "utf8");
    return true;
  } catch (e) {
    console.log("[闸门] ⚠️ 状态写入失败（不影响本次结果）: " + e.message);
    return false;
  }
}

/* ---------- 抽签 ---------- */
function chances() {
  const raw = String(process.env.SLOT_CHANCE || "0.4,0.5,1")
    .split(",")
    .map((x) => Number(String(x).trim()))
    .filter((x) => !isNaN(x) && x >= 0 && x <= 1);
  return raw.length ? raw : [0.4, 0.5, 1];
}
function pickChance(idx) {
  const c = chances();
  if (!idx) return 1;
  return c[Math.min(idx, c.length) - 1];
}
function randInt(min, max) {
  return min + Math.floor(Math.random() * Math.max(1, max - min + 1));
}

const DRY = /^(1|true|yes)$/i.test(String(process.env.DRY || ""));
const FORCE = /^(1|true|yes)$/i.test(String(process.env.FORCE || ""));
const slotIndex = Math.max(0, parseInt(process.env.SLOT_INDEX || "0", 10) || 0);
const now = cstNow();
const today = cstDateStr(now);
const state = readState();

console.log(
  "[闸门] 北京时间 " + today + " " + cstClock(now) +
  " | 场次 " + (slotIndex ? "#" + slotIndex : "手动/立即") +
  " | 上次成功日 " + (state.date || "无")
);

/* ① 当日锁：已经干净跑成过一次，静默退出，不推送 */
if (!FORCE && state.date === today && state.clean !== false) {
  console.log("[闸门] 今天已经成功跑过，静默退出（不推送、不发包）");
  process.exit(0);
}

/* ② 三场抽签：没抽中就等下一场，第三场必跑兜底 */
const chance = pickChance(slotIndex);
const dice = Math.random();
if (slotIndex && dice > chance) {
  console.log(
    "[闸门] 本场未抽中（" + dice.toFixed(2) + " > " + chance + "），留给后面的场次"
  );
  process.exit(0);
}

/* ③ 窗口内随机延时，打散固定分秒 */
const minDelay = Math.max(0, parseInt(process.env.MIN_DELAY || "15", 10) || 0);
const maxDelay = Math.max(minDelay, parseInt(process.env.MAX_DELAY || "1785", 10) || 0);
const delay = slotIndex ? randInt(minDelay, maxDelay) : 0;

console.log(
  "[闸门] 本轮执行" +
  (delay ? "，随机等待 " + delay + " 秒后再发包（约 " + cstClock(new Date(Date.now() + delay * 1000 + 8 * 3600 * 1000)) + "）" : "，不等待")
);

if (DRY) {
  console.log("[闸门] DRY=1：到此为止，不睡眠、不执行脚本");
  process.exit(0);
}

/* ④ 睡眠后调用真正的签到脚本 */
function runScript() {
  const script = process.env.SCRIPT || path.join(ROOT, "dist", "zeekr.js");
  if (!fs.existsSync(script)) {
    console.log("[闸门] ❌ 找不到脚本: " + script);
    process.exit(1);
  }
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let out = "";
  child.stdout.on("data", (b) => {
    const s = b.toString();
    out += s;
    process.stdout.write(s);
  });
  child.stderr.on("data", (b) => {
    const s = b.toString();
    out += s;
    process.stderr.write(s);
  });
  child.on("error", (e) => {
    console.log("[闸门] ❌ 子进程启动失败: " + e.message);
    process.exit(1);
  });
  child.on("close", (code) => {
    // 只认「干净成功」：退出码 0 且没有「未领净」标记。
    // 有未领净的，不落锁，留给后面的场次再试一次领取。
    const dirty = /未领净/.test(out);
    const clean = code === 0 && !dirty;
    if (clean) {
      writeState({ date: today, clean: true, at: new Date().toISOString(), slot: slotIndex || "manual" });
      console.log("[闸门] ✅ 今日已完成并落锁，后面的场次会静默退出");
    } else if (code === 0) {
      writeState({ date: today, clean: false, at: new Date().toISOString(), slot: slotIndex || "manual" });
      console.log("[闸门] ⚠️ 本次有未领净项，不落锁，后续场次会再补一次");
    } else {
      console.log("[闸门] ❌ 本次失败（退出码 " + code + "），不落锁，后续场次会重试");
    }
    process.exit(code === 0 ? 0 : 1);
  });
}

if (delay > 0) {
  setTimeout(runScript, delay * 1000);
} else {
  runScript();
}
