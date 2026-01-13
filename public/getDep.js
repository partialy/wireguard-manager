import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const urls = [
  "https://unpkg.com/vue@3/dist/vue.global.js",
  "https://unpkg.com/element-plus",
  "https://unpkg.com/axios/dist/axios.min.js",
  "https://cdn.jsdelivr.net/npm/qrcode/build/qrcode.min.js",
  "https://unpkg.com/element-plus/dist/index.css",
];

async function loadScripts(urls) {
  if (!existsSync("./static")) {
    mkdirSync("./static");
  }
  for (const url of urls) {
    const res = await fetch(url);
    const text = await res.text();
    const filename = url.split("/").pop();
    writeFileSync(`./static/${filename}`, text);
  }
}

loadScripts(urls);