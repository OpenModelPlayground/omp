//! Inkling 2: a looped mixture-of-experts decoder. Prompt-only forward pass with activation capture.
//!
//! Ported from the reference implementation in `transformers` (`modeling_inkling2_loop.py`, Apache-2.0).
//! Tensor names are the checkpoint's own, without the `model.llm.` prefix.

use std::collections::HashMap;
use std::path::Path;

use candle_core::{Device, IndexOp, Tensor};
use serde::Deserialize;

use crate::ops::{dynamic_conv, l2_clip, linear, rms, short_conv, sigmoid, softcap, softmax};
use crate::weights::{Checkpoint, WeightsError};
use crate::{Error, Result};

const PREFIX: &str = "model.llm.";
const MIX_EPS: f64 = 1e-6;

#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    pub hidden_size: usize,
    pub num_hidden_layers: usize,
    pub num_attention_heads: usize,
    pub num_key_value_heads: usize,
    pub head_dim: usize,
    pub swa_num_attention_heads: usize,
    pub swa_num_key_value_heads: usize,
    pub swa_head_dim: usize,
    pub sliding_window_size: usize,
    pub d_rel: usize,
    pub rel_extent: usize,
    pub log_scaling_n_floor: f64,
    pub log_scaling_alpha: f64,
    pub rms_norm_eps: f64,
    pub qk_l2_clip_threshold: f64,
    pub rel_l2_clip_threshold: f64,
    pub local_layer_ids: Vec<usize>,
    pub unpadded_vocab_size: usize,
    pub final_logit_softcapping: f64,
    pub n_layers_per_attn_res_block: usize,
    pub n_routed_experts: usize,
    pub num_experts_per_tok: usize,
    pub mlp_gate_softcap: f64,
    pub mlp_up_softcap: f64,
    pub route_scale: f32,
    pub loop_config: LoopConfig,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoopConfig {
    pub core_start: usize,
    pub core_end: usize,
    pub num_passes: usize,
}

impl Config {
    fn is_sliding(&self, layer: usize) -> bool {
        self.local_layer_ids.contains(&layer)
    }

    /// Layer visits per token: looped layers count once per pass.
    #[must_use]
    pub fn visits(&self) -> usize {
        let LoopConfig {
            core_start,
            core_end,
            num_passes,
        } = self.loop_config;
        self.num_hidden_layers + (core_end - core_start) * (num_passes - 1)
    }
}

/// Activations recorded during one forward pass.
#[derive(Debug, Default)]
pub struct Trace {
    /// Residual state `[tokens, hidden]`: the embedding output, then one entry per layer visit.
    pub hidden: Vec<Tensor>,
    /// Router logits `[tokens, experts]`, one entry per layer visit.
    pub router: Vec<Tensor>,
}

#[derive(Debug)]
pub struct Output {
    /// Next-token logits for the last position, `[vocab]`.
    pub logits: Tensor,
    pub trace: Trace,
}

#[derive(Debug)]
pub struct Inkling {
    pub config: Config,
    pub weights: HashMap<String, Tensor>,
    device: Device,
}

struct Masks {
    distance: Tensor,
    in_extent: Tensor,
    visible: Tensor,
}

impl Inkling {
    pub fn load(dir: impl AsRef<Path>, device: &Device) -> Result<Self> {
        #[derive(Deserialize)]
        struct File {
            text_config: Config,
        }
        let dir = dir.as_ref();
        let config: Config = serde_json::from_slice::<File>(&std::fs::read(dir.join("config.json"))?)?.text_config;
        let checkpoint = Checkpoint::open(dir.join("model.safetensors"))?;
        let mut weights = HashMap::new();
        for name in checkpoint.names() {
            let Some(short) = name.strip_prefix(PREFIX) else {
                continue;
            };
            if ["_scale", "_amax", "_outer_scale_denominator"]
                .iter()
                .any(|s| short.ends_with(s))
            {
                continue;
            }
            let tensor = if short.contains(".mlp.experts.w") {
                checkpoint.expert_tensor(name, device)?
            } else {
                checkpoint.tensor(name, device)?
            };
            weights.insert(short.to_owned(), tensor);
        }
        let mut model = Self {
            config,
            weights,
            device: device.clone(),
        };
        let unembed = model
            .weight("unembed.weight")?
            .narrow(0, 0, model.config.unpadded_vocab_size)?;
        model.weights.insert("unembed.weight".to_owned(), unembed);
        Ok(model)
    }

    pub fn weight(&self, name: &str) -> Result<&Tensor> {
        self.weights
            .get(name)
            .ok_or_else(|| WeightsError::Missing(name.to_owned()).into())
    }

    fn layer_weight(&self, layer: usize, name: &str) -> Result<&Tensor> {
        self.weight(&format!("layers.{layer}.{name}"))
    }

    pub fn forward(&self, tokens: &[u32]) -> Result<Output> {
        if tokens.is_empty() {
            return Err(Error::Invalid("prompt has no tokens".to_owned()));
        }
        let config = &self.config;
        let count = tokens.len();
        let ids = Tensor::new(tokens, &self.device)?;
        let embedded = rms(
            &self.weight("embed.weight")?.index_select(&ids, 0)?,
            config.rms_norm_eps,
        )?
        .broadcast_mul(self.weight("embed_norm.weight")?)?;
        let sliding = self.masks(count, config.sliding_window_size, Some(config.sliding_window_size))?;
        let full = self.masks(count, config.rel_extent, None)?;
        let mut trace = Trace {
            hidden: vec![embedded.clone()],
            router: Vec::new(),
        };

        let mut run = |layers: std::ops::Range<usize>,
                       mut hidden: Tensor,
                       states: &mut Vec<Tensor>,
                       previous: Option<(&[Tensor], &Tensor)>|
         -> Result<Tensor> {
            for layer in layers {
                let messages = previous
                    .map(|(states, hidden)| self.messages(layer - config.loop_config.core_start, states, hidden))
                    .transpose()?;
                let masks = if config.is_sliding(layer) { &sliding } else { &full };
                hidden = self.layer(layer, &hidden, states, messages.as_deref(), masks, &mut trace)?;
                trace.hidden.push(hidden.clone());
            }
            Ok(hidden)
        };

        let LoopConfig {
            core_start,
            core_end,
            num_passes,
        } = config.loop_config;
        let mut states = Vec::new();
        let before_loop = run(0..core_start, embedded, &mut states, None)?;
        let states_before_loop = states.clone();
        let mut hidden = run(core_start..core_end, before_loop.clone(), &mut states, None)?;
        for _ in 1..num_passes {
            // Later passes restart from the pre-loop state and read the previous pass through messages.
            let previous_states = states.split_off(states_before_loop.len() + 1);
            states.clone_from(&states_before_loop);
            hidden = run(
                core_start..core_end,
                before_loop.clone(),
                &mut states,
                Some((&previous_states, &hidden)),
            )?;
        }
        let hidden = run(core_end..config.num_hidden_layers, hidden, &mut states, None)?;

        let last = hidden.narrow(0, count - 1, 1)?;
        let last_states = states
            .iter()
            .map(|s| s.narrow(0, count - 1, 1))
            .collect::<candle_core::Result<Vec<_>>>()?;
        let mixed = mix(&last_states, &last, self.weight("attn_res.output_query")?)?.remove(0);
        let normed = rms(&mixed, config.rms_norm_eps)?.broadcast_mul(self.weight("norm.weight")?)?;
        let logits = softcap(
            &linear(&normed, self.weight("unembed.weight")?)?,
            config.final_logit_softcapping,
        )?;
        Ok(Output {
            logits: logits.squeeze(0)?,
            trace,
        })
    }

    fn layer(
        &self,
        layer: usize,
        input: &Tensor,
        states: &mut Vec<Tensor>,
        messages: Option<&[Tensor]>,
        masks: &Masks,
        trace: &mut Trace,
    ) -> Result<Tensor> {
        let config = &self.config;
        let sliding = config.is_sliding(layer);
        let mut streams = if layer == 0 {
            vec![input.clone(); 3]
        } else {
            // Layer 0 has no attention query, so the checkpoint numbers them from layer 1.
            let query = self.weight(&format!("attn_res.attn_queries.{}", layer - 1))?;
            let mixed = mix(states, input, query)?;
            if sliding { vec![mixed[0].clone(); 3] } else { mixed }
        };
        if let Some(messages) = messages {
            for (stream, (gate, message)) in streams.iter_mut().zip(["attn", "k", "v"].iter().zip(messages)) {
                *stream = self.message_gate(layer, gate, stream, message)?;
            }
        }
        let norms = if sliding {
            ["attn_norm"; 3]
        } else {
            ["q_input_norm", "k_input_norm", "v_input_norm"]
        };
        for (stream, norm) in streams.iter_mut().zip(norms) {
            *stream = rms(stream, config.rms_norm_eps)?
                .broadcast_mul(self.layer_weight(layer, &format!("{norm}.weight"))?)?;
        }

        let attention = self.attention(layer, &streams, masks)?;
        let attention = short_conv(&attention, self.layer_weight(layer, "attn_sconv.weight")?)?;
        let residual = if layer.is_multiple_of(config.n_layers_per_attn_res_block) {
            states.push(input.clone());
            attention
        } else {
            (input + attention)?
        };

        let mut hidden = mix(
            states,
            &residual,
            self.weight(&format!("attn_res.mlp_queries.{layer}"))?,
        )?
        .remove(0);
        if let Some(messages) = messages {
            hidden = self.message_gate(layer, "mlp", &hidden, &messages[3])?;
        }
        let hidden = rms(&hidden, config.rms_norm_eps)?.broadcast_mul(self.layer_weight(layer, "mlp_norm.weight")?)?;
        let experts = self.experts(layer, &hidden, trace)?;
        let experts = short_conv(&experts, self.layer_weight(layer, "mlp_sconv.weight")?)?;
        Ok((residual + experts)?)
    }

    /// `streams` are the normalised query, key and value inputs.
    fn attention(&self, layer: usize, streams: &[Tensor], masks: &Masks) -> Result<Tensor> {
        let config = &self.config;
        let sliding = config.is_sliding(layer);
        let (heads, kv_heads, dim) = if sliding {
            (
                config.swa_num_attention_heads,
                config.swa_num_key_value_heads,
                config.swa_head_dim,
            )
        } else {
            (config.num_attention_heads, config.num_key_value_heads, config.head_dim)
        };
        let [query_input, key_input, value_input] = streams else {
            return Err(Error::Invalid("attention needs three input streams".to_owned()));
        };
        let tokens = query_input.dim(0)?;
        let weight = |name: &str| self.layer_weight(layer, &format!("attn.{name}"));
        let position_scale = if sliding { None } else { Some(self.log_scale(tokens)?) };
        let scaled_clip = |x: Tensor, scale: &Tensor, threshold: f64| -> Result<Tensor> {
            let clipped = l2_clip(&x.broadcast_mul(scale)?, threshold)?;
            Ok(match &position_scale {
                Some(scale) => clipped.broadcast_mul(scale)?,
                None => clipped,
            })
        };

        let query = linear(query_input, weight("wq_du.weight")?)?.reshape((tokens, heads, dim))?;
        let query = scaled_clip(query, weight("q_l2_clip.scale")?, config.qk_l2_clip_threshold)?.transpose(0, 1)?;
        let project = |input: &Tensor, name: &str| -> Result<Tensor> {
            let projected = linear(input, weight(&format!("w{name}_dv.weight"))?)?;
            let convolved = if sliding {
                short_conv(&projected, weight(&format!("{name}_sconv.weight"))?)?
            } else {
                let dynamic = linear(input, weight(&format!("{name}_sconv.weight_proj"))?)?;
                dynamic_conv(
                    &projected,
                    &dynamic,
                    weight(&format!("{name}_sconv.static_w"))?,
                    kv_heads,
                )?
            };
            Ok(convolved.reshape((tokens, kv_heads, dim))?)
        };
        let repeat = |x: Tensor| -> Result<Tensor> {
            let grouped = x
                .transpose(0, 1)?
                .unsqueeze(1)?
                .broadcast_as((kv_heads, heads / kv_heads, tokens, dim))?;
            Ok(grouped.reshape((heads, tokens, dim))?)
        };
        let key = repeat(l2_clip(&project(key_input, "k")?, config.qk_l2_clip_threshold)?)?;
        let value = repeat(rms(&project(value_input, "v")?, config.rms_norm_eps)?)?;

        let relative = linear(query_input, weight("wr_du.weight")?)?.reshape((tokens, heads, config.d_rel))?;
        let relative = scaled_clip(relative, weight("rel_l2_clip.scale")?, config.rel_l2_clip_threshold)?;
        let by_distance = relative
            .broadcast_matmul(weight("rel_logits_proj.proj")?)?
            .transpose(0, 1)?;
        let distance = masks.distance.broadcast_as((heads, tokens, tokens))?.contiguous()?;
        let bias = by_distance
            .contiguous()?
            .gather(&distance, 2)?
            .broadcast_mul(&masks.in_extent)?;

        let scores = (query.matmul(&key.transpose(1, 2)?)? * (dim as f64).powf(-0.5))?;
        let scores = (scores + bias)?.broadcast_add(&masks.visible)?;
        // The sink is one extra logit per query with no value: it only absorbs probability mass.
        let sink = linear(query_input, weight("attn_sink_proj.weight")?)?
            .t()?
            .unsqueeze(2)?;
        let probabilities = softmax(&Tensor::cat(&[&scores, &sink], 2)?, 2)?.narrow(2, 0, tokens)?;
        let mixed = probabilities
            .matmul(&value)?
            .transpose(0, 1)?
            .reshape((tokens, heads * dim))?;
        let gate = sigmoid(&linear(query_input, weight("gate_attn.weight")?)?)?;
        Ok(linear(&(mixed * gate)?, weight("wo_ud.weight")?)?)
    }

    fn experts(&self, layer: usize, hidden: &Tensor, trace: &mut Trace) -> Result<Tensor> {
        let config = &self.config;
        let logits = linear(hidden, self.layer_weight(layer, "mlp.gate.weight")?)?;
        let scores = sigmoid(&logits)?.to_vec2::<f32>()?;
        let bias = self.layer_weight(layer, "mlp.gate.bias")?.to_vec1::<f32>()?;
        trace.router.push(logits);

        let mut routed = vec![(Vec::<u32>::new(), Vec::<f32>::new()); config.n_routed_experts];
        let mut order: Vec<usize> = Vec::with_capacity(config.n_routed_experts);
        for (token, scores) in scores.iter().enumerate() {
            order.clear();
            order.extend(0..scores.len());
            order.sort_unstable_by(|&a, &b| (scores[b] + bias[b]).total_cmp(&(scores[a] + bias[a])));
            let chosen = &order[..config.num_experts_per_tok];
            let total: f32 = chosen.iter().map(|&e| scores[e]).sum::<f32>() + 1e-20;
            for &expert in chosen {
                routed[expert].0.push(token as u32);
                routed[expert].1.push(scores[expert] / total * config.route_scale);
            }
        }

        let gate_up = self.layer_weight(layer, "mlp.experts.w13_weight")?;
        let down = self.layer_weight(layer, "mlp.experts.w2_weight")?;
        let intermediate = down.dim(2)?;
        let mut output = hidden.zeros_like()?;
        for (expert, (tokens, weights)) in routed.into_iter().enumerate() {
            if tokens.is_empty() {
                continue;
            }
            let count = tokens.len();
            let index = Tensor::new(tokens, &self.device)?;
            let weights = Tensor::from_vec(weights, (count, 1), &self.device)?;
            // Rows of `w13` alternate gate and up projections.
            let projected =
                linear(&hidden.index_select(&index, 0)?, &gate_up.i(expert)?)?.reshape((count, intermediate, 2))?;
            let (gate, up) = (projected.i((.., .., 0))?, projected.i((.., .., 1))?);
            let activated =
                ((softcap(&gate, config.mlp_gate_softcap)? * sigmoid(&gate)?)? * softcap(&up, config.mlp_up_softcap)?)?;
            let contribution = linear(&activated, &down.i(expert)?)?.broadcast_mul(&weights)?;
            output = output.index_add(&index, &contribution, 0)?;
        }
        Ok(output)
    }

    /// Query, key, value and MLP messages for a loop layer, read from the previous pass.
    fn messages(&self, loop_layer: usize, states: &[Tensor], hidden: &Tensor) -> Result<Vec<Tensor>> {
        let row = |name: &str, offset: usize| -> Result<Tensor> {
            Ok(self.weight(name)?.narrow(0, 2 * loop_layer + offset, 1)?)
        };
        let (main, key_value) = ("middle_cycle_cross_pass_queries", "middle_cycle_cross_pass_kv_queries");
        let queries = Tensor::cat(
            &[row(main, 0)?, row(key_value, 0)?, row(key_value, 1)?, row(main, 1)?],
            0,
        )?;
        mix(states, hidden, &queries)
    }

    fn message_gate(&self, layer: usize, gate: &str, hidden: &Tensor, message: &Tensor) -> Result<Tensor> {
        let weight = |name: &str| self.layer_weight(layer, &format!("controllers.{gate}.{name}_weight"));
        let joined = Tensor::cat(
            &[
                rms(hidden, self.config.rms_norm_eps)?,
                rms(message, self.config.rms_norm_eps)?,
            ],
            1,
        )?;
        let reduced = linear(&joined, weight("down")?)?;
        let forget = linear(&reduced, weight("forget")?)?.tanh()?;
        let gain = linear(&reduced, weight("gain")?)?.tanh()?;
        Ok(((hidden - forget * hidden)? + gain * message)?)
    }

    fn log_scale(&self, tokens: usize) -> Result<Tensor> {
        let config = &self.config;
        let scale: Vec<f32> = (1..=tokens)
            .map(|position| {
                let ratio = (position as f64 / config.log_scaling_n_floor).max(1.0);
                (1.0 + config.log_scaling_alpha * ratio.ln()) as f32
            })
            .collect();
        Ok(Tensor::from_vec(scale, (tokens, 1, 1), &self.device)?)
    }

    /// Lookup tables over query and key positions for relative bias and causal masking.
    fn masks(&self, tokens: usize, extent: usize, window: Option<usize>) -> Result<Masks> {
        let cells = tokens * tokens;
        let (mut distance, mut in_extent, mut visible) = (
            Vec::with_capacity(cells),
            Vec::with_capacity(cells),
            Vec::with_capacity(cells),
        );
        for query in 0..tokens {
            for key in 0..tokens {
                let back = query.checked_sub(key);
                distance.push(back.unwrap_or(0).min(extent - 1) as u32);
                in_extent.push(if back.is_some_and(|d| d < extent) { 1f32 } else { 0.0 });
                let seen = back.is_some_and(|d| window.is_none_or(|w| d < w));
                visible.push(if seen { 0f32 } else { f32::NEG_INFINITY });
            }
        }
        let shape = (tokens, tokens);
        Ok(Masks {
            distance: Tensor::from_vec(distance, shape, &self.device)?,
            in_extent: Tensor::from_vec(in_extent, shape, &self.device)?,
            visible: Tensor::from_vec(visible, shape, &self.device)?,
        })
    }
}

/// Mixes earlier block states with the current state using learned queries, one output per query.
fn mix(states: &[Tensor], current: &Tensor, queries: &Tensor) -> Result<Vec<Tensor>> {
    let width = current.dim(1)?;
    let all: Vec<&Tensor> = states.iter().chain(std::iter::once(current)).collect();
    let stacked = rms(&Tensor::stack(&all, 1)?, MIX_EPS)?;
    let queries = queries.reshape(((), width))?;
    let scores = (stacked.broadcast_matmul(&queries.t()?)? * (width as f64).powf(-0.5))?;
    let mixed = softmax(&scores, 1)?.transpose(1, 2)?.matmul(&stacked)?;
    Ok((0..queries.dim(0)?)
        .map(|query| mixed.i((.., query)))
        .collect::<candle_core::Result<_>>()?)
}
