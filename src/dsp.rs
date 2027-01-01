//! Reusable FFT plans for the three fixed analysis windows.
use std::sync::OnceLock;

struct Stage {
    real: Vec<f32>,
    imag: Vec<f32>,
}

pub struct Plan {
    window: Vec<f32>,
    reversed: Vec<usize>,
    stages: Vec<Stage>,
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

impl Plan {
    fn new(window_size: usize, size: usize) -> Self {
        assert!(window_size.is_power_of_two() && size.is_power_of_two() && size >= window_size);
        let window = (0..window_size)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / window_size as f32).cos())
            .collect();
        let reversed = (0..window_size)
            .map(|i| i.reverse_bits() >> (usize::BITS - window_size.ilog2()))
            .collect();
        let mut stages = Vec::new();
        let mut half = size / window_size;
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
        #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
        let avx2 = std::arch::is_x86_feature_detected!("avx2");
        #[cfg(not(any(target_arch = "x86", target_arch = "x86_64")))]
        let avx2 = false;
        Self {
            window,
            reversed,
            stages,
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

    pub fn magnitude(&self, frame: &[f32], re: &mut [f32], im: &mut [f32], mag: &mut [f32]) {
        self.transform(frame, re, im);
        for ((out, &r), &i) in mag.iter_mut().zip(re.iter()).zip(im.iter()) {
            *out = (r * r + i * i).sqrt();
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
