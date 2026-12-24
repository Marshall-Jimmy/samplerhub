// Small, dependency-free DSP helpers for the native analyser.

/// In-place iterative radix-2 complex FFT. `re`/`im` length must be a power of two.
pub fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    debug_assert!(n.is_power_of_two() && im.len() == n);
    // Bit-reversal permutation.
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2usize;
    while len <= n {
        let ang = -2.0 * std::f32::consts::PI / len as f32;
        let wlen_re = ang.cos();
        let wlen_im = ang.sin();
        let half = len >> 1;
        let mut i = 0;
        while i < n {
            let mut w_re = 1.0f32;
            let mut w_im = 0.0f32;
            for k in 0..half {
                let u_re = re[i + k];
                let u_im = im[i + k];
                let v_re = re[i + k + half] * w_re - im[i + k + half] * w_im;
                let v_im = re[i + k + half] * w_im + im[i + k + half] * w_re;
                re[i + k] = u_re + v_re;
                im[i + k] = u_im + v_im;
                re[i + k + half] = u_re - v_re;
                im[i + k + half] = u_im - v_im;
                let next_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_re;
            }
            i += len;
        }
        len <<= 1;
    }
}

pub fn hann(n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / n as f32).cos())
        .collect()
}

/// Allocation-free magnitude spectrum: reuses `mag` across frames so callers
/// processing thousands of frames per file do not heap-allocate per frame.
pub fn magnitude_spectrum_into(
    frame: &[f32],
    window: &[f32],
    re: &mut Vec<f32>,
    im: &mut Vec<f32>,
    mag: &mut Vec<f32>,
) {
    let n = frame.len();
    re.resize(n, 0.0);
    im.resize(n, 0.0);
    for i in 0..n {
        re[i] = frame[i] * window[i];
        im[i] = 0.0;
    }
    fft(re, im);
    let half = n / 2 + 1;
    mag.clear();
    mag.reserve(half);
    for i in 0..half {
        mag.push((re[i] * re[i] + im[i] * im[i]).sqrt());
    }
}
