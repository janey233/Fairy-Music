// Fairy Music 原生图像工作进程
// 协议（stdin 每行一个 JSON，stdout 每行一个 JSON）：
//  1) 缩略图：{"id": number, "b64": string, "px": number}
//     输出 {"id": number, "ok": bool, "skip": bool, "b64"?: string, "w"?: number, "h"?: number}
//  2) 封面取色（v6.10.18）：{"id": number, "b64": string, "palette": true}
//     输出 {"id": number, "ok": bool, "palette"?: {"c1":{h,s,l},"c2":{...},"c3":{...}}}
// 与正式版 nativeImage 规则对齐：原图最大边 <= targetPx * 1.15 时不放大返回 skip=true；
// 精确输出 px*px、JPEG quality=86。取色在 Rust 内完成解码 + 48x48 采样，与 renderer/js/visual.js 算法一致。
// stdin EOF 时立即退出（父进程退出自动跟随，不留孤儿进程）。
use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::GenericImageView;
use serde_json::{json, Value};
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

fn clamp_f(v: f64, lo: f64, hi: f64) -> f64 {
    v.max(lo).min(hi)
}

fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let (r, g, b) = (r / 255.0, g / 255.0, b / 255.0);
    let mx = r.max(g).max(b);
    let mn = r.min(g).min(b);
    let l = (mx + mn) / 2.0;
    let d = mx - mn;
    let mut h = 0.0;
    let mut s = 0.0;
    if d > 1e-6 {
        s = if l > 0.5 { d / (2.0 - mx - mn) } else { d / (mx + mn) };
        if mx == r {
            h = ((g - b) / d + if g < b { 6.0 } else { 0.0 }) / 6.0;
        } else if mx == g {
            h = ((b - r) / d + 2.0) / 6.0;
        } else {
            h = ((r - g) / d + 4.0) / 6.0;
        }
    }
    (h * 360.0, s * 100.0, l * 100.0)
}

fn hue_dist(a: f64, b: f64) -> f64 {
    let d = (a - b).abs() % 360.0;
    if d > 180.0 { 360.0 - d } else { d }
}

struct Bin {
    w: f64,
    r: f64,
    g: f64,
    b: f64,
    sin: f64,
    cos: f64,
}

/// 从封面字节提取主色/辅色/点缀色；算法与 renderer/js/visual.js 的 samplePixels 保持一致。
fn extract_palette(bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() < 64 || bytes.len() > 20 * 1024 * 1024 {
        return Err("invalid payload".into());
    }
    let img = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    // 48x48 采样，比原图解码后全量扫描轻得多；三角形滤波足以还原主色调
    let small = img.resize_exact(48, 48, FilterType::Triangle).to_rgba8();
    let bins_n = 24usize;
    let step = 360.0 / bins_n as f64;
    let mut bins: Vec<Bin> = (0..bins_n)
        .map(|_| Bin { w: 0.0, r: 0.0, g: 0.0, b: 0.0, sin: 0.0, cos: 0.0 })
        .collect();
    for px in small.pixels() {
        let a = px[3];
        if a < 128 {
            continue;
        }
        let (r, g, b) = (px[0] as f64, px[1] as f64, px[2] as f64);
        let (hue, sat, lum) = rgb_to_hsl(r, g, b);
        if lum < 8.0 || lum > 97.0 {
            continue;
        }
        // 饱和度权重优先于面积权重，防止灰墙/肤色/白底把主色稀释成中性色
        let weight = 0.012 + (sat / 100.0).powf(1.35) * (0.35 + 0.65 * (std::f64::consts::PI * lum / 100.0).sin());
        let rad = hue * std::f64::consts::PI / 180.0;
        let idx = ((hue / step).floor() as usize) % bins_n;
        let bin = &mut bins[idx];
        bin.w += weight;
        bin.r += r * weight;
        bin.g += g * weight;
        bin.b += b * weight;
        bin.sin += rad.sin() * weight;
        bin.cos += rad.cos() * weight;
    }
    struct Ranked {
        w: f64,
        h: f64,
        s: f64,
        l: f64,
    }
    let mut ranked: Vec<Ranked> = Vec::new();
    for bin in bins.iter() {
        if bin.w <= 0.0 {
            continue;
        }
        let mut mean_hue = bin.sin.atan2(bin.cos) * 180.0 / std::f64::consts::PI;
        mean_hue = ((mean_hue % 360.0) + 360.0) % 360.0;
        let (_, s, l) = rgb_to_hsl(bin.r / bin.w, bin.g / bin.w, bin.b / bin.w);
        ranked.push(Ranked { w: bin.w, h: mean_hue, s, l });
    }
    ranked.sort_by(|a, b| b.w.partial_cmp(&a.w).unwrap_or(std::cmp::Ordering::Equal));
    if ranked.is_empty() {
        return Err("no color bins".into());
    }
    let dom = &ranked[0];
    let c1 = (
        dom.h,
        clamp_f((dom.s * 1.25).max(48.0), 46.0, 90.0),
        clamp_f(dom.l, 44.0, 58.0),
    );
    // 辅色选色相差 >= 22° 的真实第二大色群
    let mut sec: Option<&Ranked> = None;
    let mut sec_score = -1.0_f64;
    for r in ranked.iter().skip(1) {
        let d = hue_dist(r.h, dom.h);
        if d < 22.0 {
            continue;
        }
        let score = (0.3 + d / 180.0) * (r.w / dom.w + 0.2).min(1.4);
        if score > sec_score {
            sec_score = score;
            sec = Some(r);
        }
    }
    let c2 = match sec {
        Some(s) => (s.h, clamp_f((s.s * 1.12).max(52.0), 50.0, 92.0), clamp_f(s.l, 42.0, 58.0)),
        None => {
            let h = (dom.h + if dom.h < 200.0 { 36.0 } else { -36.0 } + 360.0) % 360.0;
            (h, clamp_f(dom.s * 0.96, 50.0, 86.0), clamp_f(dom.l + 3.0, 44.0, 58.0))
        }
    };
    // 点缀色：优先高饱和且与主色拉开色相差的像素群
    let mut acc: Option<&Ranked> = None;
    let mut acc_score = -1.0_f64;
    for r in ranked.iter() {
        let d = hue_dist(r.h, dom.h);
        if d < 16.0 {
            continue;
        }
        let score = r.w * (r.s / 100.0) * (0.5 + d / 180.0);
        if score > acc_score {
            acc_score = score;
            acc = Some(r);
        }
    }
    let c3 = match acc {
        Some(a) => (a.h, clamp_f(a.s + 8.0, 62.0, 96.0), clamp_f(a.l + 8.0, 58.0, 74.0)),
        None => ((dom.h + 52.0) % 360.0, clamp_f(dom.s * 0.9 + 8.0, 56.0, 90.0), 66.0),
    };
    let obj = |c: (f64, f64, f64)| json!({
        "h": (c.0 * 100.0).round() / 100.0,
        "s": (c.1 * 100.0).round() / 100.0,
        "l": (c.2 * 100.0).round() / 100.0,
    });
    Ok(json!({ "c1": obj(c1), "c2": obj(c2), "c3": obj(c3) }))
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
    let pal_ok = match extract_palette(&big_jpg) {
        Ok(v) => ["c1", "c2", "c3"].iter().all(|k| {
            v.get(*k).map(|c| {
                ["h", "s", "l"].iter().all(|f| c.get(*f).and_then(|x| x.as_f64()).is_some())
            }).unwrap_or(false)
        }),
        Err(_) => false,
    };
    thumb_ok && skip_ok && pal_ok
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
        let want_palette = val.get("palette").and_then(|v| v.as_bool()).unwrap_or(false);
        let px = val.get("px").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let resp = match val.get("b64").and_then(|v| v.as_str()).map(|s| STANDARD.decode(s)) {
            Some(Ok(bytes)) => {
                if want_palette {
                    match extract_palette(&bytes) {
                        Ok(pal) => format!("{{\"id\":{},\"ok\":true,\"palette\":{}}}", id, pal),
                        Err(_) => format!("{{\"id\":{},\"ok\":false}}", id),
                    }
                } else {
                    match resize_thumb(&bytes, px) {
                        Ok(Some(jpg)) => format!(
                            "{{\"id\":{},\"ok\":true,\"skip\":false,\"b64\":\"{}\"}}",
                            id,
                            STANDARD.encode(&jpg)
                        ),
                        Ok(None) => format!("{{\"id\":{},\"ok\":true,\"skip\":true}}", id),
                        Err(_) => format!("{{\"id\":{},\"ok\":false}}", id),
                    }
                }
            }
            _ => format!("{{\"id\":{},\"ok\":false}}", id),
        };
        if writeln!(out, "{}", resp).is_err() {
            break;
        }
        let _ = out.flush();
    }
}
