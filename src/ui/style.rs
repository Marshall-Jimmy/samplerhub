use egui::*;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, OnceLock},
};

use samplerhub::prefs::Language;
thread_local! {
    static LABELS: std::cell::Cell<Option<&'static Language>> = const { std::cell::Cell::new(None) };
}
pub fn activate_labels(id: &str) -> &'static Language {
    let lang = Language::shared(id);
    LABELS.set((id != "zh-CN").then_some(lang));
    lang
}
/// Apply only to UI copy. User data and widget identities keep their literal values.
pub fn tr(s: &str) -> &str {
    LABELS.get().map_or(s, |lang| lang.t(s))
}

pub const fn rgb(n: u32) -> Color32 {
    Color32::from_rgb((n >> 16) as u8, (n >> 8) as u8, n as u8)
}
pub fn rect(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect::from_min_size(pos2(x, y), vec2(w.max(0.), h.max(0.)))
}
pub fn centered(c: Pos2, w: f32, h: f32) -> Rect {
    Rect::from_center_size(c, vec2(w, h))
}
pub fn tint(color: Color32, opacity: u8) -> Color32 {
    Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), opacity)
}
pub fn line(p: &Painter, a: Pos2, b: Pos2, c: Color32) {
    p.line_segment([a, b], Stroke::new(1_f32, c));
}
pub fn hline(p: &Painter, x: f32, end: f32, y: f32, c: Color32) {
    line(p, pos2(x, y), pos2(end, y), c)
}
pub fn vline(p: &Painter, x: f32, y: f32, end: f32, c: Color32) {
    line(p, pos2(x, y), pos2(x, end), c)
}
pub fn frame(p: &Painter, r: Rect, radius: u8, bg: Color32, border: Color32) {
    p.rect(
        r,
        radius,
        bg,
        Stroke::new(0.8_f32, border),
        StrokeKind::Inside,
    );
}
pub fn shadow(p: &Painter, r: Rect, radius: u8, opacity: u8) {
    let shadow = epaint::Shadow {
        offset: [0, 1],
        blur: 5,
        spread: 0,
        color: Color32::from_black_alpha(opacity),
    };
    p.add(shadow.as_shape(r, radius));
}
#[derive(Clone, Copy)]
pub struct Palette {
    pub dark: bool,
    pub bg: Color32,
    pub title: Color32,
    pub sidebar: Color32,
    pub text: Color32,
    pub secondary: Color32,
    pub muted: Color32,
    pub border: Color32,
    pub stroke: Color32,
    pub accent: Color32,
    pub field: Color32,
    pub surface: Color32,
    pub raised: Color32,
    pub hover: Color32,
    pub selected: Color32,
    pub track: Color32,
    pub wave: Color32,
    pub red: Color32,
    pub green: Color32,
    pub orange: Color32,
}
impl Palette {
    pub fn new(dark: bool, accent: u32) -> Self {
        let pair = |a, b| rgb(if dark { b } else { a });
        Self {
            dark,
            bg: pair(0xffffff, 0x1c1c1e),
            title: pair(0xf8f8fa, 0x272729),
            sidebar: pair(0xededf1, 0x242427),
            text: pair(0x1d1d1f, 0xf5f5f7),
            secondary: pair(0x66666b, 0xccccd2),
            muted: pair(0x85858b, 0xaaaab2),
            border: pair(0xe7e7ea, 0x38383d),
            stroke: pair(0xdddde2, 0x46464d),
            accent: if accent == 0 {
                pair(0x007aff, 0x3797ff)
            } else {
                rgb(accent)
            },
            field: pair(0xffffff, 0x303034),
            surface: pair(0xf7f7fa, 0x252528),
            raised: pair(0xffffff, 0x404047),
            hover: pair(0xf4f6fa, 0x303036),
            selected: pair(0xdedee3, 0x414146),
            track: pair(0xededf0, 0x37373c),
            wave: pair(0x9e9ea4, 0xa3a3ad),
            red: pair(0xf1434a, 0xff6969),
            green: pair(0x21ac60, 0x38d978),
            orange: pair(0xfb9300, 0xffae39),
        }
    }
    pub fn wash(self) -> Color32 {
        if self.dark {
            tint(self.accent, 42)
        } else {
            tint(self.accent, 22)
        }
    }
    pub fn apply(self, ctx: &Context) {
        let mut visuals = if self.dark {
            Visuals::dark()
        } else {
            Visuals::light()
        };
        visuals.override_text_color = Some(self.text);
        visuals.panel_fill = self.bg;
        visuals.window_fill = self.bg;
        visuals.window_stroke = Stroke::new(0.8_f32, self.border);
        visuals.window_corner_radius = CornerRadius::same(14);
        visuals.menu_corner_radius = CornerRadius::same(10);
        visuals.extreme_bg_color = self.field;
        visuals.faint_bg_color = self.surface;
        visuals.selection.bg_fill = tint(self.accent, 76);
        visuals.selection.stroke = Stroke::new(1_f32, self.accent);
        visuals.widgets.inactive.weak_bg_fill = self.track;
        visuals.widgets.inactive.bg_stroke = Stroke::new(0.7_f32, self.stroke);
        visuals.widgets.hovered.bg_stroke = Stroke::new(1_f32, self.accent);
        visuals.widgets.hovered.weak_bg_fill = self.wash();
        visuals.widgets.active.weak_bg_fill = self.wash();
        visuals.hyperlink_color = self.accent;
        visuals.text_cursor.stroke = Stroke::new(1.2_f32, self.accent);
        for widget in [
            &mut visuals.widgets.inactive,
            &mut visuals.widgets.hovered,
            &mut visuals.widgets.active,
            &mut visuals.widgets.open,
        ] {
            widget.corner_radius = CornerRadius::same(7);
            widget.expansion = 0.;
        }
        ctx.set_visuals(visuals);
        ctx.style_mut(|style| {
            style.spacing.item_spacing = vec2(8., 7.);
            style.spacing.button_padding = vec2(10., 5.);
            style.spacing.interact_size.y = 26.;
            style.spacing.window_margin = Margin::same(18);
            style.spacing.menu_margin = Margin::same(6);
            style.text_styles.insert(TextStyle::Body, font(13.0));
            style.text_styles.insert(TextStyle::Button, font(13.0));
            style.text_styles.insert(TextStyle::Heading, strong(18.0));
            style.interaction.selectable_labels = false;
            style.animation_time = 0.14;
        });
    }
}
pub fn font(size: f32) -> FontId {
    FontId::proportional(size)
}
pub fn medium(size: f32) -> FontId {
    FontId::new(size, FontFamily::Name("medium".into()))
}
pub fn strong(size: f32) -> FontId {
    FontId::new(size, FontFamily::Name("strong".into()))
}
pub fn txt(
    p: &Painter,
    at: Pos2,
    anchor: Align2,
    s: impl AsRef<str>,
    f: FontId,
    c: Color32,
) -> Rect {
    p.text(at, anchor, s.as_ref(), f, c)
}
pub fn left(p: &Painter, x: f32, y: f32, s: impl AsRef<str>, size: f32, c: Color32) {
    txt(p, pos2(x, y), Align2::LEFT_CENTER, s, font(size), c);
}
pub fn center(p: &Painter, r: Rect, s: impl AsRef<str>, size: f32, c: Color32) {
    txt(p, r.center(), Align2::CENTER_CENTER, s, font(size), c);
}
pub fn right(p: &Painter, x: f32, y: f32, s: impl AsRef<str>, size: f32, c: Color32) {
    txt(p, pos2(x, y), Align2::RIGHT_CENTER, s, font(size), c);
}
pub fn fit(p: &Painter, r: Rect, s: &str, f: FontId, c: Color32) {
    if r.width() < 3.0 || !p.clip_rect().intersects(r) {
        return;
    }
    let mut job = egui::text::LayoutJob::simple_singleline(s.to_owned(), f, c);
    job.wrap.max_width = r.width();
    job.wrap.max_rows = 1;
    job.wrap.break_anywhere = true;
    let g = p.layout_job(job);
    p.galley(pos2(r.left(), r.center().y - g.size().y * 0.5), g, c);
}
pub fn hit(ui: &Ui, r: Rect, id: impl std::hash::Hash) -> Response {
    ui.interact(r, ui.make_persistent_id(id), Sense::click())
        .on_hover_cursor(CursorIcon::PointingHand)
}
pub fn drag_hit(ui: &Ui, r: Rect, id: impl std::hash::Hash) -> Response {
    ui.interact(r, ui.make_persistent_id(id), Sense::click_and_drag())
        .on_hover_cursor(CursorIcon::PointingHand)
}

struct Fonts {
    latin: Vec<(&'static str, memmap2::Mmap, u32)>,
    cjk: Vec<(&'static str, memmap2::Mmap, [u32; 3])>,
}
fn mapped(path: impl Into<PathBuf>, index: u32) -> Option<memmap2::Mmap> {
    let file = std::fs::File::open(path.into()).ok()?;
    // Only read-only system font files are mapped, and they stay mapped for the process lifetime.
    let map = unsafe { memmap2::MmapOptions::new().map(&file).ok()? };
    ttf_parser::Face::parse(&map, index).ok()?;
    Some(map)
}
fn system_fonts() -> Fonts {
    let mut fonts = Fonts {
        latin: vec![],
        cjk: vec![],
    };
    if cfg!(target_os = "macos") {
        for (name, path, idx) in [
            ("Regular", "SFNS.ttf", 0),
            ("Medium", "HelveticaNeue.ttc", 10),
            ("Bold", "HelveticaNeue.ttc", 1),
        ] {
            if let Some(m) = mapped(format!("/System/Library/Fonts/{path}"), idx) {
                fonts.latin.push((name, m, idx));
            }
        }
        let assets = std::fs::read_dir("/System/Library/AssetsV2")
            .into_iter()
            .flatten()
            .flatten();
        for root in assets.filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("com_apple_MobileAsset_Font")
        }) {
            for dir in std::fs::read_dir(root.path())
                .into_iter()
                .flatten()
                .flatten()
            {
                if let Some(map) = mapped(dir.path().join("AssetData/PingFang.ttc"), 3) {
                    let mut idx = [3, 3, 3];
                    for i in 0..ttf_parser::fonts_in_collection(&map).unwrap_or(1) {
                        if let Ok(face) = ttf_parser::Face::parse(&map, i)
                            && face
                                .names()
                                .into_iter()
                                .filter(|n| n.name_id == ttf_parser::name_id::FAMILY)
                                .any(|n| n.to_string().is_some_and(|s| s == "PingFang SC"))
                        {
                            match face.weight().to_number() {
                                400 => idx[0] = i,
                                500 => idx[1] = i,
                                600 => idx[2] = i,
                                _ => {}
                            }
                        }
                    }
                    fonts.cjk.push(("PingFang", map, idx));
                    break;
                }
            }
        }
        if fonts.cjk.is_empty()
            && let Some(m) = mapped("/System/Library/Fonts/STHeiti Light.ttc", 1)
        {
            fonts.cjk.push(("Heiti", m, [1; 3]));
        }
        if let Some(m) = mapped("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", 0) {
            fonts.cjk.push(("Unicode", m, [0; 3]));
        }
    } else if cfg!(windows) {
        let base =
            PathBuf::from(std::env::var_os("WINDIR").unwrap_or_else(|| "C:\\Windows".into()))
                .join("Fonts");
        for (name, file) in [
            ("Regular", "segoeui.ttf"),
            ("Medium", "seguisb.ttf"),
            ("Bold", "segoeuib.ttf"),
        ] {
            if let Some(m) = mapped(base.join(file), 0) {
                fonts.latin.push((name, m, 0));
            }
        }
        for (name, file) in [
            ("YaHei", "msyh.ttc"),
            ("Jp", "YuGothM.ttc"),
            ("Ko", "malgun.ttf"),
            ("Simsun", "simsun.ttc"),
        ] {
            if let Some(m) = mapped(base.join(file), 0) {
                fonts.cjk.push((name, m, [0; 3]));
            }
        }
    } else {
        for (name, file) in [
            ("Regular", "DejaVuSans.ttf"),
            ("Bold", "DejaVuSans-Bold.ttf"),
        ] {
            if let Some(m) = mapped(format!("/usr/share/fonts/truetype/dejavu/{file}"), 0) {
                fonts.latin.push((name, m, 0));
            }
        }
        for path in [
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
        ] {
            if let Some(m) = mapped(path, 0) {
                fonts.cjk.push(("CJK", m, [0; 3]));
                break;
            }
        }
    }
    // Non-standard installations may keep Chinese faces under a different name.
    // Only enumerate fonts when none of the normal platform paths was usable.
    if fonts.cjk.is_empty() {
        let mut db = fontdb::Database::new();
        let root = if cfg!(windows) {
            PathBuf::from(std::env::var_os("WINDIR").unwrap_or_else(|| "C:\\Windows".into()))
                .join("Fonts")
        } else if cfg!(target_os = "macos") {
            PathBuf::from("/System/Library/Fonts")
        } else {
            PathBuf::from("/usr/share/fonts")
        };
        db.load_fonts_dir(root);
        let mut choices: Vec<_> = db
            .faces()
            .filter(|f| f.style == fontdb::Style::Normal)
            .collect();
        choices.sort_by_key(|f| (!f.post_script_name.contains("SC"), f.weight.0.abs_diff(400)));
        for face in choices {
            if let fontdb::Source::File(path) = &face.source
                && let Some(data) = mapped(path, face.index)
                && ttf_parser::Face::parse(&data, face.index)
                    .is_ok_and(|f| "采样库".chars().all(|c| f.glyph_index(c).is_some()))
            {
                fonts.cjk.push(("SystemCJK", data, [face.index; 3]));
                break;
            }
        }
    }
    fonts
}
pub fn install_fonts(ctx: &Context) {
    static FONTS: OnceLock<Fonts> = OnceLock::new();
    let set = FONTS.get_or_init(system_fonts);
    let mut fonts = FontDefinitions::default();
    let default = fonts.families[&FontFamily::Proportional].clone();
    for (name, m, index) in &set.latin {
        let mut f = FontData::from_static(m);
        f.index = *index;
        fonts.font_data.insert(name.to_string(), Arc::new(f));
    }
    for (weight, (family, latin)) in [
        (FontFamily::Proportional, "Regular"),
        (medium(12.).family, "Medium"),
        (strong(12.).family, "Bold"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut names = vec![];
        if fonts.font_data.contains_key(latin) {
            names.push(latin.to_string());
        }
        if latin != "Regular" && fonts.font_data.contains_key("Regular") {
            names.push("Regular".to_string());
        }
        for (name, m, indices) in &set.cjk {
            let key = format!("{name}-{}", indices[weight]);
            let mut f = FontData::from_static(m);
            f.index = indices[weight];
            fonts.font_data.insert(key.clone(), Arc::new(f));
            names.push(key);
        }
        names.extend(default.iter().cloned());
        fonts.families.insert(family, names);
    }
    if let Some(mono) = fonts.families.get_mut(&FontFamily::Monospace) {
        for (name, _, indices) in &set.cjk {
            mono.push(format!("{name}-{}", indices[0]));
        }
    }
    ctx.set_fonts(fonts);
}

pub struct Icons {
    texture: TextureHandle,
    uv: HashMap<String, [Rect; 3]>,
    pub density: f32,
}
impl Icons {
    pub fn new(ctx: &Context) -> Self {
        use resvg::{tiny_skia, usvg};
        let data: std::collections::BTreeMap<String, String> =
            serde_json::from_str(include_str!("../../assets/icons.json")).unwrap();
        let density = ctx.pixels_per_point().clamp(1., 4.);
        let sizes = [14., 16., 22.];
        let cell = (22. * density).ceil() as u32 + 4;
        let w = cell * 18;
        let h = cell * ((data.len() * 3).div_ceil(18) as u32);
        let mut sheet = tiny_skia::Pixmap::new(w, h).unwrap();
        let mut uv = HashMap::new();
        for (i, (key, markup)) in data.into_iter().enumerate() {
            let filled = matches!(
                key.as_str(),
                "heartFilled" | "backward" | "forward" | "pause"
            );
            let attrs = if filled {
                "fill='white' stroke='none'"
            } else {
                "fill='none' stroke='white'"
            };
            let svg = format!(
                "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' width='24' height='24' {attrs} stroke-width='1.65' stroke-linecap='round' stroke-linejoin='round'>{markup}</svg>"
            );
            let tree =
                usvg::Tree::from_str(&svg, &usvg::Options::default(), &usvg::Resolvers::default())
                    .expect("internal vector icon");
            let mut bounds = [Rect::NOTHING; 3];
            for (j, size) in sizes.into_iter().enumerate() {
                let x = ((i * 3 + j) % 18) as u32 * cell + 2;
                let y = ((i * 3 + j) / 18) as u32 * cell + 2;
                let dim = (size * density).round();
                let scale = dim / 24.;
                let tf = tiny_skia::Transform::from_row(scale, 0., 0., scale, x as f32, y as f32);
                resvg::render(&tree, tf, &mut sheet.as_mut());
                bounds[j] = rect(
                    x as f32 / w as f32,
                    y as f32 / h as f32,
                    dim / w as f32,
                    dim / h as f32,
                );
            }
            uv.insert(key, bounds);
        }
        let img = ColorImage::from_rgba_premultiplied([w as usize, h as usize], sheet.data());
        Self {
            texture: ctx.load_texture("SamplerHub glyphs", img, TextureOptions::LINEAR),
            uv,
            density,
        }
    }
    pub fn draw(&self, p: &Painter, name: &str, at: Pos2, size: f32, c: Color32) {
        let Some(uv) = self.uv.get(name) else { return };
        let idx = if size <= 14. {
            0
        } else if size <= 17. {
            1
        } else {
            2
        };
        let r = centered(at, size, size);
        let d = p.ctx().pixels_per_point();
        let r = Rect::from_min_size(
            pos2((r.left() * d).round() / d, (r.top() * d).round() / d),
            r.size(),
        );
        p.image(self.texture.id(), r, uv[idx], c);
    }
    pub fn category(&self, p: &Painter, name: &str, at: Pos2, size: f32, c: Color32) {
        let id = match name {
            "808 Bass" => "808".to_string(),
            "Sub Bass" => "sub".into(),
            "Synths" => "synth".into(),
            "Synth Lead" => "lead".into(),
            "Effects" => "fxgroup".into(),
            "Impulse Response" => "ir".into(),
            other => other.to_lowercase().replace([' ', '-'], ""),
        };
        self.draw(p, &format!("c_{id}"), at, size, c);
    }
}
#[derive(Clone, Copy)]
pub struct Skin<'a> {
    pub c: Palette,
    pub icons: &'a Icons,
    pub radius: u8,
}
impl Skin<'_> {
    pub fn icon(&self, p: &Painter, key: &str, x: f32, y: f32, size: f32, color: Color32) {
        self.icons.draw(p, key, pos2(x, y), size, color);
    }
    pub fn tool(
        &self,
        ui: &Ui,
        id: impl std::hash::Hash,
        r: Rect,
        key: &str,
        active: bool,
        help: &str,
    ) -> Response {
        let res = hit(ui, r, id);
        let c = self.c;
        if active || res.hovered() {
            ui.painter()
                .rect_filled(r, self.radius, if active { c.wash() } else { c.track });
        }
        self.icons.draw(
            ui.painter(),
            key,
            r.center(),
            16.,
            if active { c.accent } else { c.secondary },
        );
        if help.is_empty() {
            res
        } else {
            res.on_hover_text(help)
        }
    }
    pub fn button(
        &self,
        ui: &Ui,
        id: impl std::hash::Hash,
        r: Rect,
        icon: &str,
        label: &str,
        primary: bool,
    ) -> Response {
        let res = hit(ui, r, id);
        let p = ui.painter();
        let c = self.c;
        let bg = if primary {
            if res.is_pointer_button_down_on() {
                c.accent.gamma_multiply(0.8)
            } else if res.hovered() {
                c.accent.lerp_to_gamma(Color32::WHITE, 0.1)
            } else {
                c.accent
            }
        } else if res.hovered() {
            c.track
        } else {
            c.raised
        };
        if primary {
            p.rect_filled(r, self.radius, bg);
        } else {
            frame(p, r, self.radius, bg, c.stroke);
        }
        let text = if primary { Color32::WHITE } else { c.text };
        // Keep the icon inside the button in locales with longer labels.
        let icon_w = if icon.is_empty() { 0. } else { 21. };
        let available = (r.width() - icon_w - 10.).max(1.);
        let g = p.layout_no_wrap(label.into(), medium(12.5), text);
        let overflow = g.size().x > available;
        let res = if overflow {
            res.on_hover_text(label)
        } else {
            res
        };
        if !icon.is_empty() && (label.is_empty() || (overflow && available < 61.)) {
            let ink = if !primary && icon == "folderPlus" {
                c.accent
            } else {
                text
            };
            self.icons.draw(p, icon, r.center(), 14., ink);
            return res;
        }
        let start = r.center().x - (g.size().x.min(available) + icon_w) * 0.5;
        if !icon.is_empty() {
            self.icon(
                p,
                icon,
                start + 7.,
                r.center().y,
                14.,
                if !primary && icon == "folderPlus" {
                    c.accent
                } else {
                    text
                },
            );
        }
        if overflow {
            fit(
                p,
                rect(start + icon_w, r.top(), available, r.height()),
                label,
                medium(12.5),
                text,
            );
        } else {
            p.with_clip_rect(r.intersect(p.clip_rect())).galley(
                pos2(start + icon_w, r.center().y - g.size().y / 2.),
                g,
                text,
            );
        }
        res
    }
}
pub fn category_color(id: i64) -> Color32 {
    rgb(match id {
        100 | 1 | 101 | 6 => 0xff454d,
        2 | 3 | 9 | 20 => 0xff8600,
        4 | 5 | 21..=23 => 0xf5ac00,
        7 | 8 | 102 | 10 | 16 | 25..=28 => 0x9465ff,
        15 | 104 | 13 | 14 | 17 | 42 | 43 => 0x22ba78,
        105 | 11 | 44 => 0xef5b91,
        107 | 12 | 18 | 45..=48 | 113 | 114 => 0xe97642,
        108..=112 => 0x00a5ad,
        _ => 0x168cff,
    })
}
pub fn scroll(ui: &Ui, r: Rect, id: &str, offset: &mut f32, height: f32, c: Palette) {
    let max = (height - r.height()).max(0.);
    let over = ui.rect_contains_pointer(r);
    if over {
        let delta = ui.input(|i| i.smooth_scroll_delta.y);
        *offset -= delta;
    }
    *offset = offset.clamp(0., max);
    if max <= 0. || r.height() < 18. {
        return;
    }
    let rail = rect(r.right() - 9., r.top() + 1., 9., r.height() - 2.);
    let h = (rail.height() * r.height() / height)
        .max(22.)
        .min(rail.height() - 0.1);
    let thumb = rect(
        rail.left() + 2.,
        rail.top() + *offset / max * (rail.height() - h),
        5.,
        h,
    );
    let resp = ui.interact(rail, ui.id().with(("scroll", id)), Sense::click_and_drag());
    if resp.dragged() {
        *offset = (*offset + resp.drag_delta().y * max / (rail.height() - h)).clamp(0., max);
    }
    if resp.clicked()
        && let Some(pointer) = resp.interact_pointer_pos()
    {
        *offset = ((pointer.y - rail.top() - h / 2.) * max / (rail.height() - h)).clamp(0., max);
    }
    if over || resp.dragged() {
        ui.painter().rect_filled(
            thumb,
            3,
            tint(
                c.muted,
                if resp.hovered() || resp.dragged() {
                    150
                } else {
                    65
                },
            ),
        );
    }
}
pub fn peaks(samples: &[f32], count: usize) -> Vec<f32> {
    if samples.is_empty() || count == 0 {
        return vec![];
    }
    let n = samples.len();
    let mut raw = Vec::with_capacity(count);
    for i in 0..count {
        let from = i * n / count;
        let to = ((i + 1) * n / count).max(from + 1).min(n);
        let mut max = 0f32;
        let mut sum = 0f32;
        for &v in &samples[from..to] {
            let v = v.abs();
            max = max.max(v);
            sum += v;
        }
        raw.push(0.3 * max + 0.7 * sum / (to - from) as f32);
    }
    let mut smooth: Vec<_> = (0..count)
        .map(|i| raw[i] * 0.84 + (raw[i.saturating_sub(1)] + raw[(i + 1).min(count - 1)]) * 0.08)
        .collect();
    let mx = smooth.iter().copied().fold(0f32, f32::max);
    raw.copy_from_slice(&smooth);
    let p = *raw
        .select_nth_unstable_by(count * 92 / 100, f32::total_cmp)
        .1;
    let norm = (p * 1.05).max(mx * 0.55).max(0.02);
    for v in &mut smooth {
        *v = (*v / norm).powf(1.1).clamp(0.025, 0.98);
    }
    smooth
}
struct WaveBars {
    input: Box<[f32]>,
    heights: Arc<[f32]>,
}
type BarCache = lru::LruCache<(usize, usize), WaveBars>;
thread_local! {
    static WAVE_BARS:std::cell::RefCell<BarCache>=std::cell::RefCell::new(BarCache::new(512.try_into().unwrap()));
}
/// Lookup is O(1) by source and width. Confirm the data on a hit since allocator
/// addresses can be recycled after a reanalysis, eviction or library switch.
fn cached_bars(samples: &[f32], count: usize) -> Arc<[f32]> {
    if samples.len() > 4096 || count > 2048 {
        return peaks(samples, count).into();
    }
    WAVE_BARS.with_borrow_mut(|cache| {
        let key = (samples.as_ptr() as usize, count);
        if let Some(old) = cache.get(&key)
            && old.input.as_ref() == samples
        {
            return old.heights.clone();
        }
        let heights: Arc<[f32]> = peaks(samples, count).into();
        cache.put(
            key,
            WaveBars {
                input: samples.into(),
                heights: heights.clone(),
            },
        );
        heights
    })
}
pub fn wave(p: &Painter, r: Rect, samples: &[f32], progress: f32, hover: Option<f32>, c: Palette) {
    if !r.intersects(p.clip_rect()) || r.width() < 1. {
        return;
    }
    if samples.is_empty() {
        hline(p, r.left(), r.right(), r.center().y, c.stroke);
        for i in 0..(r.width() / 13.5) as i32 {
            let x = r.left() + 6. + i as f32 * 13.5;
            let h = if i % 4 == 0 { 4.5 } else { 2.5 };
            p.rect_filled(rect(x, r.center().y - h, 1.6, h * 2.), 1, tint(c.muted, 95));
        }
        return;
    }
    let n = ((r.width() / 3.4).floor() as usize)
        .max(24)
        .min(((r.width() / 2.2).floor() as usize).max(12));
    let bars = cached_bars(samples, n);
    let step = r.width() / n as f32;
    let width = (step - (step * 0.38 + 0.4).clamp(0.8, 1.8)).max(1.);
    let ppp = p.ctx().pixels_per_point();
    // One mesh per waveform. Align both axes to physical pixels at 1x as well as Retina.
    let mut mesh = epaint::Mesh::default();
    mesh.reserve_vertices(n * 4);
    mesh.reserve_triangles(n * 2);
    let w = (width * ppp).round().max(1.) / ppp;
    let head = r.left() + progress * r.width();
    let highlighted = c.accent.lerp_to_gamma(c.wave, 0.52);
    for (i, amp) in bars.iter().enumerate() {
        let center_x = r.left() + step * (i as f32 + 0.5);
        let h = ((r.height() - 2.) * amp).max(2.);
        let col = if center_x <= head {
            c.accent
        } else if hover.is_some_and(|v| center_x < v) {
            highlighted
        } else {
            c.wave
        };
        let x = ((center_x - width / 2.) * ppp).round() / ppp;
        let y = ((r.center().y - h / 2.) * ppp).round() / ppp;
        let bottom = ((r.center().y + h / 2.) * ppp).round() / ppp;
        mesh.add_colored_rect(rect(x, y, w, bottom - y), col);
    }
    p.add(mesh);
    if let Some(x) = hover {
        vline(p, x, r.top(), r.bottom(), c.accent);
    }
}
pub fn at_ratio(response: &Response) -> Option<f32> {
    response
        .interact_pointer_pos()
        .map(|p| ((p.x - response.rect.min.x) / response.rect.width().max(1.)).clamp(0., 1.))
}
pub fn primary(ui: &mut Ui, c: Palette, label: &str) -> Response {
    ui.add(
        Button::new(RichText::new(label).color(Color32::WHITE).font(medium(13.)))
            .fill(c.accent)
            .stroke(Stroke::NONE)
            .corner_radius(8)
            .min_size(vec2(78., 31.)),
    )
}
pub fn secondary(ui: &mut Ui, c: Palette, label: &str) -> Response {
    ui.add(
        Button::new(RichText::new(label).color(c.text).font(medium(12.5)))
            .fill(c.raised)
            .stroke(Stroke::new(0.8_f32, c.stroke))
            .corner_radius(7)
            .min_size(vec2(56., 29.)),
    )
}
pub fn muted(ui: &mut Ui, c: Palette, label: impl Into<String>) {
    ui.label(RichText::new(label).color(c.secondary).size(12.));
}
pub fn field(ui: &mut Ui, c: Palette, value: &mut String, hint: &str) -> Response {
    ui.add(
        TextEdit::singleline(value)
            .desired_width(f32::INFINITY)
            .hint_text(hint)
            .margin(Margin::symmetric(9, 7))
            .text_color(c.text),
    )
}
pub fn toggle(ui: &mut Ui, c: Palette, value: &mut bool, label: &str) -> Response {
    let (r, mut res) = ui.allocate_exact_size(vec2(ui.available_width(), 31.), Sense::click());
    if res.clicked() {
        *value = !*value;
        res.mark_changed();
    }
    let t = ui.ctx().animate_bool_with_time(res.id, *value, 0.12);
    let p = ui.painter();
    let b = rect(r.right() - 38., r.center().y - 11., 38., 22.);
    let bg = if c.dark { rgb(0x505056) } else { rgb(0xd5d5da) };
    p.rect_filled(b, 11, bg.lerp_to_gamma(c.accent, t));
    let ctr = pos2(b.left() + 11. + t * 16., r.center().y);
    shadow(p, centered(ctr, 18., 18.), 9, 28);
    p.circle_filled(ctr, 9., Color32::WHITE);
    fit(
        p,
        rect(r.left(), r.top(), r.width() - 48., r.height()),
        label,
        font(13.),
        c.text,
    );
    res.on_hover_cursor(CursorIcon::PointingHand)
}
pub fn section(ui: &mut Ui, s: Skin<'_>, name: &str, icon: &str) {
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 26.), Sense::hover());
    s.icon(
        ui.painter(),
        icon,
        r.left() + 8.,
        r.center().y,
        16.,
        s.c.accent,
    );
    txt(
        ui.painter(),
        pos2(r.left() + 23., r.center().y),
        Align2::LEFT_CENTER,
        name,
        strong(13.5),
        s.c.text,
    );
}
pub fn sep(ui: &mut Ui, c: Palette) {
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 12.), Sense::hover());
    hline(ui.painter(), r.left(), r.right(), r.center().y, c.stroke);
}
pub fn metric(p: &Painter, c: Palette, r: Rect, label: &str, value: &str) {
    frame(p, r, 10, c.surface, c.border);
    txt(
        p,
        pos2(r.center().x, r.center().y - 9.),
        Align2::CENTER_CENTER,
        value,
        strong(16.),
        c.text,
    );
    txt(
        p,
        pos2(r.center().x, r.center().y + 12.),
        Align2::CENTER_CENTER,
        label,
        font(11.5),
        c.secondary,
    );
}
pub fn chart(ui: &mut Ui, c: Palette, values: &[usize], labels: &[&str]) {
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 132.), Sense::hover());
    let p = ui.painter();
    let max = values.iter().max().copied().unwrap_or(1).max(1) as f32;
    let width = r.width() / values.len().max(1) as f32;
    for (i, (&val, &text)) in values.iter().zip(labels).enumerate() {
        let h = (r.height() - 42.) * val as f32 / max;
        let x = r.left() + width * (i as f32 + 0.5);
        let b = rect(
            x - width * 0.31,
            r.bottom() - 21. - h,
            width * 0.62,
            h.max(1.),
        );
        p.rect_filled(
            b,
            4,
            if val == 0 {
                c.stroke
            } else {
                tint(c.accent, (125. + 120. * val as f32 / max) as u8)
            },
        );
        txt(
            p,
            pos2(x, r.bottom() - 9.),
            Align2::CENTER_CENTER,
            text,
            font(11.),
            c.secondary,
        );
        if val > 0 {
            txt(
                p,
                pos2(x, b.top() - 10.),
                Align2::CENTER_CENTER,
                val.to_string(),
                medium(10.),
                c.text,
            );
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wave_cache_owns_contents_and_handles_updates() {
        let mut src = vec![0.25; 600];
        let old = cached_bars(&src, 125);
        assert!(Arc::ptr_eq(&old, &cached_bars(&src, 125)));
        src[0] = 0.9;
        assert_ne!(old, cached_bars(&src, 125));
        assert_eq!(cached_bars(&src, 125).as_ref(), peaks(&src, 125));
        assert_eq!(cached_bars(&src, 92).len(), 92);
    }
    #[test]
    #[ignore = "Run explicitly on an idle host in release mode"]
    fn benchmark_visible_waves() {
        let ctx = Context::default();
        let input = RawInput {
            screen_rect: Some(rect(0., 0., 1280., 800.)),
            ..Default::default()
        };
        let c = Palette::new(false, 0);
        let mut rng = samplerhub::fixture::Lcg(42);
        let samples: Vec<_> = (0..12).map(|_| rng.vector(600)).collect();
        let mut times = Vec::new();
        let mut triangles = 0usize;
        for n in 0..420 {
            let t = std::time::Instant::now();
            let out = ctx.run(input.clone(), |ctx| {
                let p = ctx.layer_painter(LayerId::background());
                for (i, data) in samples.iter().enumerate() {
                    let progress = if i == 0 { (n % 300) as f32 / 300. } else { 0. };
                    wave(
                        &p,
                        rect(140., 14. + 60. * i as f32, 654., 36.),
                        data,
                        progress,
                        None,
                        c,
                    );
                }
            });
            let prims = ctx.tessellate(out.shapes, out.pixels_per_point);
            if n >= 20 {
                times.push(t.elapsed().as_secs_f64() * 1e6);
            }
            triangles = std::hint::black_box(
                prims
                    .iter()
                    .map(|p| match &p.primitive {
                        epaint::Primitive::Mesh(m) => m.indices.len() / 3,
                        _ => 0,
                    })
                    .sum(),
            );
        }
        times.sort_by(f64::total_cmp);
        eprintln!(
            "12x654 waveforms p50 {:.2} us, p95 {:.2} us, {} triangles",
            times[199], times[379], triangles
        );
        assert!(triangles > 0);
    }
}
