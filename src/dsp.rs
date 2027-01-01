//! Reusable FFT plans for the three fixed analysis windows.
use std::sync::OnceLock;

struct Stage {
    real: Vec<f32>,
    imag: Vec<f32>,
}

/// Real-input FFT: packs even/odd samples into one complex FFT of half the
/// size, then reconstructs the non-negative frequency bins. Mathematically
/// equal to the full complex transform on the zero-padded real window.
struct RealFft {
    half: usize,
    reversed: Vec<usize>,
    stages: Vec<Stage>,
    twiddles: Vec<[f32; 2]>,
}

fn build_stages(mut half: usize, size: usize) -> Vec<Stage> {
    let mut stages = Vec::new();
    while half < size {
        // Use the original f32 recurrence, including its rounding. Replacing
        // it with a direct sin/cos per bin changes downstream feature values.
        let angle = -2.0 * std::f32::consts::PI / (half * 2) as f32;
        let (step_re, step_im) = (angle.cos(), angle.sin());
        let (mut re, mut im) = (1.0, 0.0);
        let mut real = Vec::with_capacity(half);
        let mut imag = Vec::with_capacity(half);
        for _ in 0..half {
            real.push(re);
            imag.push(im);
            (re, im) = (re * step_re - im * step_im, re * step_im + im * step_re);
        }
        stages.push(Stage { real, imag });
        half *= 2;
    }
    stages
}

pub struct Plan {
    window: Vec<f32>,
    reversed: Vec<usize>,
    stages: Vec<Stage>,
    real: RealFft,
    size: usize,
    /// Runtime-detected AVX2 support; the plan is built once per process.
    avx2: bool,
}

macro_rules! transform_body {
    ($self:ident, $frame:ident, $re:ident, $im:ident) => {{
        assert_eq!($frame.len(), $self.window.len());
        assert_eq!($re.len(), $self.size);
        assert_eq!($im.len(), $self.size);
        $im.fill(0.0);
        let repeat = $self.size / $frame.len();
        if repeat == 1 {
            for (dst, &src) in $re.iter_mut().zip(&$self.reversed) {
                *dst = $frame[src] * $self.window[src];
            }
        } else {
            for (dst, &src) in $re.chunks_exact_mut(repeat).zip(&$self.reversed) {
                dst.fill($frame[src] * $self.window[src]);
            }
        }
        for stage in &$self.stages {
            let half = stage.real.len();
            let width = half * 2;
            for (real, imag) in $re.chunks_exact_mut(width).zip($im.chunks_exact_mut(width)) {
                let (lo_r, hi_r) = real.split_at_mut(half);
                let (lo_i, hi_i) = imag.split_at_mut(half);
                // Independent butterflies; iterator zips remove bounds checks so
                // the AVX2 build vectorises the same per-element arithmetic.
                for (((lr, hr), (li, hi)), (&wr, &wi)) in lo_r
                    .iter_mut()
                    .zip(hi_r.iter_mut())
                    .zip(lo_i.iter_mut().zip(hi_i.iter_mut()))
                    .zip(stage.real.iter().zip(stage.imag.iter()))
                {
                    let vr = *hr * wr - *hi * wi;
                    let vi = *hr * wi + *hi * wr;
                    *hr = *lr - vr;
                    *hi = *li - vi;
                    *lr += vr;
                    *li += vi;
                }
            }
        }
    }};
}

macro_rules! complex_body {
    ($rf:ident, $re:ident, $im:ident) => {{
        for stage in &$rf.stages {
            let half = stage.real.len();
            let width = half * 2;
            for (real, imag) in $re.chunks_exact_mut(width).zip($im.chunks_exact_mut(width)) {
                let (lo_r, hi_r) = real.split_at_mut(half);
                let (lo_i, hi_i) = imag.split_at_mut(half);
                for (((lr, hr), (li, hi)), (&wr, &wi)) in lo_r
                    .iter_mut()
                    .zip(hi_r.iter_mut())
                    .zip(lo_i.iter_mut().zip(hi_i.iter_mut()))
                    .zip(stage.real.iter().zip(stage.imag.iter()))
                {
                    let vr = *hr * wr - *hi * wi;
                    let vi = *hr * wi + *hi * wr;
                    *hr = *lr - vr;
                    *hi = *li - vi;
                    *lr += vr;
                    *li += vi;
                }
            }
        }
    }};
}

impl Plan {
    fn new(window_size: usize, size: usize) -> Self {
        assert!(window_size.is_power_of_two() && size.is_power_of_two() && size >= window_size);
        let window = (0..window_size)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / window_size as f32).cos())
            .collect();
        let reversed = (0..window_size)
            .map(|i| i.reverse_bits() >> (usize::BITS - window_size.ilog2()))
            .collect();
        let stages = build_stages(size / window_size, size);
        let half = size / 2;
        let r_reversed = (0..half)
            .map(|i| i.reverse_bits() >> (usize::BITS - half.ilog2()))
            .collect();
        let r_stages = build_stages(1, half);
        let twiddles = (0..half)
            .map(|k| {
                let angle = -2.0 * std::f32::consts::PI * k as f32 / size as f32;
                [angle.cos(), angle.sin()]
            })
            .collect();
        let real = RealFft {
            half,
            reversed: r_reversed,
            stages: r_stages,
            twiddles,
        };
        #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
        let avx2 = std::arch::is_x86_feature_detected!("avx2");
        #[cfg(not(any(target_arch = "x86", target_arch = "x86_64")))]
        let avx2 = false;
        Self {
            window,
            reversed,
            stages,
            real,
            size,
            avx2,
        }
    }

    /// Real input, with optional zero padding for pitch detection. After bit
    /// reversal a padded group starts as [x,0,0,0]; its first two stages yield
    /// [x,x,x,x]. Write that directly instead of padding, swapping and computing.
    pub fn transform(&self, frame: &[f32], re: &mut [f32], im: &mut [f32]) {
        #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
        if self.avx2 {
            // SAFETY: AVX2 availability was checked when the plan was built.
            unsafe { self.transform_avx2(frame, re, im) };
            return;
        }
        self.transform_scalar(frame, re, im);
    }

    fn transform_scalar(&self, frame: &[f32], re: &mut [f32], im: &mut [f32]) {
        transform_body!(self, frame, re, im);
    }

    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    #[target_feature(enable = "avx2")]
    unsafe fn transform_avx2(&self, frame: &[f32], re: &mut [f32], im: &mut [f32]) {
        transform_body!(self, frame, re, im);
    }

    fn real_pack(&self, frame: &[f32], re: &mut [f32], im: &mut [f32]) {
        let w = self.window.len();
        for (pair, &dst) in self.real.reversed.iter().enumerate() {
            let even = pair * 2;
            let odd = even + 1;
            re[dst] = if even < w {
                frame[even] * self.window[even]
            } else {
                0.0
            };
            im[dst] = if odd < w {
                frame[odd] * self.window[odd]
            } else {
                0.0
            };
        }
    }

    fn complex_fft_scalar(&self, re: &mut [f32], im: &mut [f32]) {
        let rf = &self.real;
        complex_body!(rf, re, im);
    }

    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    #[target_feature(enable = "avx2")]
    unsafe fn complex_fft_avx2(&self, re: &mut [f32], im: &mut [f32]) {
        let rf = &self.real;
        complex_body!(rf, re, im);
    }

    fn real_fft(&self, frame: &[f32], re: &mut [f32], im: &mut [f32]) {
        assert_eq!(frame.len(), self.window.len());
        let half = self.real.half;
        assert!(re.len() >= half && im.len() >= half);
        self.real_pack(frame, re, im);
        let (re, im) = (&mut re[..half], &mut im[..half]);
        #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
        if self.avx2 {
            // SAFETY: AVX2 availability was checked when the plan was built.
            unsafe { self.complex_fft_avx2(re, im) };
            return;
        }
        self.complex_fft_scalar(re, im);
    }

    #[inline(always)]
    fn bin(re: &[f32], im: &[f32], half: usize, k: usize, twiddles: &[[f32; 2]]) -> (f32, f32) {
        if k == 0 {
            return (re[0] + im[0], 0.0);
        }
        if k == half {
            return (re[0] - im[0], 0.0);
        }
        let j = half - k;
        let (ar, ai) = (re[k], im[k]);
        let (br, bi) = (re[j], -im[j]);
        let er = 0.5 * (ar + br);
        let ei = 0.5 * (ai + bi);
        let dr = 0.5 * (ar - br);
        let di = 0.5 * (ai - bi);
        let (or, oi) = (di, -dr);
        let [wr, wi] = twiddles[k];
        (er + or * wr - oi * wi, ei + or * wi + oi * wr)
    }

    pub fn magnitude(&self, frame: &[f32], re: &mut [f32], im: &mut [f32], mag: &mut [f32]) {
        self.real_fft(frame, re, im);
        let half = self.real.half;
        for (k, slot) in mag.iter_mut().take(half + 1).enumerate() {
            let (r, i) = Self::bin(re, im, half, k, &self.real.twiddles);
            *slot = (r * r + i * i).sqrt();
        }
    }

    /// Squared magnitude at selected FFT bins, accumulated into pitch classes.
    pub fn sparse_power(
        &self,
        frame: &[f32],
        re: &mut [f32],
        im: &mut [f32],
        bins: &[(u16, u8)],
        chroma: &mut [f32; 12],
    ) {
        self.real_fft(frame, re, im);
        let half = self.real.half;
        for &(k, pc) in bins {
            let (r, i) = Self::bin(re, im, half, k as usize, &self.real.twiddles);
            let p = r * r + i * i;
            if p > 0.0 {
                chroma[pc as usize] += p;
            }
        }
    }
}

// Only three plans, shared by all Rayon threads. No lock on the frame path.
pub fn tempo_plan() -> &'static Plan {
    static PLAN: OnceLock<Plan> = OnceLock::new();
    PLAN.get_or_init(|| Plan::new(1024, 1024))
}

pub fn feature_plan() -> &'static Plan {
    static PLAN: OnceLock<Plan> = OnceLock::new();
    PLAN.get_or_init(|| Plan::new(2048, 2048))
}

pub fn pitch_plan() -> &'static Plan {
    static PLAN: OnceLock<Plan> = OnceLock::new();
    PLAN.get_or_init(|| Plan::new(4096, 16384))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fft_magnitude_matches_full_transform() {
        for (window, size) in [(32usize, 32usize), (32, 128), (64, 256), (1024, 1024)] {
            let plan = Plan::new(window, size);
            let frame: Vec<f32> = (0..window)
                .map(|i| ((i * 13 + 7) % 37) as f32 / 37.0 - 0.5)
                .collect();
            let mut re = vec![0f32; size];
            let mut im = vec![0f32; size];
            let mut mag = vec![0f32; size / 2 + 1];
            plan.magnitude(&frame, &mut re, &mut im, &mut mag);
            let mut full_re = vec![0f32; size];
            let mut full_im = vec![0f32; size];
            plan.transform(&frame, &mut full_re, &mut full_im);
            for k in 0..=size / 2 {
                let expected = (full_re[k] * full_re[k] + full_im[k] * full_im[k]).sqrt();
                let tol = expected.abs().max(1.0) * 2e-4;
                assert!(
                    (mag[k] - expected).abs() <= tol,
                    "window={window} size={size} bin={k}: {} vs {expected}",
                    mag[k]
                );
            }
        }
    }

    #[test]
    fn real_and_padded_transforms_match_direct_dft() {
        for n in [32, 128] {
            let plan = Plan::new(32, n);
            let frame: Vec<f32> = (0..32)
                .map(|i| ((i * 11) % 31) as f32 / 31.0 - 0.5)
                .collect();
            let mut re = vec![f32::NAN; n];
            let mut im = re.clone();
            plan.transform(&frame, &mut re, &mut im);
            for k in 0..n {
                let (mut x, mut y) = (0.0, 0.0);
                for (j, &input) in frame.iter().enumerate() {
                    let phase = -std::f64::consts::TAU * (k * j) as f64 / n as f64;
                    let sample = f64::from(input * plan.window[j]);
                    x += sample * phase.cos();
                    y += sample * phase.sin();
                }
                assert!((x - f64::from(re[k])).abs() < 1e-5);
                assert!((y - f64::from(im[k])).abs() < 1e-5);
            }
            plan.transform(&[0.0; 32], &mut re, &mut im);
            assert!(re.iter().chain(&im).all(|x| *x == 0.0));
        }
    }
}
