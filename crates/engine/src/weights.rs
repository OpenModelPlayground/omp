//! Safetensors reader that decodes every tensor to `f32`, including Inkling's packed expert formats.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use candle_core::{Device, Tensor};
use serde::Deserialize;

#[derive(Debug, thiserror::Error)]
pub enum WeightsError {
    #[error("tensor `{0}` not found")]
    Missing(String),
    #[error("tensor `{name}` has unsupported dtype {dtype}")]
    Dtype { name: String, dtype: String },
    #[error("tensor `{0}` has an inconsistent shape or length")]
    Shape(String),
    #[error("invalid safetensors header")]
    Header(#[from] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Tensor(#[from] candle_core::Error),
}

type Result<T> = std::result::Result<T, WeightsError>;

#[derive(Debug, Deserialize)]
struct Entry {
    dtype: String,
    shape: Vec<usize>,
    data_offsets: (u64, u64),
}

/// An open safetensors file. Tensors are read from disk one at a time, on request.
#[derive(Debug)]
pub struct Checkpoint {
    file: File,
    data_start: u64,
    entries: HashMap<String, Entry>,
}

impl Checkpoint {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let mut file = File::open(path)?;
        let mut len = [0u8; 8];
        file.read_exact(&mut len)?;
        let header_len = u64::from_le_bytes(len);
        let mut header = vec![0u8; header_len as usize];
        file.read_exact(&mut header)?;
        let mut raw: HashMap<String, serde_json::Value> = serde_json::from_slice(&header)?;
        raw.remove("__metadata__");
        let entries = raw
            .into_iter()
            .map(|(name, value)| Ok((name, serde_json::from_value(value)?)))
            .collect::<Result<_>>()?;
        Ok(Self {
            file,
            data_start: 8 + header_len,
            entries,
        })
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.entries.keys().map(String::as_str)
    }

    #[must_use]
    pub fn contains(&self, name: &str) -> bool {
        self.entries.contains_key(name)
    }

    pub fn shape(&self, name: &str) -> Result<&[usize]> {
        Ok(&self.entry(name)?.shape)
    }

    fn entry(&self, name: &str) -> Result<&Entry> {
        self.entries
            .get(name)
            .ok_or_else(|| WeightsError::Missing(name.to_owned()))
    }

    fn bytes(&self, name: &str) -> Result<Vec<u8>> {
        let (start, end) = self.entry(name)?.data_offsets;
        let mut buf = vec![0u8; (end - start) as usize];
        let mut file = &self.file;
        file.seek(SeekFrom::Start(self.data_start + start))?;
        file.read_exact(&mut buf)?;
        Ok(buf)
    }

    /// Decodes a tensor's values to `f32`. `U8` is returned as its integer values.
    pub fn values(&self, name: &str) -> Result<Vec<f32>> {
        let bytes = self.bytes(name)?;
        let pairs = || bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]]));
        Ok(match self.entry(name)?.dtype.as_str() {
            "F32" => bytes
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .collect(),
            "BF16" => pairs().map(|h| f32::from_bits(u32::from(h) << 16)).collect(),
            "F16" => pairs().map(f16_to_f32).collect(),
            "F8_E4M3" => bytes.iter().map(|&b| E4M3[usize::from(b)]).collect(),
            "U8" => bytes.iter().map(|&b| f32::from(b)).collect(),
            other => {
                return Err(WeightsError::Dtype {
                    name: name.to_owned(),
                    dtype: other.to_owned(),
                });
            }
        })
    }

    pub fn tensor(&self, name: &str, device: &Device) -> Result<Tensor> {
        Ok(Tensor::from_vec(self.values(name)?, self.shape(name)?, device)?)
    }

    /// Loads a packed expert weight `[experts, rows, columns]`, dequantising NVFP4 or MXFP8 storage.
    pub fn expert_tensor(&self, name: &str, device: &Device) -> Result<Tensor> {
        let scale_name = format!("{name}_scale");
        if !self.contains(&scale_name) {
            return self.tensor(name, device);
        }
        let amax_name = format!("{name}_amax");
        let stored = self.shape(name)?;
        let [experts, rows, stored_columns] = stored[..] else {
            return Err(WeightsError::Shape(name.to_owned()));
        };
        let scale = self.values(&scale_name)?;
        let (values, columns) = if self.contains(&amax_name) {
            let amax = self.values(&amax_name)?;
            let denominator = self.values(&format!("{name}_outer_scale_denominator"))?;
            let factors: Vec<f32> = amax.iter().map(|a| a / denominator[0]).collect();
            (
                decode_nvfp4(&self.bytes(name)?, &scale, &factors, experts),
                stored_columns * 2,
            )
        } else {
            (decode_mxfp8(self.values(name)?, &scale), stored_columns)
        };
        if values.len() != experts * rows * columns {
            return Err(WeightsError::Shape(name.to_owned()));
        }
        Ok(Tensor::from_vec(values, (experts, rows, columns), device)?)
    }
}

const E2M1: [f32; 16] = [
    0.0, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0, -0.0, -0.5, -1.0, -1.5, -2.0, -3.0, -4.0, -6.0,
];

/// NVFP4: two 4-bit codes per byte (low nibble first), one scale per 16 values, one factor per expert.
fn decode_nvfp4(codes: &[u8], scale: &[f32], factors: &[f32], experts: usize) -> Vec<f32> {
    let per_expert = codes.len() / experts;
    let mut out = Vec::with_capacity(codes.len() * 2);
    for (index, &byte) in codes.iter().enumerate() {
        let s = scale[index / 8] * factors[index / per_expert];
        out.push(E2M1[usize::from(byte & 0xF)] * s);
        out.push(E2M1[usize::from(byte >> 4)] * s);
    }
    out
}

/// MXFP8: FP8 values with one power-of-two scale `2^(s - 127)` per 32 values.
fn decode_mxfp8(mut values: Vec<f32>, scale: &[f32]) -> Vec<f32> {
    for (block, &s) in values.chunks_mut(32).zip(scale) {
        let factor = (s - 127.0).exp2();
        for value in block {
            *value *= factor;
        }
    }
    values
}

const E4M3: [f32; 256] = {
    let mut table = [0.0; 256];
    let mut code = 0;
    while code < 256 {
        table[code] = e4m3(code as u8);
        code += 1;
    }
    table
};

const fn e4m3(code: u8) -> f32 {
    let exponent = ((code >> 3) & 0xF) as i32;
    let mantissa = (code & 0x7) as f32 / 8.0;
    let magnitude = if exponent == 15 && code & 0x7 == 7 {
        f32::NAN
    } else if exponent == 0 {
        mantissa * pow2(-6)
    } else {
        (1.0 + mantissa) * pow2(exponent - 7)
    };
    if code & 0x80 == 0 { magnitude } else { -magnitude }
}

const fn pow2(exponent: i32) -> f32 {
    f32::from_bits(((exponent + 127) as u32) << 23)
}

fn f16_to_f32(half: u16) -> f32 {
    let sign = u32::from(half >> 15) << 31;
    let exponent = u32::from(half >> 10) & 0x1F;
    let mantissa = u32::from(half) & 0x3FF;
    let bits = match (exponent, mantissa) {
        (0, 0) => 0,
        (0, m) => {
            let shift = m.leading_zeros() - 21;
            ((113 - shift) << 23) | ((m << shift) & 0x3FF) << 13
        }
        (31, m) => 0x7F80_0000 | (m << 13),
        (e, m) => ((e + 112) << 23) | (m << 13),
    };
    f32::from_bits(sign | bits)
}

#[cfg(test)]
#[expect(clippy::float_cmp, reason = "decoded values are exact")]
mod tests {
    use super::*;

    #[test]
    fn e4m3_decodes_known_codes() {
        assert_eq!(E4M3[0x00], 0.0);
        assert_eq!(E4M3[0x38], 1.0);
        assert_eq!(E4M3[0x01], 2f32.powi(-9));
        assert_eq!(E4M3[0x7E], 448.0);
        assert_eq!(E4M3[0xB8], -1.0);
        assert!(E4M3[0x7F].is_nan());
    }

    #[test]
    fn f16_decodes_normal_subnormal_and_special_values() {
        assert_eq!(f16_to_f32(0x3C00), 1.0);
        assert_eq!(f16_to_f32(0xC000), -2.0);
        assert_eq!(f16_to_f32(0x0001), 2f32.powi(-24));
        assert_eq!(f16_to_f32(0x7C00), f32::INFINITY);
    }

    #[test]
    fn nvfp4_reads_low_nibble_first_and_applies_both_scales() {
        let codes = [0x21u8; 16];
        let out = decode_nvfp4(&codes, &[2.0, 4.0], &[0.5, 3.0], 2);
        assert_eq!(&out[..2], &[0.5 * 2.0 * 0.5, 1.0 * 2.0 * 0.5]);
        assert_eq!(&out[16..18], &[0.5 * 4.0 * 3.0, 1.0 * 4.0 * 3.0]);
    }

    #[test]
    fn mxfp8_scales_each_block_of_32_by_a_power_of_two() {
        let out = decode_mxfp8(vec![1.0; 64], &[127.0, 129.0]);
        assert_eq!((out[0], out[31], out[32]), (1.0, 1.0, 4.0));
    }
}
