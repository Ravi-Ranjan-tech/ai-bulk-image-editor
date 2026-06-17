import { createServerFn } from "@tanstack/react-start";

export type EnhanceParams = {
  brightness: number;
  contrast: number;
  saturate: number;
  hue: number;
  blur: number;
  grayscale: number;
  sepia: number;
  invert: number;
};

const SYSTEM = `You are a professional photo editor. Analyze the given image and return optimal CSS-filter adjustments to make it look its best (fix exposure, contrast, color balance, vibrancy). Respond ONLY with strict JSON in this exact shape, no prose, no code fences:
{"brightness":number,"contrast":number,"saturate":number,"hue":number,"blur":number,"grayscale":number,"sepia":number,"invert":number}
Ranges: brightness 70-140, contrast 80-160, saturate 80-160, hue -20 to 20, blur 0, grayscale 0, sepia 0, invert 0. Defaults are 100/100/100/0/0/0/0/0. Adjust only what improves the photo.`;

export const aiEnhanceImage = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => {
    const d = data as { dataUrl?: string };
    if (!d?.dataUrl || typeof d.dataUrl !== "string") throw new Error("dataUrl required");
    return { dataUrl: d.dataUrl };
  })
  .handler(async ({ data }): Promise<EnhanceParams> => {
    const key = process.env.LOVABLE_API_KEY;
    if (!key) throw new Error("Missing LOVABLE_API_KEY");

    const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Lovable-API-Key": key,
      },
      body: JSON.stringify({
        model: "google/gemini-3-flash-preview",
        messages: [
          { role: "system", content: SYSTEM },
          {
            role: "user",
            content: [
              { type: "text", text: "Analyze this photo and return the optimal enhancement JSON only." },
              { type: "image_url", image_url: { url: data.dataUrl } },
            ],
          },
        ],
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`AI gateway ${res.status}: ${text.slice(0, 200)}`);
    }
    const json = await res.json();
    const content: string = json?.choices?.[0]?.message?.content ?? "";
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("No JSON in AI response");
    const parsed = JSON.parse(match[0]);
    const clamp = (v: unknown, min: number, max: number, def: number) => {
      const n = typeof v === "number" ? v : Number(v);
      if (!Number.isFinite(n)) return def;
      return Math.max(min, Math.min(max, Math.round(n)));
    };
    return {
      brightness: clamp(parsed.brightness, 50, 200, 100),
      contrast: clamp(parsed.contrast, 50, 200, 100),
      saturate: clamp(parsed.saturate, 50, 200, 100),
      hue: clamp(parsed.hue, -180, 180, 0),
      blur: clamp(parsed.blur, 0, 10, 0),
      grayscale: clamp(parsed.grayscale, 0, 100, 0),
      sepia: clamp(parsed.sepia, 0, 100, 0),
      invert: clamp(parsed.invert, 0, 100, 0),
    };
  });