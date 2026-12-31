//! Freeze and soften only our own library framebuffer while a modal blocks interaction.
use super::*;
pub(super) struct BackdropRequest;
#[derive(Default)]
pub(super) struct Backdrop {
    texture: Option<TextureHandle>,
    sent: Option<Instant>,
    area: Vec2,
}
impl Backdrop {
    pub fn draw(&mut self, ctx: &Context, dialog: Dialog, ready: bool) -> bool {
        if matches!(dialog, Dialog::None | Dialog::Layout) {
            self.sent = None;
            self.texture = None;
            return true;
        }
        let screen = ctx.content_rect();
        if screen.size() != self.area {
            self.area = screen.size();
            self.texture = None;
            self.sent = None;
        }
        if !ready && self.sent.is_none() {
            ctx.request_repaint_after(Duration::from_millis(20));
            return false;
        }
        if self.texture.is_none() {
            let image = ctx.input(|i| {
                i.events.iter().find_map(|e| match e {
                    Event::Screenshot {
                        image, user_data, ..
                    } if user_data
                        .data
                        .as_ref()
                        .is_some_and(|d| d.is::<BackdropRequest>()) =>
                    {
                        Some(image.clone())
                    }
                    _ => None,
                })
            });
            if let Some(img) = image {
                let stride = (ctx.pixels_per_point() * 2.8).ceil() as usize;
                let width = img.width() / stride;
                let height = img.height() / stride;
                if width > 1 && height > 1 {
                    let mut rgba = image::RgbaImage::new(width as u32, height as u32);
                    for (x, y, p) in rgba.enumerate_pixels_mut() {
                        let mut sum = [0u32; 3];
                        for dy in (0..stride).step_by(2) {
                            for dx in (0..stride).step_by(2) {
                                let v = img[(x as usize * stride + dx, y as usize * stride + dy)];
                                sum[0] += v.r() as u32;
                                sum[1] += v.g() as u32;
                                sum[2] += v.b() as u32;
                            }
                        }
                        let n = (stride.div_ceil(2) as u32).pow(2);
                        *p = image::Rgba([
                            (sum[0] / n) as u8,
                            (sum[1] / n) as u8,
                            (sum[2] / n) as u8,
                            255,
                        ]);
                    }
                    let soft = image::imageops::blur(&rgba, 1.55);
                    self.texture = Some(ctx.load_texture(
                        "dialog backdrop",
                        ColorImage::from_rgba_unmultiplied([width, height], soft.as_raw()),
                        TextureOptions::LINEAR,
                    ));
                }
            } else if self.sent.is_none() {
                self.sent = Some(Instant::now());
                ctx.send_viewport_cmd(ViewportCommand::Screenshot(UserData::new(BackdropRequest)));
                ctx.request_repaint();
                return false;
            } else if self
                .sent
                .is_some_and(|t| t.elapsed() < Duration::from_millis(75))
            {
                ctx.request_repaint();
                return false;
            }
        }
        if let Some(t) = &self.texture {
            ctx.layer_painter(LayerId::new(Order::Middle, Id::new("backdrop")))
                .image(
                    t.id(),
                    screen,
                    Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                    Color32::WHITE,
                );
        }
        true
    }
}
