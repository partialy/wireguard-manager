// server.js
import express from "express";
import cors from "cors";
import {
  deleteClient,
  reloadWireGuard,
  getClientConfigText,
  createClient,
  listClients,
  getClientConfig,
  getClientQRCode,
} from "./wgManager.js";
import { HOST, PORT } from "./config.js";
import { basicAuthMiddleware } from "./auth.js";

const app = express();

const endpoint = HOST;

app.use(basicAuthMiddleware);
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static("public"));

// 创建客户端
app.post("/api/clients", async (req, res) => {
  try {
    const { name, dns } = req.body;
    if (!name || !endpoint) {
      return res.status(400).json({ error: "缺少 name 或 endpoint" });
    }
    const client = await createClient(name, endpoint, dns);
    res.status(201).json(client);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// 列出客户端
app.get("/api/clients", async (req, res) => {
  try {
    const clients = await listClients();
    res.json(clients);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 下载客户端配置
app.get("/api/clients/:name/config", async (req, res) => {
  try {
    const { name } = req.params;
    const config = await getClientConfig(name);
    res.set("Content-Type", "application/wireguard");
    res.set("Content-Disposition", `attachment; filename="${name}.conf"`);
    res.send(config);
  } catch (err) {
    res.status(404).json({ error: "客户端不存在" });
  }
});

// 获取客户端配置文本（用于前端生成 QR）
app.get("/api/clients/:name/config-text", async (req, res) => {
  try {
    const { name } = req.params;
    const config = await getClientConfigText(name);
    res.json({ config });
  } catch (err) {
    res.status(404).json({ error: "客户端不存在或配置不可读" });
  }
});

// 删除客户端
app.delete("/api/clients/:name", async (req, res) => {
  try {
    const { name } = req.params;
    await deleteClient(name);
    res.json({ success: true });
  } catch (err) {
    console.error("删除失败:", err);
    res.status(500).json({ error: err.message });
  }
});

// 获取客户端二维码（base64格式）
app.get("/api/clients/:name/qrcode", async (req, res) => {
  try {
    const { name } = req.params;
    const { qrCode } = await getClientQRCode(name);
    res.json({ qrCode });
  } catch (err) {
    console.error("获取二维码失败:", err);
    res.status(404).json({ error: "客户端不存在或二维码生成失败" });
  }
});

// 重载配置
app.post("/api/reload", async (req, res) => {
  try {
    await reloadWireGuard();
    res.json({ success: true, message: "配置已重载" });
  } catch (err) {
    res.status(429).json({ error: err.message }); // 429 Too Many Requests
  }
});

function startServer() {
  app.listen(PORT, () => {
    console.log(`WireGuard 管理 API 运行在 http://localhost:${PORT}`);
  });
}

startServer();
