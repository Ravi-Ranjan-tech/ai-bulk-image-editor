import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState, useCallback } from "react";
import JSZip from "jszip";
import { aiEnhanceImage } from "@/lib/enhance.functions";
function saveAs(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Pixlify — Bulk Photo Editor & Auto Enhancer" },
      { name: "description", content: "Edit multiple images at once, auto-enhance with one click, and download all in a zip." },
      { property: "og:title", content: "Pixlify — Bulk Photo Editor" },
      { property: "og:description", content: "Edit multiple images at once and auto-enhance them in one click." },
    ],
  }),
  component: Index,
});

type ImgItem = {
  id: string;
  name: string;
  src: string;
  width: number;
  height: number;
  brightness: number;
  contrast: number;
  saturate: number;
  hue: number;
  blur: number;
  grayscale: number;
  sepia: number;
  invert: number;
  rotate: number;
};

const DEFAULTS = {
  brightness: 100,
  contrast: 100,
  saturate: 100,
  hue: 0,
  blur: 0,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  rotate: 0,
};

function filterString(i: ImgItem) {
  return `brightness(${i.brightness}%) contrast(${i.contrast}%) saturate(${i.saturate}%) hue-rotate(${i.hue}deg) blur(${i.blur}px) grayscale(${i.grayscale}%) sepia(${i.sepia}%) invert(${i.invert}%)`;
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function renderToCanvas(item: ImgItem, img: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  const rot = ((item.rotate % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  canvas.width = swap ? img.height : img.width;
  canvas.height = swap ? img.width : img.height;
  const ctx = canvas.getContext("2d")!;
  ctx.filter = filterString(item);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  return canvas;
}

// Downscale an image dataURL to a smaller JPEG for the AI request
async function downscaleForAI(src: string, maxSize = 768): Promise<string> {
  const img = await loadImage(src);
  const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.floor(img.width * scale));
  c.height = Math.max(1, Math.floor(img.height * scale));
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85);
}

function Index() {
  const [items, setItems] = useState<ImgItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [processingIds, setProcessingIds] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const enhanceFn = useServerFn(aiEnhanceImage);

  const active = items.find((i) => i.id === activeId) ?? null;

  const onFiles = useCallback(async (files: FileList | null) => {
    if (!files) return;
    const next: ImgItem[] = [];
    for (const f of Array.from(files)) {
      if (!f.type.startsWith("image/")) continue;
      const src = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.readAsDataURL(f);
      });
      const img = await loadImage(src);
      next.push({
        id: crypto.randomUUID(),
        name: f.name,
        src,
        width: img.width,
        height: img.height,
        ...DEFAULTS,
      });
    }
    setItems((prev) => {
      const merged = [...prev, ...next];
      if (!activeId && merged.length) setActiveId(merged[0].id);
      return merged;
    });
  }, [activeId]);

  const updateItem = (id: string, patch: Partial<ImgItem>) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  };

  const updateAll = (patch: Partial<ImgItem>) => {
    setItems((prev) => prev.map((i) => ({ ...i, ...patch })));
  };

  const resetItem = (id: string) => updateItem(id, DEFAULTS);
  const resetAll = () => updateAll(DEFAULTS);

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id));
    if (activeId === id) setActiveId(null);
  };

  const markProcessing = (id: string, on: boolean) => {
    setProcessingIds((prev) => {
      const n = new Set(prev);
      if (on) n.add(id); else n.delete(id);
      return n;
    });
  };

  const enhanceOneInternal = async (it: ImgItem) => {
    markProcessing(it.id, true);
    try {
      const small = await downscaleForAI(it.src);
      const p = await enhanceFn({ data: { dataUrl: small } });
      updateItem(it.id, p);
    } catch (e) {
      console.error("AI enhance failed", e);
      setEnhanceError(e instanceof Error ? e.message : "AI enhance failed");
    } finally {
      markProcessing(it.id, false);
    }
  };

  const autoEnhanceOne = async (id: string) => {
    const it = items.find((i) => i.id === id);
    if (!it) return;
    setEnhanceError(null);
    await enhanceOneInternal(it);
  };

  const autoEnhanceAll = async () => {
    if (!items.length) return;
    setEnhanceError(null);
    setBusy(true);
    setProgress({ done: 0, total: items.length });
    try {
      // Process sequentially so the UI can show which image is being processed
      for (let i = 0; i < items.length; i++) {
        await enhanceOneInternal(items[i]);
        setProgress({ done: i + 1, total: items.length });
      }
    } finally {
      setBusy(false);
      setTimeout(() => setProgress(null), 1500);
    }
  };

  const downloadOne = async (id: string) => {
    const it = items.find((i) => i.id === id);
    if (!it) return;
    const img = await loadImage(it.src);
    const canvas = renderToCanvas(it, img);
    canvas.toBlob((b) => b && saveAs(b, `edited-${it.name.replace(/\.[^.]+$/, "")}.png`), "image/png");
  };

  const downloadAll = async () => {
    if (!items.length) return;
    setBusy(true);
    try {
      const zip = new JSZip();
      for (const it of items) {
        const img = await loadImage(it.src);
        const canvas = renderToCanvas(it, img);
        const blob: Blob = await new Promise((res) => canvas.toBlob((b) => res(b!), "image/png")!);
        zip.file(`edited-${it.name.replace(/\.[^.]+$/, "")}.png`, blob);
      }
      const out = await zip.generateAsync({ type: "blob" });
      saveAs(out, "pixlify-edited-images.zip");
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-white/10 bg-slate-900/60 backdrop-blur sticky top-0 z-10">
        <div className="mx-auto max-w-7xl px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-gradient-to-br from-fuchsia-500 via-pink-500 to-amber-400" />
            <div>
              <h1 className="text-lg font-bold tracking-tight">Pixlify</h1>
              <p className="text-xs text-slate-400 -mt-0.5">Bulk Photo Editor</p>
            </div>
          </div>
          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-300">
            <a href="#editor" className="hover:text-white">Editor</a>
            <a href="#features" className="hover:text-white">Features</a>
            <a href="#how" className="hover:text-white">How it works</a>
          </nav>
          <button
            onClick={() => fileRef.current?.click()}
            className="rounded-md bg-gradient-to-r from-fuchsia-500 to-pink-500 px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
          >
            Open Photos
          </button>
        </div>
      </header>

      {items.length === 0 ? (
        <section className="mx-auto max-w-7xl px-6 py-20">
          <div className="text-center max-w-3xl mx-auto">
            <h2 className="text-5xl md:text-6xl font-extrabold tracking-tight bg-gradient-to-r from-fuchsia-400 via-pink-400 to-amber-300 bg-clip-text text-transparent">
              Edit hundreds of photos at once
            </h2>
            <p className="mt-5 text-lg text-slate-300">
              Drop your images, tweak filters across the whole batch, hit Auto Enhance, and download a zip in seconds. All in your browser.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <button
                onClick={() => fileRef.current?.click()}
                className="rounded-lg bg-gradient-to-r from-fuchsia-500 to-pink-500 px-6 py-3 font-semibold shadow-lg shadow-pink-500/20 hover:opacity-90"
              >
                Upload Images
              </button>
              <a href="#features" className="rounded-lg border border-white/15 px-6 py-3 font-semibold hover:bg-white/5">
                See features
              </a>
            </div>
          </div>

          <div
            id="editor"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
            onClick={() => fileRef.current?.click()}
            className="mt-14 cursor-pointer rounded-2xl border-2 border-dashed border-white/15 bg-white/5 p-16 text-center hover:border-fuchsia-400/60 hover:bg-white/10 transition"
          >
            <p className="text-xl font-semibold">Drop multiple images here</p>
            <p className="text-sm text-slate-400 mt-2">or click to browse — JPG, PNG, WEBP</p>
          </div>

          <div id="features" className="mt-24 grid md:grid-cols-3 gap-6">
            {[
              { t: "Multi-image editing", d: "Apply adjustments to one image or push them to your whole batch instantly." },
              { t: "Auto Enhance AI", d: "Smart histogram analysis fixes exposure, contrast, and color in one click." },
              { t: "Bulk ZIP download", d: "Export every edited image at once in a single zip file." },
            ].map((f) => (
              <div key={f.t} className="rounded-xl border border-white/10 bg-white/5 p-6">
                <h3 className="font-semibold text-lg">{f.t}</h3>
                <p className="mt-2 text-sm text-slate-300">{f.d}</p>
              </div>
            ))}
          </div>

          <div id="how" className="mt-24 text-center">
            <h3 className="text-3xl font-bold">How it works</h3>
            <div className="mt-8 grid md:grid-cols-3 gap-6">
              {["Upload your photos", "Edit or Auto Enhance", "Download zip"].map((s, i) => (
                <div key={s} className="rounded-xl border border-white/10 p-6">
                  <div className="text-fuchsia-400 font-bold">Step {i + 1}</div>
                  <div className="mt-2 font-semibold">{s}</div>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <section className="mx-auto max-w-[1600px] px-4 py-6 grid grid-cols-12 gap-4">
          {/* Sidebar thumbnails */}
          <aside className="col-span-12 md:col-span-2 rounded-xl border border-white/10 bg-slate-900/50 p-3">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Images ({items.length})</span>
              <button onClick={() => fileRef.current?.click()} className="text-xs text-fuchsia-300 hover:text-fuchsia-200">+ Add</button>
            </div>
            <div className="space-y-2 max-h-[70vh] overflow-y-auto pr-1">
              {items.map((i) => {
                const isProcessing = processingIds.has(i.id);
                return (
                  <div
                    key={i.id}
                    onClick={() => setActiveId(i.id)}
                    className={`group relative rounded-lg overflow-hidden border cursor-pointer ${activeId === i.id ? "border-fuchsia-400 ring-2 ring-fuchsia-400/40" : "border-white/10 hover:border-white/30"}`}
                  >
                    <img src={i.src} alt={i.name} style={{ filter: filterString(i), transform: `rotate(${i.rotate}deg)` }} className="w-full h-20 object-cover" />
                    {isProcessing && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/70 backdrop-blur-sm">
                        <div className="h-6 w-6 rounded-full border-2 border-emerald-400 border-t-transparent animate-spin" />
                        <div className="text-[10px] text-emerald-300 mt-1 font-semibold">Enhancing…</div>
                      </div>
                    )}
                    <button
                      onClick={(e) => { e.stopPropagation(); removeItem(i.id); }}
                      className="absolute top-1 right-1 rounded bg-black/60 text-white text-xs px-1.5 opacity-0 group-hover:opacity-100"
                    >×</button>
                    <div className="truncate text-[10px] p-1 bg-black/40">{i.name}</div>
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Canvas */}
          <main className="col-span-12 md:col-span-7 rounded-xl border border-white/10 bg-slate-900/50 p-4 flex flex-col">
            <div className="flex flex-wrap items-center gap-2 mb-4">
              <button onClick={autoEnhanceAll} disabled={busy} className="rounded-md bg-gradient-to-r from-emerald-500 to-teal-500 px-4 py-2 text-sm font-semibold disabled:opacity-50 flex items-center gap-2">
                {busy && progress ? <span className="h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" /> : "✨"}
                AI Auto Enhance All
              </button>
              <button onClick={downloadAll} disabled={busy} className="rounded-md bg-gradient-to-r from-fuchsia-500 to-pink-500 px-4 py-2 text-sm font-semibold disabled:opacity-50">
                ⬇ Download All (ZIP)
              </button>
              <button onClick={resetAll} className="rounded-md border border-white/15 px-3 py-2 text-sm hover:bg-white/5">Reset All</button>
              <div className="ml-auto text-xs text-slate-400">
                {progress
                  ? `Enhancing ${progress.done}/${progress.total}…`
                  : busy ? "Processing…" : "Ready"}
              </div>
            </div>
            {enhanceError && (
              <div className="mb-3 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200 flex items-start justify-between gap-3">
                <span><strong>AI enhance failed:</strong> {enhanceError}</span>
                <button onClick={() => setEnhanceError(null)} className="text-red-300 hover:text-white">×</button>
              </div>
            )}
            {progress && (
              <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-gradient-to-r from-emerald-400 to-teal-400 transition-all"
                  style={{ width: `${(progress.done / progress.total) * 100}%` }}
                />
              </div>
            )}

            <div className="flex-1 relative flex items-center justify-center bg-[conic-gradient(at_50%_50%,#1e293b,#0f172a)] rounded-lg min-h-[420px] p-4 overflow-hidden">
              {active ? (
                <>
                  <img
                    src={active.src}
                    alt={active.name}
                    style={{ filter: filterString(active), transform: `rotate(${active.rotate}deg)`, maxHeight: "70vh", maxWidth: "100%" }}
                    className="object-contain shadow-2xl"
                  />
                  {processingIds.has(active.id) && (
                    <div className="absolute inset-4 flex flex-col items-center justify-center bg-black/60 backdrop-blur-sm rounded-lg">
                      <div className="h-10 w-10 rounded-full border-4 border-emerald-400 border-t-transparent animate-spin" />
                      <div className="mt-3 text-sm font-semibold text-emerald-300">AI is enhancing {active.name}…</div>
                      <div className="text-xs text-slate-300 mt-1">Analyzing brightness, contrast, saturation, hue…</div>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-slate-400">Select an image from the left</div>
              )}
            </div>
          </main>

          {/* Controls */}
          <aside className="col-span-12 md:col-span-3 rounded-xl border border-white/10 bg-slate-900/50 p-4">
            <h3 className="font-semibold text-sm mb-3">Adjustments {active && <span className="text-slate-400 font-normal">— {active.name}</span>}</h3>

            {active ? (
              <div className="space-y-3">
                {([
                  ["brightness", 0, 200],
                  ["contrast", 0, 200],
                  ["saturate", 0, 200],
                  ["hue", 0, 360],
                  ["blur", 0, 10],
                  ["grayscale", 0, 100],
                  ["sepia", 0, 100],
                  ["invert", 0, 100],
                ] as const).map(([key, min, max]) => (
                  <div key={key}>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="capitalize">{key}</span>
                      <span className="text-slate-400">{active[key]}</span>
                    </div>
                    <input
                      type="range" min={min} max={max} value={active[key] as number}
                      onChange={(e) => updateItem(active.id, { [key]: Number(e.target.value) } as Partial<ImgItem>)}
                      className="w-full accent-fuchsia-500"
                    />
                  </div>
                ))}
                <div>
                  <div className="text-xs mb-1">Rotate</div>
                  <div className="flex gap-2">
                    <button onClick={() => updateItem(active.id, { rotate: (active.rotate - 90 + 360) % 360 })} className="flex-1 rounded border border-white/15 py-1 text-sm hover:bg-white/5">⟲ -90°</button>
                    <button onClick={() => updateItem(active.id, { rotate: (active.rotate + 90) % 360 })} className="flex-1 rounded border border-white/15 py-1 text-sm hover:bg-white/5">⟳ +90°</button>
                  </div>
                </div>

                <div className="pt-3 border-t border-white/10 grid grid-cols-2 gap-2">
                  <button onClick={() => autoEnhanceOne(active.id)} disabled={busy || processingIds.has(active.id)} className="rounded bg-emerald-500/90 px-3 py-2 text-xs font-semibold disabled:opacity-50">
                    {processingIds.has(active.id) ? "Enhancing…" : "✨ AI Enhance"}
                  </button>
                  <button onClick={() => downloadOne(active.id)} className="rounded bg-fuchsia-500/90 px-3 py-2 text-xs font-semibold">⬇ Download</button>
                  <button onClick={() => updateAll({
                    brightness: active.brightness, contrast: active.contrast, saturate: active.saturate,
                    hue: active.hue, blur: active.blur, grayscale: active.grayscale, sepia: active.sepia, invert: active.invert,
                  })} className="col-span-2 rounded border border-white/15 px-3 py-2 text-xs hover:bg-white/5">
                    Apply settings to ALL images
                  </button>
                  <button onClick={() => resetItem(active.id)} className="col-span-2 rounded border border-white/15 px-3 py-2 text-xs hover:bg-white/5">Reset this image</button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">Pick an image to edit.</p>
            )}
          </aside>
        </section>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }}
      />

      <footer className="border-t border-white/10 mt-16 py-8 text-center text-sm text-slate-400">
        Pixlify — built for fast, batch image editing in your browser.
      </footer>
    </div>
  );
}
