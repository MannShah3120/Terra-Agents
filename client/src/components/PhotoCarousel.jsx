import { useCallback, useEffect, useState } from "react";

const VISIBLE = 3; // photos in view at once

const Chevron = ({ dir }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={dir === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
  </svg>
);

/**
 * The photos of one product, three at a time. The chevrons sit outside the strip and slide it one photo at a time;
 * clicking a photo opens it large (Esc closes, the arrow keys move on).
 */
export default function PhotoCarousel({ title, subtitle, images }) {
  const [start, setStart] = useState(0);
  const [open, setOpen] = useState(null); // index of the photo shown large, or null
  const last = Math.max(0, images.length - VISIBLE);
  const paged = images.length > VISIBLE;
  const shown = Math.min(VISIBLE, images.length);

  return (
    <figure className="gallery">
      <figcaption className="gallery-head">
        <strong>{title}</strong>
        {subtitle && <span className="muted"> · {subtitle}</span>}
        <span className="gallery-count">{paged ? `${start + 1}–${start + VISIBLE} of ${images.length}` : `${images.length} photo${images.length === 1 ? "" : "s"}`}</span>
      </figcaption>
      <div className="gallery-row">
        {paged && (
          <button type="button" className="gallery-nav" aria-label="Previous photos" disabled={start === 0} onClick={() => setStart((s) => Math.max(0, s - 1))}>
            <Chevron dir="left" />
          </button>
        )}
        <div className="gallery-viewport">
          <div className="gallery-track" style={{ "--i": start }}>
            {images.map((src, i) => (
              <button type="button" key={src} className="gallery-slide" onClick={() => setOpen(i)} aria-label={`Open photo ${i + 1} of ${images.length}`} tabIndex={i >= start && i < start + shown ? 0 : -1}>
                <img src={src} alt={`${title}, photo ${i + 1}`} loading="lazy" draggable="false" />
              </button>
            ))}
          </div>
        </div>
        {paged && (
          <button type="button" className="gallery-nav" aria-label="Next photos" disabled={start >= last} onClick={() => setStart((s) => Math.min(last, s + 1))}>
            <Chevron dir="right" />
          </button>
        )}
      </div>
      {open !== null && <Lightbox images={images} index={open} title={title} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </figure>
  );
}

function Lightbox({ images, index, title, onIndex, onClose }) {
  const go = useCallback((d) => onIndex((i) => (i + d + images.length) % images.length), [images.length, onIndex]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose]);

  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={`${title}, photo ${index + 1} of ${images.length}`} onClick={onClose}>
      <button type="button" className="lightbox-close" aria-label="Close" onClick={onClose}>✕</button>
      {images.length > 1 && (
        <button type="button" className="gallery-nav lightbox-nav prev" aria-label="Previous photo" onClick={(e) => { e.stopPropagation(); go(-1); }}>
          <Chevron dir="left" />
        </button>
      )}
      <img src={images[index]} alt={`${title}, photo ${index + 1}`} onClick={(e) => e.stopPropagation()} />
      {images.length > 1 && (
        <button type="button" className="gallery-nav lightbox-nav next" aria-label="Next photo" onClick={(e) => { e.stopPropagation(); go(1); }}>
          <Chevron dir="right" />
        </button>
      )}
      <div className="lightbox-count">{index + 1} / {images.length}</div>
    </div>
  );
}
