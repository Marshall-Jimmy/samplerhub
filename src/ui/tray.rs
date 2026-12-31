//! Optional system menu. The normal app has no background presence by default.
use super::*;
use std::sync::atomic::AtomicBool;
use tray_icon::{
    Icon, TrayIcon, TrayIconBuilder,
    menu::{Menu, MenuEvent, MenuItem},
};

pub(super) struct Tray {
    _icon: TrayIcon,
    quit: Arc<AtomicBool>,
}
impl Tray {
    fn new(ctx: &Context, lang: &Language) -> anyhow::Result<Self> {
        let pixels =
            image::load_from_memory(include_bytes!("../../assets/tray-32.png"))?.to_rgba8();
        let (w, h) = pixels.dimensions();
        let icon = Icon::from_rgba(pixels.into_raw(), w, h)?;
        let zh = lang.id == "zh-CN";
        let show = MenuItem::with_id(
            "hub.restore",
            if zh {
                "显示主窗口"
            } else {
                "Show SamplerHub"
            },
            true,
            None,
        );
        let hide = MenuItem::with_id(
            "hub.minimize",
            if zh { "最小化" } else { "Minimize" },
            true,
            None,
        );
        let exit = MenuItem::with_id(
            "hub.quit",
            if zh {
                "退出 SamplerHub"
            } else {
                "Quit SamplerHub"
            },
            true,
            None,
        );
        let menu = Menu::with_items(&[&show, &hide, &exit])?;
        let icon = TrayIconBuilder::new()
            .with_tooltip("Jima's SamplerHub")
            .with_icon(icon)
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(true)
            .build()?;
        let quit = Arc::new(AtomicBool::new(false));
        let closing = quit.clone();
        let ctx = ctx.clone();
        MenuEvent::set_event_handler(Some(Arc::new(move |e| match e.id.0.as_str() {
            "hub.restore" => {
                ctx.send_viewport_cmd(ViewportCommand::Minimized(false));
                ctx.send_viewport_cmd(ViewportCommand::Focus);
            }
            "hub.minimize" => ctx.send_viewport_cmd(ViewportCommand::Minimized(true)),
            "hub.quit" => {
                closing.store(true, Ordering::Release);
                ctx.send_viewport_cmd(ViewportCommand::Close);
            }
            _ => {}
        })));
        Ok(Self { _icon: icon, quit })
    }
}
impl Drop for Tray {
    fn drop(&mut self) {
        MenuEvent::set_event_handler(None);
    }
}
impl Hub {
    pub(super) fn tray_tick(&mut self, ctx: &Context) {
        if !self.prefs.close_to_tray
            || offscreen::active()
            || self.launch.demo
            || self.launch.capture.is_some()
            || self.launch.measure.is_some()
        {
            self.tray = None;
            return;
        }
        if self.tray.is_some() && self.lang.id != self.prefs.lang {
            self.tray = None;
        }
        if self.tray.is_none() {
            match Tray::new(ctx, self.lang) {
                Ok(tray) => self.tray = Some(tray),
                Err(e) => {
                    self.prefs.close_to_tray = false;
                    self.notice(format!("系统托盘无法启动 · {e}"));
                }
            }
        }
        if ctx.input(|i| i.viewport().close_requested())
            && self
                .tray
                .as_ref()
                .is_some_and(|t| !t.quit.load(Ordering::Acquire))
        {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            ctx.send_viewport_cmd(ViewportCommand::Minimized(true));
        }
    }
}
