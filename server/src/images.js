import sharp from "sharp";
import { config } from "./config.js";

/**
 * Normalises one upload: fixes EXIF rotation, strips metadata (location etc.),
 * and returns the stored original plus two downscaled JPEG copies for the model.
 */
export async function prepareImage(buffer) {
  const base = sharp(buffer, { failOn: "none" }).rotate(); // honour EXIF orientation
  const meta = await sharp(buffer).metadata();

  const fit = (edge) => ({ width: edge, height: edge, fit: "inside", withoutEnlargement: true });
  const [stored, small, large] = await Promise.all([
    base.clone().resize(fit(2400)).jpeg({ quality: 85 }).toBuffer(),
    base.clone().resize(fit(config.images.classifyEdge)).jpeg({ quality: 70 }).toBuffer(),
    base.clone().resize(fit(config.images.extractEdge)).jpeg({ quality: 82 }).toBuffer(),
  ]);

  return { stored, small, large, width: meta.width, height: meta.height };
}

/** OpenAI-style image part (what vLLM / Groq expect). */
export function imageBlock(buffer) {
  return { type: "image_url", image_url: { url: `data:image/jpeg;base64,${buffer.toString("base64")}` } };
}
