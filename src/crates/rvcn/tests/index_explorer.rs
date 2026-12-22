use rvcn::IndexExplorer;
use std::{fs, io::Write};

#[test]
fn ivf_projection_and_search_keep_original_distances_and_weights() {
    let folder = std::env::var_os("RVCN_TEST_TMPDIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let path = folder.join(format!("rvcn-ivf-explorer-{}.index", std::process::id()));
    let mut bytes = Vec::new();
    let nd = 768_i32;
    let header = |bytes: &mut Vec<u8>, tag: &[u8], count: i64| {
        bytes.extend_from_slice(tag);
        bytes.extend_from_slice(&nd.to_le_bytes());
        for n in [count, 0, 0] {
            bytes.extend_from_slice(&n.to_le_bytes());
        }
        bytes.push(1);
        bytes.extend_from_slice(&1_i32.to_le_bytes()); // L2
    };
    let vector = |bytes: &mut Vec<u8>, x: f32| {
        bytes.extend_from_slice(&x.to_le_bytes());
        bytes.resize(bytes.len() + 767 * 4, 0);
    };
    header(&mut bytes, b"IwFl", 4);
    for n in [2_u64, 1] {
        bytes.extend_from_slice(&n.to_le_bytes());
    }
    header(&mut bytes, b"IxF2", 2);
    bytes.extend_from_slice(&1536_u64.to_le_bytes());
    vector(&mut bytes, 0.5);
    vector(&mut bytes, 10.);
    bytes.push(0);
    bytes.extend_from_slice(&0_u64.to_le_bytes());
    bytes.extend_from_slice(b"ilar");
    bytes.extend_from_slice(&2_u64.to_le_bytes());
    bytes.extend_from_slice(&(768_u64 * 4).to_le_bytes());
    bytes.extend_from_slice(b"full");
    for n in [2_u64, 3, 1] {
        bytes.extend_from_slice(&n.to_le_bytes());
    }
    for x in [0., 1., 1.] {
        vector(&mut bytes, x);
    }
    for n in [0_i64, 1, 2] {
        bytes.extend_from_slice(&n.to_le_bytes());
    }
    vector(&mut bytes, 10.);
    bytes.extend_from_slice(&3_i64.to_le_bytes());
    fs::File::create(&path).unwrap().write_all(&bytes).unwrap();
    let mut index = IndexExplorer::open(&path, 4, 1729).unwrap();
    let (view, points) = index.view().unwrap();
    assert_eq!(view.point_count, 4);
    assert_eq!(view.populated_lists, 2);
    assert_eq!(view.neighbors, 8);
    assert!((view.explained[0] - 1.).abs() < 0.0001);
    assert_eq!(points[3].id, 3);
    assert_eq!(points[3].list, 1);
    let rows = index.project_rows(0, 4).unwrap();
    let projection = index.projection().unwrap();
    let mut source = [0.0; 768];
    for (point, (id, coordinates)) in points.iter().zip(rows) {
        source[0] = [0.0, 1.0, 1.0, 10.0][point.row as usize];
        assert_eq!(point.id, id);
        for (native, via_basis) in coordinates.iter().zip(projection.project(&source)) {
            assert!((native - via_basis).abs() < 0.0001);
        }
        assert_eq!(coordinates, point.position);
    }
    assert!(index.project_rows(3, 2).is_err());
    let exact = index.select(2, false).unwrap();
    assert_eq!(exact.hit_count, 3);
    assert_eq!(exact.hits[0].distance_squared, 0.);
    assert_eq!(exact.hits[0].weight, 1.);
    assert_eq!(exact.hits[1].distance_squared, 0.);
    assert_eq!(exact.hits[1].weight, 0.);
    let center = index.select(0, true).unwrap();
    assert_eq!(center.hit_count, 3);
    for hit in &center.hits[..3] {
        assert_eq!(hit.distance_squared, 0.25);
        assert!((hit.weight - 1. / 3.).abs() < 0.0001);
    }
    assert!(index.select(4, false).is_err());
    drop(index);
    fs::remove_file(&path).unwrap();
}
