//! Tensor helpers shared by the model implementations. Sequences are unbatched: `[tokens, width]`.

use candle_core::shape::Dim;
use candle_core::{D, Result, Tensor};

pub fn linear(x: &Tensor, weight: &Tensor) -> Result<Tensor> {
    x.matmul(&weight.t()?)
}

pub fn rms(x: &Tensor, eps: f64) -> Result<Tensor> {
    let scale = (x.sqr()?.mean_keepdim(D::Minus1)? + eps)?.sqrt()?.recip()?;
    x.broadcast_mul(&scale)
}

pub fn sigmoid(x: &Tensor) -> Result<Tensor> {
    (x.neg()?.exp()? + 1.0)?.recip()
}

pub fn softmax(x: &Tensor, dim: impl Dim + Copy) -> Result<Tensor> {
    let exp = x.broadcast_sub(&x.max_keepdim(dim)?)?.exp()?;
    exp.broadcast_div(&exp.sum_keepdim(dim)?)
}

pub fn softcap(x: &Tensor, cap: f64) -> Result<Tensor> {
    (x / cap)?.tanh()? * cap
}

/// Scales each vector along the last dimension down to `threshold` when its norm is larger.
pub fn l2_clip(x: &Tensor, threshold: f64) -> Result<Tensor> {
    let norm = x.sqr()?.sum_keepdim(D::Minus1)?.sqrt()?;
    let factor = ((norm + 1e-6)?.recip()? * threshold)?.minimum(1.0)?;
    x.broadcast_mul(&factor)
}

/// Causal depthwise convolution with a residual: `weight` is `[channels, 1, kernel]`.
pub fn short_conv(x: &Tensor, weight: &Tensor) -> Result<Tensor> {
    let (tokens, channels) = x.dims2()?;
    let kernel = weight.dim(2)?;
    let conv = x
        .t()?
        .unsqueeze(0)?
        .conv1d(weight, kernel - 1, 1, 1, channels)?
        .narrow(2, 0, tokens)?
        .squeeze(0)?
        .t()?;
    (conv + x)? / ((kernel + 1) as f64).sqrt()
}

/// Causal convolution whose taps are static per-channel weights plus per-token weights shared within a head.
/// `static_weight` is `[kernel, channels]`; tap `lag` weights the token `lag` steps back.
pub fn dynamic_conv(x: &Tensor, dynamic: &Tensor, static_weight: &Tensor, heads: usize) -> Result<Tensor> {
    let (tokens, channels) = x.dims2()?;
    let kernel = static_weight.dim(0)?;
    let shape = (tokens, heads, channels / heads, kernel);
    let taps = dynamic
        .reshape((tokens, heads, 1, kernel))?
        .broadcast_add(&static_weight.t()?.reshape((heads, channels / heads, kernel))?)?;
    let lagged = (0..kernel)
        .map(|lag| x.pad_with_zeros(0, lag, 0)?.narrow(0, 0, tokens))
        .collect::<Result<Vec<_>>>()?;
    let windows = Tensor::stack(&lagged, 2)?.reshape(shape)?;
    let conv = (windows * taps)?.sum(3)?.reshape((tokens, channels))?;
    (conv + x)? / ((2 * kernel + 1) as f64).sqrt()
}
