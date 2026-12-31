//! The official sample page is a guest view. It has no application IPC bridge,
//! injected code, media extraction or access to SamplerHub's native commands.
use super::*;
use samplerhub::online::{CONSENT, Item, splice::official_page};

pub(super) struct Visitor {
    url: String,
    name: String,
    bounds: [i32; 4],
    view: Option<wry::WebView>,
    error: bool,
}
impl Visitor {
    fn attach(
        &mut self,
        frame: &eframe::Frame,
        ctx: &Context,
        root: PathBuf,
    ) -> anyhow::Result<()> {
        if self.error || offscreen::active() {
            return Ok(());
        }
        let window = ctx.content_rect();
        let p = ctx.pixels_per_point();
        let [x, y, w, h] = [
            0,
            (100. * p).round() as i32,
            (window.width() * p).round() as i32,
            ((window.height() - 100.) * p).round() as i32,
        ];
        if self.bounds == [x, y, w, h] || w <= 0 || h <= 0 {
            return Ok(());
        }
        let rect = wry::Rect {
            position: wry::dpi::PhysicalPosition::new(x, y).into(),
            size: wry::dpi::PhysicalSize::new(w as u32, h as u32).into(),
        };
        if let Some(v) = &self.view {
            v.set_bounds(rect)?;
        } else {
            let mut web = wry::WebContext::new(Some(root.join("Official Preview")));
            let view = wry::WebViewBuilder::new_with_web_context(&mut web)
                .with_bounds(rect)
                .with_url(&self.url)
                .with_incognito(true)
                .with_focused(false)
                .with_autoplay(false)
                .with_clipboard(false)
                .with_devtools(false)
                .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
                .with_navigation_handler(|s| official_page(&s))
                .with_download_started_handler(|_, _| false)
                .with_permission_handler(|_| wry::PermissionResponse::Deny)
                .build_as_child(frame)?;
            self.view = Some(view);
        }
        self.bounds = [x, y, w, h];
        Ok(())
    }
}
impl Hub {
    pub(super) fn visit_splice(&mut self, item: &Item) {
        if offscreen::active() || self.prefs.online_license != CONSENT {
            return;
        }
        let Ok(page) = item.page() else {
            self.notice(tr("找不到来源页面"));
            return;
        };
        if !official_page(page.as_str()) {
            return;
        }
        self.stop_preview();
        self.stop_sync();
        self.discover.cancel_play();
        self.visitor = Some(Visitor {
            url: page.to_string(),
            name: item.name.clone(),
            bounds: [0; 4],
            view: None,
            error: false,
        });
    }
    pub(super) fn attach_visitor(&mut self, frame: &eframe::Frame, ctx: &Context) {
        if self.dialog != Dialog::None || self.prefs.online_license != CONSENT {
            self.visitor = None;
        }
        if let Some(guest) = &mut self.visitor
            && guest
                .attach(frame, ctx, self.launch.profile.clone())
                .is_err()
        {
            guest.view = None;
            guest.error = true;
            ctx.request_repaint();
        }
    }
    pub(super) fn visitor_bar(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let Some(site) = &self.visitor else {
            return;
        };
        let c = s.c;
        let p = ui.painter().clone();
        let y = 76.;
        p.rect_filled(rect(0., 52., r.width(), 48.), 0, c.surface);
        let back = s
            .button(
                ui,
                "back_splice",
                rect(15., y - 15., 96., 30.),
                "chevronLeft",
                tr("返回"),
                false,
            )
            .clicked();
        left(&p, 127., y, "Splice", 14., c.text);
        fit(
            &p,
            rect(189., y - 14., (r.width() - 580.).max(70.), 28.),
            &site.name,
            medium(12.5),
            c.secondary,
        );
        let external = s
            .button(
                ui,
                "open_splice_browser",
                rect(r.right() - 188., y - 15., 170., 30.),
                "cloud",
                tr("在官网获取 / 登录"),
                true,
            )
            .clicked();
        if let Some(view) = &site.view
            && s.tool(
                ui,
                "reload_splice",
                rect(r.right() - 225., y - 14., 28., 28.),
                "refresh",
                false,
                tr("刷新"),
            )
            .clicked()
        {
            let _ = view.reload();
        }
        right(
            &p,
            r.right() - 234.,
            y,
            tr("在下方官网内试听"),
            12.,
            c.secondary,
        );
        if site.error {
            center(
                &p,
                r,
                tr("系统网页组件不可用，请点击右上角打开官网"),
                14.,
                c.secondary,
            );
        } else if site.view.is_none() {
            center(&p, r, tr("正在加载 Splice 官方播放器…"), 14., c.secondary);
        }
        if external {
            let url = site.url.clone();
            self.visitor = None;
            if let Err(e) = offscreen::open_url(&url) {
                self.notice(e.to_string());
            }
        } else if back || ui.input(|i| i.key_pressed(Key::Escape)) {
            self.visitor = None;
            ui.ctx().request_repaint();
        }
    }
}
