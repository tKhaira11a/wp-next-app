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
 * Entfernt Denk-Ausgaben, die manche Server/Modelle in den Antworttext schreiben
 * (`<think>…</think>`, z. B. Qwen/DeepSeek über Server ohne eigenes Reasoning-Feld).
 * Ollama, vLLM und OpenRouter liefern sie meist getrennt (`reasoning`/`reasoning_content`);
 * diese Felder liest der Adapter gar nicht erst als Text.
 */
export function stripThinking(text: string): { text: string; hadThinking: boolean } {
  let out = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  let had = out !== text;
  // Nur schließendes Tag (öffnendes steckt im Prompt-Template): alles davor ist Denken.
  const close = out.indexOf("</think>");
  if (close >= 0) {
    out = out.slice(close + "</think>".length);
    had = true;
  }
  // Nicht geschlossen (abgeschnitten): ab <think> alles verwerfen.
  const open = out.indexOf("<think>");
  if (open >= 0) {
    out = out.slice(0, open);
    had = true;
  }
  return { text: had ? out.replace(/^\s+/, "") : out, hadThinking: had };
}

const OPEN = "<think>";
const CLOSE = "</think>";

/** Streaming-Variante: Tags dürfen über Chunk-Grenzen verteilt sein. */
export class ThinkStreamFilter {
  private inside = false;
  private pending = "";
  private visibleStarted = false;

  /** @returns sichtbarer Text dieses Stücks und ob Denk-Text dabei war */
  push(chunk: string): { visible: string; thinking: boolean } {
    let input = this.pending + chunk;
    this.pending = "";
    let visible = "";
    let thinking = false;
    while (input) {
      const tag = this.inside ? CLOSE : OPEN;
      const at = input.indexOf(tag);
      if (at >= 0) {
        if (this.inside) thinking = true;
        else visible += input.slice(0, at);
        input = input.slice(at + tag.length);
        this.inside = !this.inside;
        continue;
      }
      // Möglicher Tag-Anfang am Ende zurückhalten.
      const keep = partialSuffix(input, tag);
      const body = input.slice(0, input.length - keep);
      this.pending = input.slice(input.length - keep);
      if (this.inside) thinking = thinking || body.length > 0;
      else visible += body;
      input = "";
    }
    if (!this.visibleStarted) {
      visible = visible.replace(/^\s+/, "");
      if (visible) this.visibleStarted = true;
    }
    return { visible, thinking };
  }

  /** Rest am Stream-Ende (zurückgehaltene Tag-Anfänge, die doch keine waren). */
  flush(): string {
    const rest = this.inside ? "" : this.pending;
    this.pending = "";
    return rest;
  }
}

function partialSuffix(text: string, tag: string): number {
  for (let len = Math.min(tag.length - 1, text.length); len > 0; len--) {
    if (text.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}
