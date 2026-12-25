// Fairy Music 原生缩略图工作进程
// 协议：stdin 每行一个 JSON {"id": number, "b64": string, "px": number}
// 输出：stdout 每行一个 JSON {"id": number, "ok": bool, "skip": bool, "b64"?: string, "w"?: number, "h"?: number}
// 与正式版 nativeImage 规则对齐：原图最大边 <= targetPx * 1.15 时不放大返回 skip=true；
// 精确输出 px*px、JPEG quality=86。stdin EOF 时立即退出（父进程退出自动跟随，不留孤儿进程）。
use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::GenericImageView;
use std::io::{self, BufRead, Write};

fn encode_jpeg_rgb(img: &image::DynamicImage) -> Result<Vec<u8>, String> {
    let rgb = img.to_rgb8();
    let mut out = Vec::with_capacity((rgb.len() / 4).max(1024));
    JpegEncoder::new_with_quality(&mut out, 86)
        .encode(rgb.as_raw(), rgb.width(), rgb.height(), image::ColorType::Rgb8.into())
        .map_err(|e| e.to_string())?;
    Ok(out)
}

fn resize_thumb(bytes: &[u8], px: u32) -> Result<Option<Vec<u8>>, String> {
    if px < 16 || px >= 512 || bytes.len() < 64 || bytes.len() > 20 * 1024 * 1024 {
        return Err("invalid size or payload".into());
    }
    let img = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    if (w.max(h) as f32) <= (px as f32) * 1.15 {
        return Ok(None); // 原图已足够小，不二次压缩（与原 nativeImage 分支一致）
    }
    let resized = img.resize_exact(px, px, FilterType::Lanczos3);
    let mut buf = Vec::with_capacity(32 * 1024);
    JpegEncoder::new_with_quality(&mut buf, 86)
        .encode_image(&resized)
        .map_err(|e| e.to_string())?;
    Ok(Some(buf))
}

fn run_selftest() -> bool {
    // 合成 600x600 渐变图测试缩放，测试 96px 小图跳过规则
    let mut raw = image::RgbImage::new(600, 600);
    for y in 0..600 {
        for x in 0..600 {
            raw.put_pixel(x, y, image::Rgb([(x % 256) as u8, (y % 256) as u8, 128]));
        }
    }
    let dyn_img = image::DynamicImage::ImageRgb8(raw);
    let big_jpg = match encode_jpeg_rgb(&dyn_img) {
        Ok(b) => b,
        Err(_) => return false,
    };
    let thumb_ok = matches!(resize_thumb(&big_jpg, 112), Ok(Some(ref out)) if out.len() > 128);
    let small_png = image::DynamicImage::ImageRgb8(image::RgbImage::new(96, 96));
    let mut sp = std::io::Cursor::new(Vec::new());
    let small_bytes = if small_png.write_to(&mut sp, image::ImageFormat::Png).is_ok() { sp.into_inner() } else { Vec::new() };
    let skip_ok = matches!(resize_thumb(&small_bytes, 112), Ok(None));
    thumb_ok && skip_ok
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--selftest") {
        let ok = run_selftest();
        println!("{{\"ok\":{},\"version\":\"1.0.0\"}}", if ok { "true" } else { "false" });
        std::process::exit(if ok { 0 } else { 1 });
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) if !l.trim().is_empty() => l,
            Ok(_) => continue,
            Err(_) => break,
        };
        let val: serde_json::Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let id = val.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let px = val.get("px").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let resp = match val.get("b64").and_then(|v| v.as_str()).map(|s| STANDARD.decode(s)) {
            Some(Ok(bytes)) => match resize_thumb(&bytes, px) {
                Ok(Some(jpg)) => format!(
                    "{{\"id\":{},\"ok\":true,\"skip\":false,\"b64\":\"{}\"}}",
                    id,
                    STANDARD.encode(&jpg)
                ),
                Ok(None) => format!("{{\"id\":{},\"ok\":true,\"skip\":true}}", id),
                Err(_) => format!("{{\"id\":{},\"ok\":false}}", id),
            },
            _ => format!("{{\"id\":{},\"ok\":false}}", id),
        };
        if writeln!(out, "{}", resp).is_err() {
            break;
        }
        let _ = out.flush();
    }
}
