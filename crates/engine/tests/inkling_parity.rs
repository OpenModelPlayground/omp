//! Compares the forward pass with activations saved from the reference Python implementation.
//! Runs only when `OMP_INKLING_TINY` (checkpoint directory) and `OMP_INKLING_REFERENCE` (file) are set.

use candle_core::{Device, Tensor};
use omp_engine::inkling::Inkling;
use omp_engine::weights::Checkpoint;

fn max_abs_diff(a: &Tensor, b: &Tensor) -> f32 {
    (a - b)
        .unwrap()
        .abs()
        .unwrap()
        .flatten_all()
        .unwrap()
        .max(0)
        .unwrap()
        .to_scalar()
        .unwrap()
}

#[test]
fn forward_matches_reference_activations() {
    let (Ok(dir), Ok(reference)) = (
        std::env::var("OMP_INKLING_TINY"),
        std::env::var("OMP_INKLING_REFERENCE"),
    ) else {
        eprintln!("skipped: reference files not configured");
        return;
    };
    let device = Device::Cpu;
    let model = Inkling::load(dir, &device).unwrap();
    let reference = Checkpoint::open(reference).unwrap();

    for prompt in ["short", "long"] {
        let ids: Vec<u32> = reference
            .values(&format!("{prompt}.ids"))
            .unwrap()
            .iter()
            .map(|&id| id as u32)
            .collect();
        let output = model.forward(&ids).unwrap();

        let hidden = reference.tensor(&format!("{prompt}.hidden"), &device).unwrap();
        assert_eq!(output.trace.hidden.len(), hidden.dim(0).unwrap());
        assert_eq!(output.trace.hidden.len(), model.config.visits() + 1);
        // The last state the reference records is not the last layer output; the logits check covers that layer.
        let layer_states = output.trace.hidden.len() - 1;
        for (visit, ours) in output.trace.hidden.iter().take(layer_states).enumerate() {
            let diff = max_abs_diff(ours, &hidden.get(visit).unwrap());
            assert!(diff < 2e-3, "{prompt}: hidden state {visit} differs by {diff}");
        }

        let router = reference.tensor(&format!("{prompt}.router"), &device).unwrap();
        for (visit, ours) in output.trace.router.iter().enumerate() {
            let diff = max_abs_diff(ours, &router.get(visit).unwrap());
            assert!(diff < 2e-3, "{prompt}: router logits {visit} differ by {diff}");
        }

        let logits = reference.tensor(&format!("{prompt}.logits"), &device).unwrap();
        let diff = max_abs_diff(&output.logits, &logits.get(ids.len() - 1).unwrap());
        assert!(diff < 2e-3, "{prompt}: logits differ by {diff}");
    }
}
