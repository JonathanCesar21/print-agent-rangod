// index.js (ESM)
import express from "express";
import cors from "cors";
// ⬇️ CommonJS -> importe o default e desestruture
import ptp from "pdf-to-printer";
const { getPrinters, print } = ptp;
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import tmp from "tmp";
import puppeteer from "puppeteer";


// cria arquivo temporário e retorna caminho
function mkTmpFile(suffix = ".pdf") {
    return new Promise((resolve, reject) => {
        tmp.file({ discardDescriptor: true, prefix: "ticket-", postfix: suffix }, (err, p) => {
            if (err) return reject(err);
            resolve(p);
        });
    });
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "10mb" }));

app.get("/health", (req, res) => res.json({ ok: true }));

app.get("/printers", async (req, res) => {
    try {
        const printers = await getPrinters();
        res.json(printers);
    } catch (e) {
        res.status(500).json({ error: String(e) });
    }
});

app.post("/print-file", async (req, res) => {
    const { filePath, printer } = req.body || {};
    if (!filePath) return res.status(400).json({ error: "filePath obrigatório" });
    try {
        await print(filePath, printer ? { printer } : undefined);
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: String(e) });
    }
});

app.post("/print-html", async (req, res) => {
    try {
        const { html, printerName, widthMm = 58, copies = 1 } = req.body || {};
        if (!html || typeof html !== "string") {
            return res.status(400).json({ ok: false, error: "html ausente" });
        }

        const pdfPath = await mkTmpFile(".pdf");

        // Gera PDF com puppeteer
        const browser = await puppeteer.launch({ headless: "new", args: ["--no-sandbox"] });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: "load" });

        // Tamanho do papel (largura em mm, altura auto)
        await page.pdf({
            path: pdfPath,
            printBackground: true,
            width: `${widthMm}mm`,
            height: undefined,         // deixa o conteúdo ditar a altura
            margin: { top: "0mm", right: "0mm", bottom: "0mm", left: "0mm" },
            preferCSSPageSize: true,
        });

        await browser.close();

        // Imprime N cópias
        for (let i = 0; i < Math.max(1, Number(copies) || 1); i++) {
            await print(pdfPath, {
                printer: printerName || undefined,
                unix: ["-o media=Custom.58xAuto"], // ignorado no Windows, mas ok no Linux
            });
        }

        // limpa
        try { await fs.unlink(pdfPath); } catch { }

        res.json({ ok: true });
    } catch (e) {
        console.error("[/print-html] erro:", e);
        res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
});

const PORT = 3001;
app.listen(PORT, "127.0.0.1", () =>
    console.log(`🖨️  print-agent rodando em http://127.0.0.1:${PORT}`)
);
