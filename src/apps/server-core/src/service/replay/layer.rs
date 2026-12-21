use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LayerRequest {
    pub layer: i32,
    pub at_ms: u32,
}

#[derive(Serialize)]
pub struct ReplayLayer {
    layer: i32,
    dtype: &'static str,
    shape: [i32; 2],
    sampled_shape: [i32; 2],
    first_sample: i64,
    chunk: i64,
    hop_samples: i32,
    finite: u32,
    nan: u32,
    infinite: u32,
    minimum: Option<f64>,
    maximum: Option<f64>,
    mean: Option<f64>,
    stddev: Option<f64>,
    norm: Option<f64>,
    capture_ms: f64,
    histogram: [u32; 24],
    values: Vec<Option<f32>>,
}

impl From<rvcn::LayerSnapshot> for ReplayLayer {
    fn from(row: rvcn::LayerSnapshot) -> Self {
        let count = (row.sampled_rows * row.sampled_columns) as usize;
        let present = row.finite != 0;
        Self {
            layer: row.layer,
            dtype: "float32",
            shape: [row.rows, row.columns],
            sampled_shape: [row.sampled_rows, row.sampled_columns],
            first_sample: row.first_sample,
            chunk: row.chunk,
            hop_samples: row.hop_samples,
            finite: row.finite,
            nan: row.nan,
            infinite: row.infinite,
            minimum: present.then_some(row.minimum),
            maximum: present.then_some(row.maximum),
            mean: present.then_some(row.mean),
            stddev: present.then_some(row.stddev),
            norm: present.then_some(row.norm),
            capture_ms: row.capture_ms,
            histogram: row.histogram,
            values: row.values[..count]
                .iter()
                .map(|&value| value.is_finite().then_some(value))
                .collect(),
        }
    }
}
