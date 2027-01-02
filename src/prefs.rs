use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::OnceLock};

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum View {
    #[default]
    List,
    Grid,
    Wave,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Layout {
    pub sidebar: f32,
    pub detail: f32,
    pub row: f32,
    pub radius: u8,
    pub scale: f32,
    pub show_sidebar: bool,
    pub show_player: bool,
    pub player: f32,
}
impl Default for Layout {
    fn default() -> Self {
        Self {
            sidebar: 256.,
            detail: 320.,
            row: 50.,
            radius: 8,
            scale: 1.,
            show_sidebar: true,
            show_player: true,
            player: 72.,
        }
    }
}
/// Saved geometry for a floating tool window (pad or step sequencer).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct FloatPrefs {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub pinned: bool,
}
impl Default for FloatPrefs {
    fn default() -> Self {
        Self {
            x: 0.,
            y: 0.,
            w: 0.,
            h: 0.,
            pinned: false,
        }
    }
}
impl FloatPrefs {
    pub fn get(&self, fallback: [f32; 4]) -> [f32; 4] {
        if self.w <= 0. || self.h <= 0. || !self.x.is_finite() || !self.y.is_finite() {
            fallback
        } else {
            [self.x, self.y, self.w, self.h]
        }
    }
    pub fn set(&mut self, r: Rect4) {
        self.x = r.0;
        self.y = r.1;
        self.w = r.2;
        self.h = r.3;
    }
}
pub type Rect4 = (f32, f32, f32, f32);
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Preferences {
    pub lang: String,
    pub dark: bool,
    pub accent: u32,
    pub layout: Layout,
    pub pad_window: FloatPrefs,
    pub seq_window: FloatPrefs,
    pub view: View,
    pub volume: f32,
    pub looping: bool,
    pub auto_play: bool,
    pub auto_next: bool,
    pub watch: bool,
    pub show_online: bool,
    pub mode: u8,
    pub compact_numbers: bool,
    pub waveform: bool,
    pub themes: Vec<Theme>,
    pub modules: Vec<Module>,
    pub model_path: String,
    pub preview_speed: f32,
    pub preview_pitch: f32,
    pub history: Vec<String>,
    pub rules: Vec<crate::catalog::Rule>,
    pub asset_dir: String,
    pub download_dir: String,
    pub output_device: String,
    pub shortcuts: HashMap<String, String>,
    pub threads: usize,
    pub welcome_seen: bool,
    pub close_to_tray: bool,
    pub online_license: String,
    pub endpoint: String,
    pub model: String,
    pub template: String,
    pub backup_count: usize,
    pub automatic_backup: bool,
    /// Set when the user explicitly turns the Splice catalogue off, so the
    /// enable-by-default migration never re-enables it for them.
    pub splice_off: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            lang: "zh-CN".into(),
            dark: false,
            accent: 0,
            layout: Layout::default(),
            pad_window: FloatPrefs::default(),
            seq_window: FloatPrefs::default(),
            view: View::List,
            volume: 0.75,
            looping: false,
            auto_play: true,
            auto_next: false,
            watch: true,
            show_online: false,
            mode: 0,
            compact_numbers: true,
            waveform: true,
            themes: vec![],
            modules: vec![],
            model_path: String::new(),
            preview_speed: 1.,
            preview_pitch: 0.,
            history: vec![],
            rules: vec![],
            asset_dir: String::new(),
            download_dir: String::new(),
            output_device: String::new(),
            shortcuts: HashMap::new(),
            threads: 0,
            welcome_seen: false,
            close_to_tray: false,
            online_license: String::new(),
            endpoint: String::new(),
            model: String::new(),
            template: "{category}_{name}_{bpm}_{key}".into(),
            backup_count: 5,
            automatic_backup: false,
            splice_off: false,
        }
    }
}
impl Preferences {
    pub fn sanitize(&mut self) {
        self.layout.scale = self.layout.scale.clamp(0.8, 1.25);
        self.layout.row = self.layout.row.clamp(40., 80.);
        self.layout.sidebar = self.layout.sidebar.clamp(190., 360.);
        self.layout.detail = self.layout.detail.clamp(265., 480.);
        self.layout.player = self.layout.player.clamp(56., 110.);
        self.layout.radius = self.layout.radius.min(16);
        for w in [&mut self.pad_window, &mut self.seq_window] {
            if w.w > 0. && w.h > 0. {
                w.w = w.w.clamp(560., 1800.);
                w.h = w.h.clamp(430., 1200.);
            }
        }
        self.threads = self.threads.min(32);
        self.volume = self.volume.clamp(0., 1.);
        self.preview_speed = self.preview_speed.clamp(0.25, 4.);
        self.preview_pitch = self.preview_pitch.clamp(-24., 24.);
        self.history.truncate(20);
        // Enable-by-default: profiles saved before the catalogue existed carry
        // an empty license, which used to mean "never asked". Only an explicit
        // opt-out (`splice_off`) keeps the catalogue disabled.
        if self.online_license.is_empty() && !self.splice_off {
            self.online_license = crate::online::CONSENT.to_string();
        }
    }
    pub fn remember(&mut self, term: &str) {
        let s = term.trim();
        if s.is_empty() {
            return;
        }
        self.history.retain(|v| v != s);
        self.history.insert(0, s.to_owned());
        self.history.truncate(20);
    }
}
pub const LANGS: [(&str, &str); 11] = [
    ("zh-CN", "简体中文"),
    ("en", "English"),
    ("de", "Deutsch"),
    ("es", "Español"),
    ("fr", "Français"),
    ("it", "Italiano"),
    ("ja", "日本語"),
    ("ko", "한국어"),
    ("pt-BR", "Português"),
    ("ru", "Русский"),
    ("ug", "ئۇيغۇرچە"),
];
macro_rules! dict {
    ($id:literal) => {
        include_str!(concat!("../assets/locales/", $id, ".json"))
    };
}
fn translations(lang: &str) -> HashMap<String, String> {
    let json = match lang {
        "en" => dict!("en"),
        "de" => dict!("de"),
        "es" => dict!("es"),
        "fr" => dict!("fr"),
        "it" => dict!("it"),
        "ja" => dict!("ja"),
        "ko" => dict!("ko"),
        "pt-BR" => dict!("pt-BR"),
        "ru" => dict!("ru"),
        "ug" => dict!("ug"),
        _ => dict!("zh-CN"),
    };
    fn flatten(map: &mut HashMap<String, String>, prefix: &str, v: serde_json::Value) {
        match v {
            serde_json::Value::Object(obj) => {
                for (k, child) in obj {
                    flatten(
                        map,
                        &if prefix.is_empty() {
                            k
                        } else {
                            format!("{prefix}.{k}")
                        },
                        child,
                    );
                }
            }
            serde_json::Value::String(s) => {
                map.insert(prefix.to_string(), s);
            }
            _ => {}
        }
    }
    let mut out = HashMap::new();
    flatten(
        &mut out,
        "",
        serde_json::from_str(json).expect("locale data"),
    );
    out
}
#[derive(Clone)]
pub struct Language {
    pub id: String,
    data: HashMap<String, String>,
}
impl Language {
    /// A language is parsed only on first use, and rows need no cloned maps or names.
    pub fn shared(id: &str) -> &'static Self {
        static DICTS: [OnceLock<Language>; LANGS.len()] = [const { OnceLock::new() }; LANGS.len()];
        let i = LANGS.iter().position(|(lang, _)| *lang == id).unwrap_or(0);
        DICTS[i].get_or_init(|| Self::new(LANGS[i].0))
    }
    fn new(lang: &str) -> Self {
        let mut data = translations(lang);
        if lang != "zh-CN" {
            let which = LANGS.iter().position(|p| p.0 == lang).unwrap_or(1);
            for labels in [
                [
                    "展开全部",
                    "Expand all",
                    "Aufklappen",
                    "Expandir",
                    "Développer",
                    "Espandi",
                    "すべて展開",
                    "모두 펼치기",
                    "Expandir",
                    "Раскрыть",
                    "كېڭەيتىش",
                ],
                [
                    "收起全部",
                    "Collapse all",
                    "Zuklappen",
                    "Contraer",
                    "Réduire",
                    "Comprimi",
                    "すべて閉じる",
                    "모두 접기",
                    "Recolher",
                    "Свернуть",
                    "يىغىش",
                ],
                [
                    "刷新",
                    "Refresh",
                    "Aktualisieren",
                    "Actualizar",
                    "Actualiser",
                    "Aggiorna",
                    "更新",
                    "새로고침",
                    "Atualizar",
                    "Обновить",
                    "يېڭىلاش",
                ],
            ] {
                data.insert(labels[0].into(), labels[which].into());
            }
            let mut zh = translations("zh-CN").into_iter().collect::<Vec<_>>();
            zh.sort_unstable();
            for (k, v) in zh {
                if let Some(t) = data.get(&k).cloned() {
                    data.entry(v).or_insert(t);
                }
            }
            // New desktop controls use the selected locale if available, with
            // an English fallback. Never translate file names or user entries.
            let native: HashMap<String, String> =
                serde_json::from_str(include_str!("../assets/native.en.json"))
                    .expect("native labels");
            for (key, value) in native {
                if lang == "en" {
                    data.insert(key, value);
                } else {
                    data.entry(key).or_insert(value);
                }
            }
        }
        Self {
            id: lang.to_owned(),
            data,
        }
    }
    pub fn t<'a>(&'a self, key: &'a str) -> &'a str {
        self.data.get(key).map(String::as_str).unwrap_or(key)
    }
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Theme {
    pub name: String,
    pub dark: bool,
    pub accent: u32,
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Module {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub filter: crate::library::Filter,
    #[serde(default)]
    pub layout: Option<Layout>,
    #[serde(default)]
    pub rules: Vec<crate::catalog::Rule>,
}
impl Module {
    pub fn read(path: &std::path::Path) -> anyhow::Result<Self> {
        anyhow::ensure!(path.metadata()?.len() <= 1024 * 1024, "扩展文件过大");
        let value: Self = serde_json::from_slice(&std::fs::read(path)?)?;
        anyhow::ensure!(
            !value.name.is_empty() && value.name.len() < 200 && value.rules.len() <= 512,
            "扩展信息无效"
        );
        crate::catalog::Classifier::compile(&value.rules)?;
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_labels_are_stable_and_language_specific() {
        let zh = Language::shared("zh-CN");
        let en = Language::shared("en");
        assert!(std::ptr::eq(en, Language::shared("en")));
        assert_eq!(en.t("工作模式"), "Workspace");
        assert_eq!(zh.t("工作模式"), "工作模式");
        assert_eq!(en.t("sidebar.library"), "Library");
        assert_eq!(
            Language::shared("ja").t("曲库与备份"),
            "Library and backups"
        );
        assert_eq!(Language::shared("unknown").id, "zh-CN");
    }
    #[test]
    fn bundled_locales() {
        let keys = translations("zh-CN");
        for (id, _) in LANGS {
            let t = translations(id);
            for k in keys.keys() {
                assert!(t.contains_key(k), "{id} missing {k}");
            }
        }
    }
}
