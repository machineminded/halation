import { useRef, useEffect, useState, useCallback } from "react";
import Icons from "./Icons";
import { COLORS, sliderStyle, valStyle, labelStyle, inputStyle } from "../styles";
import { NO_OUTPAINT, MASK_FEATHER_PX } from "../constants";

const OUTPAINT_SIDES = ["left", "top", "right", "bottom"];
const MAX_OUTPAINT_PX = 2048;

/**
 * Canvas component with:
 *  - Main image canvas (checkerboard + generated image)
 *  - Inpaint mask overlay canvas (semi-transparent red)
 *  - Pan / zoom
 *  - Inpaint brush drawing
 *  - Inpaint toolbar strip when inpaint tool is active
 */
async function downloadImage(url, filename) {
  const res = await fetch(url);
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(blobUrl);
}

// One at a time with a short gap: browsers can drop downloads fired all at once.
async function downloadAll(images) {
  for (const im of images) {
    await downloadImage(im.url, im.filename);
    await new Promise((r) => setTimeout(r, 250));
  }
}

export default function Canvas({
  canvasSize,
  currentImage,
  currentImageFilename,
  batchResults = [],
  onSelectBatchImage,
  activeTool,
  generating,
  progress,
  statusMsg,
  zoom,
  setZoom,
  panOffset,
  setPanOffset,
  // Inpaint
  maskCanvasRef,    // ref to the mask canvas (shared with parent for export)
  hasMask,
  setHasMask,
  brushSize,
  maskFeather, setMaskFeather,
  setBrushSize,
  outpaint,         // { left, top, right, bottom } px to add around the image
  setOutpaint,
  referenceMaxEdge,
  setReferenceMaxEdge,
  onClearMask,
  onCancel,
  onDropImage,      // (File) => void — drag & drop a local image onto the canvas
}) {
  const [dragDepth, setDragDepth] = useState(0); // dragenter/leave fire per child, so count them
  const isFileDrag = (e) => e.dataTransfer?.types?.includes("Files");
  const dropHandlers = {
    onDragEnter: (e) => { if (isFileDrag(e)) { e.preventDefault(); setDragDepth((d) => d + 1); } },
    onDragLeave: (e) => { if (isFileDrag(e)) setDragDepth((d) => Math.max(0, d - 1)); },
    onDragOver: (e) => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } },
    onDrop: (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      setDragDepth(0);
      onDropImage?.(e.dataTransfer.files[0]);
    },
  };
  // Batch slideshow; view-only, the normal canvas underneath is untouched
  const [gridOpen, setGridOpen] = useState(false);
  const [slide, setSlide] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [slideSecs, setSlideSecs] = useState(2.5);
  const n =batchResults.length;
  useEffect(() => { setGridOpen(n > 1); setSlide(0); setPlaying(false); }, [batchResults]);
  useEffect(() => { if (generating) setGridOpen(false); }, [generating]);
  useEffect(() => {
    if (!gridOpen) return;
    const onKey = (e) => {
      const t = e.target;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (e.key === "Escape") setGridOpen(false);
      else if (typing) return; // arrow keys belong to the focused field (e.g. prompt caret)
      else if (e.key === "ArrowRight") setSlide((i) => (i + 1) % n);
      else if (e.key === "ArrowLeft") setSlide((i) => (i - 1 + n) % n);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [gridOpen, n]);
  useEffect(() => {
    if (!gridOpen || !playing) return;
    const t = setInterval(() => setSlide((i) => (i + 1) % n), slideSecs * 1000);
    return () => clearInterval(t);
  }, [gridOpen, playing, n, slideSecs]);
  // The slide being viewed is also the canvas image. Deliberately keyed on the slide
  // only, so picking an image elsewhere (strip, History) isn't immediately undone.
  useEffect(() => {
    if (gridOpen && batchResults[slide]) onSelectBatchImage?.(batchResults[slide]);
  }, [gridOpen, slide]);
  // Open on the image that's already on the canvas, so opening doesn't swap it
  const toggleSlideshow = () => {
    if (!gridOpen) setSlide(Math.max(0, batchResults.findIndex((im) => im.url === currentImage)));
    setGridOpen(!gridOpen);
  };
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [isDrawing, setIsDrawing] = useState(false);
  // Brush outline following the pointer (container-relative px); null when hidden
  const [brushPos, setBrushPos] = useState(null);

  // Scale factor for CSS display size vs native resolution
  const displayScale = Math.min(1, 600 / Math.max(canvasSize.w, canvasSize.h));
  const displayW = canvasSize.w * displayScale;
  const displayH = canvasSize.h * displayScale;

  // ----- Render main canvas -----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    canvas.width = canvasSize.w;
    canvas.height = canvasSize.h;

    // Checkerboard
    const size = 16;
    for (let y = 0; y < canvas.height; y += size) {
      for (let x = 0; x < canvas.width; x += size) {
        ctx.fillStyle = (Math.floor(x / size) + Math.floor(y / size)) % 2 === 0 ? "#2a2a2e" : "#323236";
        ctx.fillRect(x, y, size, size);
      }
    }

    if (currentImage) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      img.src = currentImage;
    }
  }, [canvasSize, currentImage]);

  // ----- Init mask canvas -----
  useEffect(() => {
    const mask = maskCanvasRef.current;
    if (!mask) return;
    mask.width = canvasSize.w;
    mask.height = canvasSize.h;
    setHasMask(false); // resizing wiped any painted mask
  }, [canvasSize, maskCanvasRef, setHasMask]);

  // ----- Get canvas-local coords from mouse event -----
  const getCanvasCoords = useCallback((e) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const scaleX = canvasSize.w / rect.width;
    const scaleY = canvasSize.h / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }, [canvasSize]);

  // ----- Inpaint brush drawing -----
  const drawOnMask = useCallback((x, y) => {
    const ctx = maskCanvasRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
    ctx.fill();
  }, [brushSize, maskCanvasRef]);

  const eraseOnMask = useCallback((x, y) => {
    const ctx = maskCanvasRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
  }, [brushSize, maskCanvasRef]);

  // ----- Mouse handlers -----
  const handleMouseDown = (e) => {
    if (activeTool === "move" || e.button === 1) {
      setIsPanning(true);
      setPanStart({ x: e.clientX - panOffset.x, y: e.clientY - panOffset.y });
      return;
    }
    if (activeTool === "inpaint" && e.button === 0) {
      setIsDrawing(true);
      const { x, y } = getCanvasCoords(e);
      if (e.altKey) {
        eraseOnMask(x, y);
      } else {
        drawOnMask(x, y);
        setHasMask(true);
      }
    }
  };

  const handleMouseMove = (e) => {
    if (activeTool === "inpaint" && !e.target.closest("button")) {
      const box = e.currentTarget.getBoundingClientRect();
      setBrushPos({ x: e.clientX - box.left, y: e.clientY - box.top, erase: e.altKey });
    } else if (brushPos) {
      setBrushPos(null);
    }
    if (isPanning) {
      setPanOffset({ x: e.clientX - panStart.x, y: e.clientY - panStart.y });
      return;
    }
    if (isDrawing && activeTool === "inpaint") {
      const { x, y } = getCanvasCoords(e);
      if (e.altKey) {
        eraseOnMask(x, y);
      } else {
        drawOnMask(x, y);
      }
    }
  };

  const handleMouseLeave = () => { setBrushPos(null); handleMouseUp(); };

  const handleMouseUp = () => {
    if (isPanning) setIsPanning(false);
    if (isDrawing) setIsDrawing(false);
  };

  const handleWheel = (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.05 : 0.05;
    setZoom((z) => Math.max(0.1, Math.min(5, z + delta)));
  };

  const isInpaintActive = activeTool === "inpaint";
  const cursor = activeTool === "move"
    ? (isPanning ? "grabbing" : "grab")
    : isInpaintActive ? "none" : "default"; // inpaint draws its own brush outline

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      {/* Inpaint toolbar strip */}
      {isInpaintActive && (
        <div
          style={{
            minHeight: 36,
            background: COLORS.bgDark,
            borderBottom: `1px solid ${COLORS.border}`,
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            padding: "6px 12px",
            gap: "6px 16px",
            flexShrink: 0,
            fontSize: 10,
          }}
        >
          {/* Brush size */}
          <span style={{ color: COLORS.textDim }}>Brush</span>
          <input
            type="range" min={4} max={400} value={brushSize}
            onChange={(e) => setBrushSize(Number(e.target.value))}
            style={{ width: 80, accentColor: COLORS.accent }}
          />
          <span style={valStyle}>{brushSize}px</span>

          {/* Mask feather: fades the mask edge outward (1 -> 0) when sent to ComfyUI */}
          <label
            title={`Fade the mask outward over ${MASK_FEATHER_PX}px (fully opaque at your painted edge, transparent beyond) so the repaint blends into the original`}
            style={{ display: "flex", alignItems: "center", gap: 4, color: COLORS.textDim, cursor: "pointer" }}
          >
            <input
              type="checkbox" checked={maskFeather}
              onChange={(e) => setMaskFeather(e.target.checked)}
              style={{ accentColor: COLORS.accent, margin: 0 }}
            />
            Feather
          </label>

          <span style={{ color: COLORS.border }}>|</span>

          {/* Outpaint padding */}
          <span style={{ color: COLORS.textDim }} title="Pixels to add beyond each edge of the image — any value above 0 (with the inpaint tool) runs outpaint, with or without a mask">Outpaint</span>
          {OUTPAINT_SIDES.map((side) => (
            <NumberField
              key={side} label={side[0].toUpperCase()} title={`Extend ${side} (px)`}
              value={outpaint[side]} min={0} max={MAX_OUTPAINT_PX} step={16}
              onChange={(v) => setOutpaint((prev) => ({ ...prev, [side]: v }))}
            />
          ))}
          {OUTPAINT_SIDES.some((side) => outpaint[side] > 0) && (
            <button onClick={() => setOutpaint(NO_OUTPAINT)} title="Set all outpaint padding to 0" style={{
              background: "transparent", border: "none", color: COLORS.textDim, cursor: "pointer",
              padding: 0, fontSize: 10, fontFamily: "inherit",
            }}>
              Reset
            </button>
          )}

          <span style={{ color: COLORS.border }}>|</span>

          {/* Reference size */}
          <NumberField
            label="Reference max edge" title="AnyPaint reference_max_edge (px)"
            value={referenceMaxEdge} min={64} max={2048} step={16}
            onChange={setReferenceMaxEdge}
          />

          <span style={{ color: COLORS.border }}>|</span>

          {/* Clear mask */}
          <button
            onClick={onClearMask}
            style={{
              background: "transparent", border: `1px solid ${COLORS.border}`, borderRadius: 4,
              color: hasMask ? COLORS.danger : COLORS.textDimmer, cursor: "pointer",
              padding: "3px 8px", fontSize: 10, fontFamily: "inherit",
              display: "flex", alignItems: "center", gap: 4,
            }}
          >
            <Icons.ClearMask /> Clear Mask
          </button>

          <span style={{ color: COLORS.textDimmest, fontSize: 9, marginLeft: "auto" }}>
            Alt+click to erase mask
          </span>
        </div>
      )}


      {/* Canvas viewport */}
      <div
        ref={containerRef}
        style={{
          flex: 1,
          overflow: "hidden",
          background: COLORS.bgDarker,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor,
          position: "relative",
        }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        onWheel={handleWheel}
        {...dropHandlers}
      >
        {/* Drag & drop highlight */}
        {dragDepth > 0 && (
          <div style={{
            position: "absolute", inset: 8, zIndex: 20, pointerEvents: "none",
            border: `2px dashed ${COLORS.accent}`, borderRadius: 10,
            background: "rgba(51,255,102,0.08)",
            display: "flex", alignItems: "center", justifyContent: "center",
            color: COLORS.accent, fontSize: 13,
          }}>
            Drop image to load it onto the canvas
          </div>
        )}

        {/* Grid dots background */}
        <div style={{
          position: "absolute", inset: 0, opacity: 0.15,
          backgroundImage: "radial-gradient(circle, #555 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }} />

        {/* Canvas action buttons (recenter, download) */}
        <div style={{ position: "absolute", top: 10, right: 10, zIndex: 10, display: "flex", gap: 6 }}>
          <button
            onClick={() => { setZoom(1); setPanOffset({ x: 0, y: 0 }); }}
            title="Re-center canvas (0)"
            style={{
              background: "rgba(0,0,0,0.55)", border: `1px solid ${COLORS.border}`,
              borderRadius: 6, color: COLORS.textDim, cursor: "pointer",
              padding: "5px 8px", display: "flex", alignItems: "center", gap: 5,
              fontSize: 10, fontFamily: "inherit", backdropFilter: "blur(4px)",
            }}
          >
            <Icons.Recenter />
          </button>

          {batchResults.length > 1 && (
            <button
              onClick={toggleSlideshow}
              title="Browse all images from the last batch (←/→, Esc to close)"
              style={{
                background: gridOpen ? COLORS.accent : "rgba(0,0,0,0.55)",
                border: `1px solid ${gridOpen ? COLORS.accent : COLORS.border}`,
                borderRadius: 6, color: gridOpen ? "#000" : COLORS.textDim, cursor: "pointer",
                padding: "5px 8px", fontSize: 10, fontFamily: "inherit", backdropFilter: "blur(4px)",
              }}
            >
              {gridOpen ? "Close slideshow" : `View all (${batchResults.length})`}
            </button>
          )}

          {batchResults.length > 1 && (
            <button
              onClick={() => downloadAll(batchResults)}
              title="Download every image from the last batch"
              style={{
                background: "rgba(0,0,0,0.55)", border: `1px solid ${COLORS.border}`,
                borderRadius: 6, color: COLORS.textDim, cursor: "pointer",
                padding: "5px 8px", display: "flex", alignItems: "center", gap: 5,
                fontSize: 10, fontFamily: "inherit", backdropFilter: "blur(4px)",
              }}
            >
              <Icons.Download /> Download all ({batchResults.length})
            </button>
          )}

          {currentImage && currentImageFilename && (
            <button
              onClick={() => downloadImage(currentImage, currentImageFilename)}
              title={`Download ${currentImageFilename}`}
              style={{
                background: "rgba(0,0,0,0.55)", border: `1px solid ${COLORS.border}`,
                borderRadius: 6, color: COLORS.textDim, cursor: "pointer",
                padding: "5px 8px", display: "flex", alignItems: "center", gap: 5,
                fontSize: 10, fontFamily: "inherit", backdropFilter: "blur(4px)",
              }}
            >
              <Icons.Download /> {currentImageFilename}
            </button>
          )}
        </div>

        <div
          style={{
            transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
            transition: isPanning ? "none" : "transform 0.1s ease-out",
            position: "relative",
          }}
        >
          {/* Canvas shadow + border */}
          <div
            style={{
              boxShadow: "0 0 60px rgba(51,255,102, 0.08), 0 4px 30px rgba(0,0,0,0.5)",
              border: "1px solid #333",
              lineHeight: 0,
              position: "relative",
            }}
          >
            {/* Main image canvas */}
            <canvas
              ref={canvasRef}
              style={{ width: displayW, height: displayH, display: "block" }}
            />
            {/* Mask overlay canvas — positioned exactly on top */}
            <canvas
              ref={maskCanvasRef}
              style={{
                position: "absolute",
                top: 0, left: 0,
                width: displayW, height: displayH,
                opacity: isInpaintActive ? 0.45 : 0,
                pointerEvents: "none",
                mixBlendMode: "normal",
                // Render the white mask as a red tint
                filter: isInpaintActive ? "hue-rotate(0deg) saturate(5) brightness(0.8)" : "none",
                // Use CSS to colorize — mask canvas has white strokes, we show as red
              }}
            />
            {/* Colored overlay for mask visibility */}
            {isInpaintActive && hasMask && (
              <MaskColorOverlay maskCanvasRef={maskCanvasRef} width={displayW} height={displayH} />
            )}
          </div>

          {/* Canvas size label */}
          <div style={{
            position: "absolute", bottom: -22, left: "50%", transform: "translateX(-50%)",
            fontSize: 10, color: COLORS.textDimmer, whiteSpace: "nowrap",
          }}>
            {canvasSize.w} × {canvasSize.h}
          </div>
        </div>

        {/* Batch slideshow (view-only overlay) */}
        {gridOpen && n > 1 && (() => {
          const im = batchResults[Math.min(slide, n - 1)];
          const navBtn = {
            position: "absolute", top: "50%", transform: "translateY(-50%)", zIndex: 1, width: 36, height: 56,
            background: "rgba(0,0,0,0.55)", border: `1px solid ${COLORS.border}`, borderRadius: 6,
            color: COLORS.text, cursor: "pointer", fontSize: 18, fontFamily: "inherit",
          };
          return (
            <div
              onMouseDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
              style={{
                position: "absolute", inset: 0, zIndex: 5, background: `${COLORS.bgDark}fa`,
                display: "flex", alignItems: "center", justifyContent: "center", padding: "48px 64px 120px",
              }}
            >
              <button onClick={() => setSlide((i) => (i - 1 + n) % n)} title="Previous (←)" style={{ ...navBtn, left: 12 }}>‹</button>
              <img src={im.url} alt="" title="Click to close the slideshow"
                onClick={() => setGridOpen(false)}
                style={{
                  maxWidth: "100%", maxHeight: "100%", objectFit: "contain", cursor: "pointer", borderRadius: 4,
                  border: `2px solid ${im.url === currentImage ? COLORS.accent : COLORS.border}`,
                }} />
              <button onClick={() => setSlide((i) => (i + 1) % n)} title="Next (→)" style={{ ...navBtn, right: 12 }}>›</button>
              <div style={{
                position: "absolute", bottom: 8, left: 0, right: 0, display: "flex", flexDirection: "column",
                alignItems: "center", gap: 8, fontSize: 11, color: COLORS.textDim,
              }}>
                {/* Filmstrip */}
                <div style={{ display: "flex", gap: 6, maxWidth: "90%", overflowX: "auto", padding: 2 }}>
                  {batchResults.map((t, i) => (
                    <img key={t.url} src={t.url} alt="" onClick={() => setSlide(i)}
                      style={{
                        height: 56, borderRadius: 3, cursor: "pointer", flexShrink: 0,
                        opacity: i === slide ? 1 : 0.55,
                        border: `2px solid ${i === slide ? COLORS.accent : "transparent"}`,
                      }} />
                  ))}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <span>{slide + 1} / {n}</span>
                  <button onClick={() => setPlaying((p) => !p)} style={{
                    background: "transparent", border: `1px solid ${COLORS.border}`, borderRadius: 5,
                    color: COLORS.textDim, cursor: "pointer", padding: "3px 10px", fontSize: 10, fontFamily: "inherit",
                  }}>{playing ? "Pause" : "Play"}</button>
                  <label style={{ display: "flex", alignItems: "center", gap: 6 }} title="Seconds per slide">
                    <input type="range" min={0.5} max={10} step={0.5} value={slideSecs}
                      onChange={(e) => setSlideSecs(Number(e.target.value))} style={{ width: 80 }} />
                    <span style={{ width: 28 }}>{slideSecs}s</span>
                  </label>
                  {im.filename && (
                    <button onClick={() => downloadImage(im.url, im.filename)} title={`Download ${im.filename}`} style={{
                      background: "transparent", border: `1px solid ${COLORS.border}`, borderRadius: 5,
                      color: COLORS.textDim, cursor: "pointer", padding: "3px 10px", fontSize: 10,
                      fontFamily: "inherit", display: "flex", alignItems: "center", gap: 5,
                    }}><Icons.Download /> Download</button>
                  )}
                  <span style={{ color: COLORS.textDimmer }}>Click image to close</span>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Batch results strip */}
        {batchResults.length > 1 && (
          <div style={{
            position: "absolute", bottom: 8, left: 8, display: "flex", gap: 6, maxWidth: "70%",
            overflowX: "auto", padding: 4, background: `${COLORS.bgDark}dd`, borderRadius: 6,
            border: `1px solid ${COLORS.border}`,
          }}>
            {batchResults.map((im) => (
              <img key={im.url} src={im.url} alt="" onClick={() => onSelectBatchImage?.(im)}
                style={{
                  height: 56, borderRadius: 3, cursor: "pointer", flexShrink: 0,
                  border: `2px solid ${im.url === currentImage ? COLORS.accent : "transparent"}`,
                }} />
            ))}
          </div>
        )}

        {/* Zoom indicator */}
        <div style={{
          position: "absolute", bottom: 8, right: 8,
          fontSize: 10, color: COLORS.textDimmer, background: `${COLORS.bgDark}cc`,
          padding: "3px 8px", borderRadius: 4,
        }}>
          {Math.round(zoom * 100)}%
        </div>

        {/* Brush outline: true brush size at the current zoom (white = paint, dashed red = Alt-erase) */}
        {isInpaintActive && brushPos && (() => {
          const d = Math.max(6, brushSize * displayScale * zoom);
          return (
            <div style={{
              position: "absolute", left: brushPos.x - d / 2, top: brushPos.y - d / 2, width: d, height: d,
              borderRadius: "50%", pointerEvents: "none", zIndex: 12, boxSizing: "border-box",
              border: brushPos.erase ? `1px dashed ${COLORS.danger}` : "1px solid rgba(255,255,255,0.95)",
              boxShadow: "0 0 0 1px rgba(0,0,0,0.6)",
            }} />
          );
        })()}

        {/* Progress card — corner-sized so the canvas stays usable (e.g. painting the next mask) while a job runs */}
        {generating && (
          <div style={{
            position: "absolute", top: 8, left: 8, width: 220, zIndex: 15,
            background: `${COLORS.bgDark}ee`, border: `1px solid ${COLORS.border}`, borderRadius: 6,
            padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6,
          }}>
            <div style={{ height: 3, background: COLORS.border, borderRadius: 2, overflow: "hidden" }}>
              <div style={{
                height: "100%", background: `linear-gradient(90deg, ${COLORS.accent}, ${COLORS.accentDark})`,
                width: `${progress}%`, transition: "width 0.3s",
                boxShadow: "0 0 10px #33ff6688",
              }} />
            </div>
            <span style={{ fontSize: 10, color: COLORS.accent, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={statusMsg}>{statusMsg}</span>
            <button
              onClick={onCancel}
              title="Cancel the running generation (the rest of the queue keeps going)"
              style={{
                alignSelf: "flex-start", padding: "3px 12px",
                background: "transparent", border: `1px solid ${COLORS.danger}`,
                borderRadius: 5, color: COLORS.danger, cursor: "pointer",
                fontSize: 10, fontFamily: "inherit", letterSpacing: 0.5,
              }}
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Integer input for the toolbar strip. In-range values apply as you type;
 * anything else (empty, partial, out of range) is clamped on blur or Enter.
 */
function NumberField({ label, title, value, onChange, min, max, step }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);

  const commit = () => {
    const n = Math.min(max, Math.max(min, Math.round(Number(draft)) || 0));
    setDraft(String(n));
    onChange(n);
  };

  return (
    <label title={title} style={{ display: "flex", alignItems: "center", gap: 4, color: COLORS.textDim }}>
      {label}
      <input
        type="number" min={min} max={max} step={step} value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isInteger(n) && n >= min && n <= max) onChange(n);
        }}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
        style={{ ...inputStyle, flex: "none", width: 60, padding: "2px 4px", fontSize: 10 }}
      />
    </label>
  );
}

/**
 * Renders the mask as a semi-transparent red overlay using a secondary canvas.
 * Reads from the maskCanvasRef (white-on-transparent) and renders red.
 */
function MaskColorOverlay({ maskCanvasRef, width, height }) {
  const overlayRef = useRef(null);

  useEffect(() => {
    const interval = setInterval(() => {
      const src = maskCanvasRef.current;
      const dst = overlayRef.current;
      if (!src || !dst) return;
      dst.width = src.width;
      dst.height = src.height;
      const ctx = dst.getContext("2d");
      ctx.clearRect(0, 0, dst.width, dst.height);
      // Draw the mask
      ctx.drawImage(src, 0, 0);
      // Colorize: set composite to source-in, then fill red
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = "rgba(255, 60, 60, 1)";
      ctx.fillRect(0, 0, dst.width, dst.height);
      ctx.globalCompositeOperation = "source-over";
    }, 50); // Update at ~20fps for smooth painting feedback
    return () => clearInterval(interval);
  }, [maskCanvasRef]);

  return (
    <canvas
      ref={overlayRef}
      style={{
        position: "absolute",
        top: 0, left: 0,
        width, height,
        opacity: 0.5,
        pointerEvents: "none",
      }}
    />
  );
}
