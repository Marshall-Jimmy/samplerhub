//! Headless egui runner for tests and captures. No window server, OpenGL context,
//! clipboard, native dialogs, browser, output device or microphone is needed.
use super::*;
use anyhow::{Context as _, Result, ensure};
use egui::epaint::{ImageDelta, Primitive, Vertex};
use std::sync::atomic::AtomicBool;

static ACTIVE: AtomicBool = AtomicBool::new(false);
pub fn active() -> bool {
    ACTIVE.load(Ordering::Acquire)
}
pub fn open_url(url: &str) -> std::io::Result<()> {
    if active() {
        return Ok(());
    }
    webbrowser::open(url)
}
/// Native file dialogs are only available to an interactive desktop.
pub struct FileDialog(Option<rfd::FileDialog>);
impl FileDialog {
    pub fn new() -> Self {
        Self((!active()).then(rfd::FileDialog::new))
    }
    pub fn set_title(self, name: &str) -> Self {
        Self(self.0.map(|d| d.set_title(name)))
    }
    pub fn set_file_name(self, name: impl Into<String>) -> Self {
        Self(self.0.map(|d| d.set_file_name(name.into())))
    }
    pub fn add_filter(self, name: &str, extensions: &[&str]) -> Self {
        Self(self.0.map(|d| d.add_filter(name, extensions)))
    }
    pub fn save_file(self) -> Option<PathBuf> {
        self.0?.save_file()
    }
    pub fn pick_file(self) -> Option<PathBuf> {
        self.0?.pick_file()
    }
    pub fn pick_files(self) -> Option<Vec<PathBuf>> {
        self.0?.pick_files()
    }
    pub fn pick_folder(self) -> Option<PathBuf> {
        self.0?.pick_folder()
    }
    pub fn pick_folders(self) -> Option<Vec<PathBuf>> {
        self.0?.pick_folders()
    }
}

#[derive(Default)]
struct PainterCpu {
    textures: HashMap<TextureId, Arc<ColorImage>>,
}
impl PainterCpu {
    fn upload(&mut self, id: TextureId, delta: &ImageDelta) -> Result<()> {
        let ImageData::Color(src) = &delta.image;
        if let Some([x, y]) = delta.pos {
            let dst = Arc::make_mut(
                self.textures
                    .get_mut(&id)
                    .context("Texture not allocated")?,
            );
            ensure!(
                y + src.height() <= dst.height() && x + src.width() <= dst.width(),
                "Invalid texture update"
            );
            for j in 0..src.height() {
                let idx = (y + j) * dst.width() + x;
                let start = j * src.width();
                dst.pixels[idx..idx + src.width()]
                    .copy_from_slice(&src.pixels[start..start + src.width()]);
            }
        } else {
            self.textures.insert(id, src.clone());
        }
        Ok(())
    }
    fn paint(
        &self,
        primitives: &[ClippedPrimitive],
        scale: f32,
        size: [usize; 2],
    ) -> Result<ColorImage> {
        let mut fb = ColorImage::filled(size, Color32::TRANSPARENT);
        for p in primitives {
            let Primitive::Mesh(mesh) = &p.primitive else {
                anyhow::bail!("Cannot rasterize a GPU callback in a headless capture")
            };
            let tex = self
                .textures
                .get(&mesh.texture_id)
                .context("Missing texture")?;
            let clip =
                Rect::from_min_max(p.clip_rect.min * scale, p.clip_rect.max * scale).intersect(
                    Rect::from_min_size(Pos2::ZERO, vec2(size[0] as f32, size[1] as f32)),
                );
            if !clip.is_positive() {
                continue;
            }
            for idx in mesh.indices.as_chunks::<3>().0 {
                let v = idx.map(|i| {
                    let mut v = mesh.vertices[i as usize];
                    v.pos *= scale;
                    v
                });
                triangle(&mut fb, tex, clip, v);
            }
        }
        Ok(fb)
    }
}
fn edge(a: Pos2, b: Pos2, c: Pos2) -> f32 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}
fn top_left(a: Pos2, b: Pos2) -> bool {
    a.y > b.y || (a.y == b.y && a.x < b.x)
}
fn sample(tex: &ColorImage, uv: Pos2) -> [f32; 4] {
    let [w, h] = tex.size;
    let x = (uv.x * w as f32 - 0.5).clamp(0., (w - 1) as f32);
    let y = (uv.y * h as f32 - 0.5).clamp(0., (h - 1) as f32);
    let (i, j) = (x as usize, y as usize);
    let (tx, ty) = (x - i as f32, y - j as f32);
    let (ii, jj) = ((i + 1).min(w - 1), (j + 1).min(h - 1));
    let (a, b, c, d) = (tex[(i, j)], tex[(ii, j)], tex[(i, jj)], tex[(ii, jj)]);
    std::array::from_fn(|k| {
        let lo = f32::from(a[k]) * (1. - tx) + f32::from(b[k]) * tx;
        let hi = f32::from(c[k]) * (1. - tx) + f32::from(d[k]) * tx;
        (lo * (1. - ty) + hi * ty) / 255.
    })
}
fn triangle(fb: &mut ColorImage, tex: &ColorImage, clip: Rect, mut v: [Vertex; 3]) {
    let mut area = edge(v[0].pos, v[1].pos, v[2].pos);
    if area.abs() < 1e-7 {
        return;
    }
    if area < 0. {
        v.swap(1, 2);
        area = -area;
    }
    let [a, b, c] = v;
    let (p, q, r) = (a.pos, b.pos, c.pos);
    let lo = p.min(q).min(r).max(clip.min);
    let hi = p.max(q).max(r).min(clip.max);
    let inclusive = [top_left(q, r), top_left(r, p), top_left(p, q)];
    let constant_uv = a.uv == b.uv && a.uv == c.uv;
    let texel = if constant_uv {
        sample(tex, a.uv)
    } else {
        [0.; 4]
    };
    let flat = a.color == b.color && a.color == c.color;
    let solid = constant_uv && flat && texel == [1.; 4] && a.color.a() == 255;
    let width = fb.width();
    for y in (lo.y - 0.5).ceil() as usize..(hi.y - 0.5).ceil() as usize {
        for x in (lo.x - 0.5).ceil() as usize..(hi.x - 0.5).ceil() as usize {
            let pt = pos2(x as f32 + 0.5, y as f32 + 0.5);
            let weights = [edge(q, r, pt), edge(r, p, pt), edge(p, q, pt)];
            if (0..3).any(|i| weights[i] < 0. || weights[i] == 0. && !inclusive[i]) {
                continue;
            }
            let pixel = &mut fb.pixels[y * width + x];
            if solid {
                *pixel = a.color;
                continue;
            }
            let [s, t, u] = weights.map(|n| n / area);
            let color = if constant_uv {
                texel
            } else {
                sample(tex, a.uv * s + b.uv.to_vec2() * t + c.uv.to_vec2() * u)
            };
            let mut src = [0f32; 4];
            for j in 0..4 {
                let interp = if flat {
                    f32::from(a.color[j])
                } else {
                    f32::from(a.color[j]) * s
                        + f32::from(b.color[j]) * t
                        + f32::from(c.color[j]) * u
                };
                src[j] = color[j] * interp;
            }
            let back = 1. - src[3] / 255.;
            let channel = |j: usize| (src[j] + f32::from(pixel[j]) * back).round() as u8;
            *pixel =
                Color32::from_rgba_premultiplied(channel(0), channel(1), channel(2), channel(3));
        }
    }
}
pub(crate) fn run(launch: crate::Launch, prefs: Preferences) -> Result<()> {
    ACTIVE.store(true, Ordering::Release);
    let density = launch
        .density
        .unwrap_or(if cfg!(target_os = "macos") { 2. } else { 1. });
    ensure!((0.75..=4.).contains(&density), "Invalid native density");
    let [w, h] = launch.size.unwrap_or([1280., 800.]);
    ensure!(
        w >= 400. && h >= 300. && w * density <= 7680. && h * density <= 4320.,
        "Invalid viewport size"
    );
    let physical = [
        (w * density).round() as usize,
        (h * density).round() as usize,
    ];
    let ctx = Context::default();
    let mut app = Hub::create(&ctx, launch, prefs);
    let mut raster = PainterCpu::default();
    let mut events = vec![];
    let start = Instant::now();
    loop {
        ensure!(
            start.elapsed() < Duration::from_secs(120),
            "Offscreen run timed out"
        );
        let mut raw = RawInput {
            screen_rect: Some(Rect::from_min_size(
                Pos2::ZERO,
                vec2(w, h) / ctx.zoom_factor(),
            )),
            time: Some(start.elapsed().as_secs_f64()),
            events: std::mem::take(&mut events),
            focused: true,
            ..Default::default()
        };
        let info = raw.viewports.entry(ViewportId::ROOT).or_default();
        info.native_pixels_per_point = Some(density);
        info.focused = Some(true);
        info.inner_rect = raw.screen_rect;
        app.verify_input(&mut raw);
        let output = ctx.run(raw, |ctx| app.draw_frame(ctx, None));
        let mut requests = vec![];
        let mut close = false;
        for viewport in output.viewport_output.into_values() {
            for command in viewport.commands {
                match command {
                    ViewportCommand::Screenshot(data) => requests.push(data),
                    ViewportCommand::Close => close = true,
                    _ => {}
                }
            }
        }
        for (id, delta) in output.textures_delta.set {
            raster.upload(id, &delta)?;
        }
        if !requests.is_empty() {
            let draw = ctx.tessellate(output.shapes, output.pixels_per_point);
            let image = Arc::new(raster.paint(&draw, output.pixels_per_point, physical)?);
            for data in requests {
                events.push(Event::Screenshot {
                    viewport_id: ViewportId::ROOT,
                    user_data: data,
                    image: image.clone(),
                });
            }
        }
        for id in output.textures_delta.free {
            raster.textures.remove(&id);
        }
        if close {
            break;
        }
        std::thread::sleep(Duration::from_millis(if app.launch.verify.is_some() {
            12
        } else {
            18
        }));
    }
    ensure!(
        app.output_written,
        "This offscreen run did not write its output"
    );
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn adjacent_triangles_do_not_double_blend() {
        let mut fb = ColorImage::filled([6, 5], Color32::BLACK);
        let tex = ColorImage::filled([1, 1], Color32::WHITE);
        let clip = Rect::from_min_max(pos2(1., 1.), pos2(5., 4.));
        let vertex = |x, y| Vertex {
            pos: pos2(x, y),
            uv: Pos2::ZERO,
            color: Color32::from_white_alpha(128),
        };
        let a = vertex(0., 0.);
        let b = vertex(5., 0.);
        let c = vertex(5., 5.);
        let d = vertex(0., 5.);
        triangle(&mut fb, &tex, clip, [a, b, c]);
        triangle(&mut fb, &tex, clip, [a, d, c]);
        for y in 0..5 {
            for x in 0..6 {
                assert_eq!(
                    fb[(x, y)].r(),
                    if (1..5).contains(&x) && (1..4).contains(&y) {
                        128
                    } else {
                        0
                    }
                );
            }
        }
    }
}
