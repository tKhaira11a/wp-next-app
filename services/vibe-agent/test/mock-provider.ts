/*
 *  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
 *   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
 *
 *  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 */

/**
 * OpenAI-kompatibler Mock-Provider für den Live-Test (scripts/test-vibe-coder.sh).
 * Aufruf: node test/mock-provider.ts <port> <erwarteter-key>
 * Antwortet mit Tool-Calls (report_status / report_color) und 401 bei falschem Key.
 * Gibt pro Anfrage eine Zeile aus: Modell, Bild ja/nein, Key korrekt ja/nein (nie den Key).
 */
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 18080);
const expectedKey = process.argv[3] ?? "";

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  const keyOk = req.headers.authorization === `Bearer ${expectedKey}`;
  const hasImage = JSON.stringify(body).includes("data:image/png;base64,");
  console.log(JSON.stringify({ path: req.url, model: body.model, image: hasImage, keyOk }));

  res.setHeader("content-type", "application/json");
  if (!keyOk) {
    res.writeHead(401);
    res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
    return;
  }
  const call = hasImage
    ? { name: "report_color", arguments: '{"color":"red"}' }
    : { name: "report_status", arguments: '{"status":"ok"}' };
  res.end(
    JSON.stringify({
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: call }] } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
  );
}).listen(port, "0.0.0.0", () => console.log(`mock-provider on :${port}`));
